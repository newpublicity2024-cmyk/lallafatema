import { type NextRequest } from 'next/server'

import { MAX_SOURCE_BYTES, RESIZABLE_TYPES, resizeImage } from '@/lib/image-resize'
import { RESIZE_ROUTE, hasCanonicalShape, parseResizeRequest } from '@/lib/image-url'

/**
 * `/img?src=/api/media/file/<name>&w=<width>&q=<quality>` — a media-library image, resized.
 *
 * This is what the custom next/image loader (lib/image-loader.ts) and the article-body
 * renderer point at, so a phone showing a 390 px card downloads a ~1200 px WebP instead of
 * the 2–3 MB original upload. It is NOT Vercel's image optimizer (`/_next/image` stays
 * unused, per the project's #1 image rule); it is our own route, cached like any other
 * response: the one-year `public` header below is the same one Payload's `/api/media/file`
 * already gets CDN HITs with.
 *
 * Hardening, because a resize endpoint is CPU on demand:
 *  - `src` must be the canonical same-origin media path (`parseResizeRequest`), so the route
 *    cannot be aimed at another host or any other API — it is not an open proxy;
 *  - `w`/`q` must come from the configured lists, so each image has a bounded number of
 *    variants, and a query with extra or reordered parameters is answered with a cheap
 *    cacheable redirect to the canonical URL instead of a fresh resize (see
 *    `hasCanonicalShape` for why the check is on shape, not bytes).
 *
 * The original is fetched through `/api/media/file` on this same origin, so prefix handling,
 * filename encoding and storage access stay in exactly one place (Payload's storage adapter).
 *
 * Every failure that is not "this file does not exist" degrades to a redirect to the original:
 * a reader then gets the heavy image rather than a broken one.
 */
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const YEAR = 'public, max-age=31536000, immutable'
const SHORT = 'public, max-age=300'
const DAY = 'public, max-age=86400'

function plain(status: number, message: string, cacheControl: string): Response {
  return new Response(message, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': cacheControl },
  })
}

/** Relative Location keeps the redirect on whichever host the reader is using. */
function redirect(location: string, status: 302 | 308, cacheControl: string): Response {
  return new Response(null, { status, headers: { Location: location, 'Cache-Control': cacheControl } })
}

export async function GET(req: NextRequest): Promise<Response> {
  const parsed = parseResizeRequest(req.nextUrl.searchParams)
  if (!parsed.ok) return plain(400, parsed.error, SHORT)

  if (!hasCanonicalShape(req.nextUrl.searchParams)) {
    return redirect(`${RESIZE_ROUTE}?${parsed.canonicalQuery}`, 308, YEAR)
  }

  // Any upstream trouble is temporary: send the reader to the original and cache nothing.
  const toOriginal = () => redirect(parsed.path, 302, 'no-store')

  let upstream: Response
  try {
    upstream = await fetch(new URL(parsed.path, req.nextUrl.origin), {
      cache: 'no-store',
      signal: AbortSignal.timeout(20_000),
    })
  } catch {
    return toOriginal()
  }
  if (upstream.status === 404) return plain(404, 'Not found', SHORT)
  if (!upstream.ok) return toOriginal()

  const sourceType = (upstream.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
  if (!RESIZABLE_TYPES.has(sourceType)) {
    // GIF keeps its animation and SVG keeps the CSP Payload attaches to it.
    await upstream.body?.cancel()
    return redirect(parsed.path, 302, DAY)
  }
  if (Number(upstream.headers.get('content-length')) > MAX_SOURCE_BYTES) {
    await upstream.body?.cancel()
    return toOriginal()
  }

  let input: Buffer
  try {
    input = Buffer.from(await upstream.arrayBuffer())
  } catch {
    return toOriginal()
  }
  // Payload's Blob handler answers 204 (empty) when the stored object cannot be read.
  if (input.length === 0 || input.length > MAX_SOURCE_BYTES) return toOriginal()

  try {
    const out = await resizeImage(input, sourceType, parsed.width, parsed.quality)
    return new Response(new Uint8Array(out.body), {
      status: 200,
      headers: {
        'Content-Type': out.contentType,
        'Cache-Control': YEAR,
        'Content-Length': String(out.body.length),
      },
    })
  } catch {
    return toOriginal()
  }
}
