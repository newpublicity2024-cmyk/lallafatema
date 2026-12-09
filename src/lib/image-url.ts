/**
 * Resized-image URLs for media-library files.
 *
 * WHY THIS EXISTS. Every media image used to reach readers as the original upload, served
 * through Payload's `/api/media/file/<name>`. The custom next/image loader was written for
 * Cloudflare Image Transformations, which were never provisioned, so it returned every
 * source unchanged and each `srcset` candidate was the same multi-MB file. Measured on
 * 2026-12-09: the homepage referenced 36 MB of images (2–3 MB PNGs as card thumbnails) and
 * article pages 3–11 MB — on a site read mostly on Moroccan mobile connections.
 *
 * The fix is a same-origin resize route (`/img`, see `src/app/(frontend)/img/route.ts`)
 * that turns `?src=<media path>&w=<width>&q=<quality>` into a WebP at that width, cached for
 * a year by the CDN. This module is the contract between the two sides:
 *   - the loader and the article renderer BUILD URLs with `resizedImageUrl`;
 *   - the route PARSES them with `parseResizeRequest`.
 * Both use the same width/quality lists, and next.config imports those lists too, so every
 * width next/image can put in a srcset is one the route accepts.
 *
 * Client-safe: no Node APIs. It runs inside the next/image loader in the browser.
 */

/** next/image's default device widths, written out so next.config and the route share them. */
export const IMAGE_DEVICE_SIZES = [640, 750, 828, 1080, 1200, 1920, 2048, 3840] as const
/** next/image's default fixed-size widths (used by `sizes` like `220px` and by `width`). */
export const IMAGE_SIZES = [16, 32, 48, 64, 96, 128, 256, 384] as const
/** Every width the route will produce, ascending. */
export const IMAGE_WIDTHS: readonly number[] = [...IMAGE_SIZES, ...IMAGE_DEVICE_SIZES]
/** Next 16 only accepts listed qualities; 75 is its default and the only one this site uses. */
export const IMAGE_QUALITIES = [75] as const
export const DEFAULT_IMAGE_QUALITY = 75

export const RESIZE_ROUTE = '/img'
const MEDIA_FILE_PREFIX = '/api/media/file/'
/** Upper bound on an accepted `src`; real media paths are ~100–400 chars once encoded. */
const MAX_SRC_LENGTH = 2048

/**
 * Formats left as the original file. SVG must never be re-served from our route (Payload's
 * handler attaches `script-src 'none'` to it, which a re-serve would lose) and GIF would lose
 * its animation. Neither is uploadable any more, but legacy rows may exist.
 */
const PASSTHROUGH_EXTENSIONS = ['.svg', '.gif']

function siteHosts(): Set<string> {
  const hosts = new Set(['lallafatema.ma', 'www.lallafatema.ma'])
  const env = process.env.NEXT_PUBLIC_SERVER_URL?.trim()
  if (env) {
    try {
      hosts.add(new URL(env).host)
    } catch {
      /* malformed env — ignore, the canonical hosts still apply */
    }
  }
  return hosts
}

/**
 * The canonical same-origin path of a media-library file (`/api/media/file/<encoded name>`),
 * or null when `src` is anything else — another route, another host, a query string, or a
 * name that could step out of the file namespace once decoded.
 *
 * Absolute URLs on this site's own hosts are reduced to their path, so one image has one
 * cache key however its URL was written.
 */
export function mediaFilePath(src: unknown): string | null {
  if (typeof src !== 'string' || src.length === 0 || src.length > MAX_SRC_LENGTH) return null
  const relative = src.startsWith('/') && !src.startsWith('//')
  let url: URL
  try {
    url = new URL(src, 'https://relative.invalid')
  } catch {
    return null
  }
  if (!relative) {
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    if (!siteHosts().has(url.host)) return null
  }
  if (url.search || url.hash || url.username || url.password) return null
  if (!url.pathname.startsWith(MEDIA_FILE_PREFIX)) return null

  const encodedName = url.pathname.slice(MEDIA_FILE_PREFIX.length)
  if (!encodedName || encodedName.includes('/')) return null
  let name: string
  try {
    name = decodeURIComponent(encodedName)
  } catch {
    return null
  }
  if (name === '.' || name === '..' || /[/\\\0]/.test(name)) return null
  return url.pathname
}

/** The smallest listed width that covers `width` (or the largest one). */
export function snapWidth(width: number): number {
  for (const w of IMAGE_WIDTHS) if (w >= width) return w
  return IMAGE_WIDTHS[IMAGE_WIDTHS.length - 1]
}

function snapQuality(quality: number | undefined): number {
  return quality !== undefined && (IMAGE_QUALITIES as readonly number[]).includes(quality)
    ? quality
    : DEFAULT_IMAGE_QUALITY
}

/**
 * RFC 3986-strict `encodeURIComponent`: also escapes `! ' ( ) *`, so the query holds only
 * unreserved characters and `%XX`, which no browser or URL parser rewrites. (Browsers do
 * percent-encode a raw `'` in a query — `d'une.png` is a real filename shape here.)
 */
function encodeQueryValue(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  )
}

/** The query string the loader emits and the route redirects to for one image at one width. */
function canonicalQuery(path: string, width: number, quality: number): string {
  return `src=${encodeQueryValue(path)}&w=${width}&q=${quality}`
}

/**
 * True when a query has the canonical SHAPE: exactly `src`, `w`, `q`, in that order.
 *
 * Deliberately not a byte comparison with `canonicalQuery`: two spellings of the same `src`
 * (`'` vs `%27`) are the same image, and comparing bytes would bounce one of them to the
 * other forever if anything between the browser and the route normalised it. Comparing the
 * shape still turns away what matters — extra or reordered parameters used to mint
 * uncached variants — while making a redirect loop impossible (the canonical URL always has
 * the canonical shape).
 */
export function hasCanonicalShape(params: URLSearchParams): boolean {
  const keys = [...params.keys()]
  return keys.length === 3 && keys[0] === 'src' && keys[1] === 'w' && keys[2] === 'q'
}

function isPassthrough(path: string): boolean {
  const lower = path.toLowerCase()
  return PASSTHROUGH_EXTENSIONS.some((ext) => lower.endsWith(ext))
}

/**
 * `/img?src=…&w=…&q=…` for a media-library image, or null when `src` is not one we resize
 * (external URLs, static assets, SVG/GIF) — callers then use the original URL unchanged.
 */
export function resizedImageUrl(src: unknown, width: number, quality?: number): string | null {
  const path = mediaFilePath(src)
  if (!path || isPassthrough(path)) return null
  return `${RESIZE_ROUTE}?${canonicalQuery(path, snapWidth(width), snapQuality(quality))}`
}

// ─────────────────────────── Social preview images ───────────────────────────

/**
 * `/og-image?src=<media path>` — the og:image / twitter:image variant of a media file: exactly
 * 1200×630 (the size the og:image:width/height tags declare), JPEG, at most ~300 KB.
 *
 * WHY. og:image used to be the original upload — measured 2026-12-09, 10 of the 12 newest
 * articles shared a 0.8–2.8 MB PNG. WhatsApp, the main way stories travel in Morocco, drops the
 * preview image for files that heavy, and Facebook times out on a cold fetch of one. The old
 * WordPress site shared a resized ~100 KB copy. JPEG rather than the `/img` WebP because not
 * every link-preview client renders WebP.
 */
export const SOCIAL_IMAGE_ROUTE = '/og-image'
export const SOCIAL_IMAGE_WIDTH = 1200
export const SOCIAL_IMAGE_HEIGHT = 630

/** `/og-image?src=…` for a resizable media-library image, or null for anything else. */
export function socialImagePath(src: unknown): string | null {
  const path = mediaFilePath(src)
  if (!path || isPassthrough(path)) return null
  return `${SOCIAL_IMAGE_ROUTE}?src=${encodeQueryValue(path)}`
}

/** True when the query is exactly `src` — anything else is redirected to the canonical URL. */
export function hasCanonicalSocialShape(params: URLSearchParams): boolean {
  const keys = [...params.keys()]
  return keys.length === 1 && keys[0] === 'src'
}

export type SocialImageRequest =
  | { ok: true; path: string; canonicalQuery: string }
  | { ok: false; error: string }

/** Validates `/og-image`'s query: only the canonical relative media path is accepted. */
export function parseSocialImageRequest(params: URLSearchParams): SocialImageRequest {
  const src = params.get('src')
  const path = mediaFilePath(src)
  if (!path || path !== src) return { ok: false, error: 'src must be a /api/media/file/ path' }
  return { ok: true, path, canonicalQuery: `src=${encodeQueryValue(path)}` }
}

export type ResizeRequest =
  | { ok: true; path: string; width: number; quality: number; canonicalQuery: string }
  | { ok: false; error: string }

/**
 * Validates the route's query. Only the canonical relative media path, a listed width and a
 * listed quality are accepted, so the route can never be pointed at another host or another
 * API, and the set of distinct cache entries per image is bounded by the width list.
 */
export function parseResizeRequest(params: URLSearchParams): ResizeRequest {
  const src = params.get('src')
  const path = mediaFilePath(src)
  if (!path || path !== src) return { ok: false, error: 'src must be a /api/media/file/ path' }

  const w = params.get('w') ?? ''
  const width = /^\d{1,4}$/.test(w) ? Number(w) : NaN
  if (!IMAGE_WIDTHS.includes(width)) return { ok: false, error: 'w must be one of the configured widths' }

  const q = params.get('q')
  const quality = q === null ? DEFAULT_IMAGE_QUALITY : /^\d{1,3}$/.test(q) ? Number(q) : NaN
  if (!(IMAGE_QUALITIES as readonly number[]).includes(quality)) {
    return { ok: false, error: 'q must be one of the configured qualities' }
  }
  return { ok: true, path, width, quality, canonicalQuery: canonicalQuery(path, width, quality) }
}
