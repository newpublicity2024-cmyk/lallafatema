import sharp from 'sharp'

/**
 * Server half of the `/img` route: turn one stored original into the bytes we serve.
 * The URL contract (which widths, which sources) lives in `image-url.ts`.
 */

/** Source types we re-encode. Anything else (GIF, SVG, PDF…) is served as the original. */
export const RESIZABLE_TYPES: ReadonlySet<string> = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
])

/**
 * Largest source we will decode. Image uploads are capped well below this (see
 * upload-guard); the margin covers legacy WordPress imports that predate the cap.
 */
export const MAX_SOURCE_BYTES = 40 * 1024 * 1024

/** Refuse decompression bombs: ~100 MP is far beyond any real photo here (max 4160 px wide). */
const MAX_INPUT_PIXELS = 100_000_000

export type ResizedImage = { body: Buffer; contentType: string; width: number }

/**
 * Resize `input` to at most `width` pixels wide and encode it as WebP.
 *
 *  - `rotate()` applies the EXIF orientation first, as browsers do for the original, so a
 *    phone photo is not served sideways once its metadata is stripped.
 *  - `withoutEnlargement`: a width beyond the source returns the source width, never an
 *    upscaled (larger, blurrier) file.
 *  - sharp converts CMYK and other profiles to sRGB on output, which is what browsers expect
 *    (about 90 of the magazine covers were CMYK).
 *  - `failOn: 'none'` keeps a slightly truncated legacy JPEG rendering, as a browser would,
 *    instead of failing the whole request.
 *
 * Never returns MORE bytes than it was given: when re-encoding does not help (an already
 * small WebP, a tiny PNG icon), the original bytes and type are returned instead.
 */
export async function resizeImage(
  input: Buffer,
  sourceType: string,
  width: number,
  quality: number,
): Promise<ResizedImage> {
  const { data, info } = await sharp(input, { failOn: 'none', limitInputPixels: MAX_INPUT_PIXELS })
    .rotate()
    .resize({ width, withoutEnlargement: true })
    .webp({ quality })
    .toBuffer({ resolveWithObject: true })

  if (data.length >= input.length) {
    const meta = await sharp(input, { failOn: 'none', limitInputPixels: MAX_INPUT_PIXELS }).metadata()
    return { body: input, contentType: sourceType, width: meta.width ?? info.width }
  }
  return { body: data, contentType: 'image/webp', width: info.width }
}

/** Byte ceiling for a link-preview image: WhatsApp skips the thumbnail above roughly this. */
export const SOCIAL_IMAGE_MAX_BYTES = 300 * 1024

/** JPEG qualities tried in turn until the preview fits SOCIAL_IMAGE_MAX_BYTES. */
const SOCIAL_QUALITIES = [82, 72, 62, 52, 42, 32] as const

/**
 * The `/og-image` variant: exactly `width`×`height` (cover crop, centred on the most salient
 * region so a portrait keeps its face), EXIF-rotated, flattened onto white (a transparent PNG
 * would otherwise turn black in JPEG), progressive JPEG — re-encoded at falling quality until
 * it fits the byte ceiling. Always the declared size, even from a smaller source, because the
 * og:image:width/height tags promise it.
 */
export async function renderSocialImage(input: Buffer, width: number, height: number): Promise<Buffer> {
  const base = sharp(input, { failOn: 'none', limitInputPixels: MAX_INPUT_PIXELS })
    .rotate()
    .resize({ width, height, fit: 'cover', position: sharp.strategy.attention })
    .flatten({ background: '#ffffff' })
  let out = Buffer.alloc(0)
  for (const quality of SOCIAL_QUALITIES) {
    out = await base.clone().jpeg({ quality, mozjpeg: true, progressive: true }).toBuffer()
    if (out.length <= SOCIAL_IMAGE_MAX_BYTES) break
  }
  return out
}
