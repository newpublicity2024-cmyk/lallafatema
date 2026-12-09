import { type NextRequest } from 'next/server'

import { MAX_SOURCE_BYTES, RESIZABLE_TYPES, renderSocialImage } from '@/lib/image-resize'
import {
  SOCIAL_IMAGE_HEIGHT,
  SOCIAL_IMAGE_ROUTE,
  SOCIAL_IMAGE_WIDTH,
  hasCanonicalSocialShape,
  parseSocialImageRequest,
} from '@/lib/image-url'

/**
 * `/og-image?src=/api/media/file/<name>` — the link-preview copy of a media-library image:
 * 1200×630 JPEG, at most ~300 KB. This is what og:image and twitter:image point at (see
 * `socialImageUrl` in lib/seo.ts), so a story shared on WhatsApp or Facebook shows its photo
 * instead of a bare link. The contract (which sources, which query shape) lives in
 * lib/image-url.ts; the encoder in lib/image-resize.ts.
 *
 * Same hardening and caching as the `/img` route, of which this is the fixed-size sibling:
 * `src` must be the canonical same-origin media path (not an open proxy), any other query
 * shape gets a cacheable 308 to the canonical URL, the original is read through Payload's own
 * `/api/media/file` on this origin, a success is cached for a year, and every failure that is
 * not "this file does not exist" falls back to the original so a preview is never broken.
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

/** Relative Location keeps the redirect on whichever host the crawler is using. */
function redirect(location: string, status: 302 | 308, cacheControl: string): Response {
  return new Response(null, { status, headers: { Location: location, 'Cache-Control': cacheControl } })
}

export async function GET(req: NextRequest): Promise<Response> {
  const parsed = parseSocialImageRequest(req.nextUrl.searchParams)
  if (!parsed.ok) return plain(400, parsed.error, SHORT)

  if (!hasCanonicalSocialShape(req.nextUrl.searchParams)) {
    return redirect(`${SOCIAL_IMAGE_ROUTE}?${parsed.canonicalQuery}`, 308, YEAR)
  }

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
  if (input.length === 0 || input.length > MAX_SOURCE_BYTES) return toOriginal()

  try {
    const body = await renderSocialImage(input, SOCIAL_IMAGE_WIDTH, SOCIAL_IMAGE_HEIGHT)
    return new Response(new Uint8Array(body), {
      status: 200,
      headers: {
        'Content-Type': 'image/jpeg',
        'Cache-Control': YEAR,
        'Content-Length': String(body.length),
      },
    })
  } catch {
    return toOriginal()
  }
}
