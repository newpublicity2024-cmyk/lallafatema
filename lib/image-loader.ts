import { resizedImageUrl } from '../src/lib/image-url'

/**
 * Custom next/image loader — THE #1 RULE.
 *
 * `next.config` sets `images.loader: 'custom'` so Next NEVER routes images
 * through Vercel's `/_next/image` optimizer (which 402s on a media-heavy site).
 *
 * Where a resized image comes from:
 *  1. NEXT_PUBLIC_IMAGE_HOST set → Cloudflare Image Transformations at the edge:
 *       https://<host>/cdn-cgi/image/<options>/<source-url>
 *  2. otherwise, a media-library image → this site's own `/img` resize route
 *     (see src/lib/image-url.ts and src/app/(frontend)/img/route.ts);
 *  3. anything else (external posters, static assets, SVG/GIF) → the source unchanged.
 *
 * Cloudflare was never provisioned, so (2) is what production runs. Before it existed, this
 * loader returned every source unchanged and readers downloaded the original uploads
 * (2–3 MB PNGs as card thumbnails; 36 MB for one homepage view, measured 2026-12-09).
 */
type LoaderArgs = {
  src: string
  width: number
  quality?: number
}

const IMAGE_HOST = process.env.NEXT_PUBLIC_IMAGE_HOST

export default function imageLoader({ src, width, quality }: LoaderArgs): string {
  if (IMAGE_HOST) {
    // Cloudflare expects an absolute source URL or a path on its own zone.
    const source = src.startsWith('http') ? src : src.replace(/^\//, '')
    const options = `width=${width},quality=${quality || 75},format=auto`
    return `${IMAGE_HOST.replace(/\/$/, '')}/cdn-cgi/image/${options}/${source}`
  }
  return resizedImageUrl(src, width, quality) ?? src
}
