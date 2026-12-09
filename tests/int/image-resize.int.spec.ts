// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import sharp from 'sharp'

import imageLoader from '../../lib/image-loader'
import { GET } from '@/app/(frontend)/img/route'
import {
  IMAGE_WIDTHS,
  mediaFilePath,
  parseResizeRequest,
  resizedImageUrl,
  snapWidth,
} from '@/lib/image-url'

/**
 * The `/img` resize route and the URLs that point at it.
 *
 * Context: media images were served as the original uploads (2–3 MB PNG card thumbnails;
 * 36 MB for one homepage view, measured 2026-12-09). These specs pin the contract that
 * replaces that: which URLs the loader rewrites, which requests the route accepts, and what
 * it sends back — with real sharp output, not a mock of it.
 */

const ARABIC = '/api/media/file/%D8%B5%D9%88%D8%B1%D8%A9%20%D8%AA%D8%AC%D8%B1%D8%A8%D9%8A%D8%A9-AbC123.png'
const PLAIN = '/api/media/file/cover-19.jpg'

describe('mediaFilePath', () => {
  it('accepts the stored relative media path as is', () => {
    expect(mediaFilePath(ARABIC)).toBe(ARABIC)
    expect(mediaFilePath(PLAIN)).toBe(PLAIN)
  })

  it("reduces an absolute URL on the site's own hosts to its path", () => {
    expect(mediaFilePath(`https://www.lallafatema.ma${PLAIN}`)).toBe(PLAIN)
    expect(mediaFilePath(`https://lallafatema.ma${PLAIN}`)).toBe(PLAIN)
  })

  it('rejects other hosts, including protocol-relative ones', () => {
    expect(mediaFilePath(`https://evil.example${PLAIN}`)).toBeNull()
    expect(mediaFilePath(`//evil.example${PLAIN}`)).toBeNull()
    expect(mediaFilePath(`ftp://www.lallafatema.ma${PLAIN}`)).toBeNull()
  })

  it('rejects anything that is not a single media file name', () => {
    expect(mediaFilePath('/api/users/me')).toBeNull()
    expect(mediaFilePath('/api/media/file/')).toBeNull()
    expect(mediaFilePath('/api/media/file/a/b.jpg')).toBeNull()
    expect(mediaFilePath('/api/media/file/..%2Fusers')).toBeNull()
    expect(mediaFilePath('/api/media/file/%2e%2e')).toBeNull()
    expect(mediaFilePath('/api/media/file/a%5Cb.jpg')).toBeNull()
    expect(mediaFilePath('/api/media/file/../../api/users')).toBeNull()
    expect(mediaFilePath('/api/media/file/%E0%A4%A.jpg')).toBeNull() // malformed escape
    expect(mediaFilePath(`${PLAIN}?x=1`)).toBeNull()
    expect(mediaFilePath('/logo.svg')).toBeNull()
    expect(mediaFilePath(`/api/media/file/${'a'.repeat(3000)}.jpg`)).toBeNull()
    expect(mediaFilePath(undefined)).toBeNull()
    expect(mediaFilePath(42)).toBeNull()
  })
})

describe('resizedImageUrl / snapWidth', () => {
  it('snaps any width up to a listed one, capped at the largest', () => {
    expect(snapWidth(1)).toBe(16)
    expect(snapWidth(640)).toBe(640)
    expect(snapWidth(641)).toBe(750)
    expect(snapWidth(99_999)).toBe(3840)
  })

  it('builds the canonical /img URL the route accepts', () => {
    const url = resizedImageUrl(ARABIC, 700)!
    expect(url).toBe(`/img?src=${encodeURIComponent(ARABIC)}&w=750&q=75`)
    const parsed = parseResizeRequest(new URL(url, 'https://x.invalid').searchParams)
    expect(parsed).toMatchObject({ ok: true, path: ARABIC, width: 750, quality: 75 })
  })

  it("escapes ' ( ) ! * so no browser rewrites the query, and both spellings parse to one image", () => {
    const apostrophe = "/api/media/file/portrait-d'une-laur%C3%A9ate-(1)!.png"
    expect(mediaFilePath(apostrophe)).toBe(apostrophe)
    const url = resizedImageUrl(apostrophe, 640)!
    expect(url).toContain('%27')
    expect(url).not.toMatch(/[!'()*]/)
    // What a browser sends after percent-encoding the raw characters, and the raw form:
    for (const query of [url.split('?')[1], `src=${encodeURIComponent(apostrophe)}&w=640&q=75`]) {
      expect(parseResizeRequest(new URLSearchParams(query))).toMatchObject({ ok: true, path: apostrophe })
    }
  })

  it('falls back to the default quality for one that is not configured', () => {
    expect(resizedImageUrl(PLAIN, 640, 90)).toBe(`/img?src=${encodeURIComponent(PLAIN)}&w=640&q=75`)
  })

  it('leaves SVG, GIF and non-media sources alone (null)', () => {
    expect(resizedImageUrl('/api/media/file/logo.svg', 640)).toBeNull()
    expect(resizedImageUrl('/api/media/file/anim.GIF', 640)).toBeNull()
    expect(resizedImageUrl('https://img.youtube.com/vi/x/hqdefault.jpg', 640)).toBeNull()
  })
})

describe('parseResizeRequest', () => {
  const parse = (q: string) => parseResizeRequest(new URLSearchParams(q))

  it('accepts every configured width', () => {
    for (const w of IMAGE_WIDTHS) {
      expect(parse(`src=${encodeURIComponent(PLAIN)}&w=${w}&q=75`).ok).toBe(true)
    }
  })

  it('rejects unlisted widths, qualities and sources', () => {
    expect(parse(`src=${encodeURIComponent(PLAIN)}&w=641&q=75`).ok).toBe(false)
    expect(parse(`src=${encodeURIComponent(PLAIN)}&w=&q=75`).ok).toBe(false)
    expect(parse(`src=${encodeURIComponent(PLAIN)}&w=6.4e2&q=75`).ok).toBe(false)
    expect(parse(`src=${encodeURIComponent(PLAIN)}&w=640&q=100`).ok).toBe(false)
    expect(parse(`src=${encodeURIComponent(PLAIN)}&w=640&q=abc`).ok).toBe(false)
    expect(parse(`w=640&q=75`).ok).toBe(false)
    // An absolute URL is valid for the loader but not as a route key: one image, one URL.
    expect(parse(`src=${encodeURIComponent(`https://www.lallafatema.ma${PLAIN}`)}&w=640`).ok).toBe(false)
    expect(parse(`src=${encodeURIComponent('/api/users/me')}&w=640`).ok).toBe(false)
  })
})

describe('the next/image loader', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('points media images at /img and leaves everything else unchanged', () => {
    expect(imageLoader({ src: PLAIN, width: 828 })).toBe(`/img?src=${encodeURIComponent(PLAIN)}&w=828&q=75`)
    expect(imageLoader({ src: 'https://img.youtube.com/vi/x/hqdefault.jpg', width: 640 })).toBe(
      'https://img.youtube.com/vi/x/hqdefault.jpg',
    )
    expect(imageLoader({ src: '/api/media/file/logo.svg', width: 640 })).toBe('/api/media/file/logo.svg')
  })

  it('still prefers Cloudflare when NEXT_PUBLIC_IMAGE_HOST is set', async () => {
    vi.stubEnv('NEXT_PUBLIC_IMAGE_HOST', 'https://images.example/')
    vi.resetModules()
    const { default: cf } = await import('../../lib/image-loader')
    expect(cf({ src: PLAIN, width: 640 })).toBe(
      `https://images.example/cdn-cgi/image/width=640,quality=75,format=auto/${PLAIN.slice(1)}`,
    )
  })
})

/* ------------------------------------------------------------------------------------------ */

/**
 * A photo-like PNG: noise PNG cannot compress, like the 2–3 MB PNGs on the live site.
 * xorshift32, not `i * K` — a multiplicative sequence over consecutive `i` steps by a near-
 * constant amount, which PNG's Sub filter compresses to almost nothing.
 */
async function noisyPng(width: number, height: number): Promise<Buffer> {
  const raw = Buffer.alloc(width * height * 3)
  let s = 0x9e3779b9
  for (let i = 0; i < raw.length; i++) {
    s ^= s << 13
    s ^= s >>> 17
    s ^= s << 5
    raw[i] = s >>> 24
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer()
}

type Upstream = { status?: number; body?: Buffer; type?: string; throws?: boolean }

/** Serves `/api/media/file/*` from the given map; records what the route asked for. */
function stubOrigin(files: Record<string, Upstream>) {
  const calls: string[] = []
  vi.stubGlobal('fetch', async (input: URL | string) => {
    const url = new URL(String(input))
    calls.push(url.pathname)
    const file = files[url.pathname]
    if (!file) return new Response('missing', { status: 404 })
    if (file.throws) throw new TypeError('fetch failed')
    return new Response(file.body ? new Uint8Array(file.body) : null, {
      status: file.status ?? 200,
      headers: {
        'content-type': file.type ?? 'image/png',
        ...(file.body ? { 'content-length': String(file.body.length) } : {}),
      },
    })
  })
  return calls
}

const get = (query: string) => GET(new NextRequest(`https://www.lallafatema.ma/img?${query}`))
const q = (path: string, w: number) => `src=${encodeURIComponent(path)}&w=${w}&q=75`

describe('GET /img', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('returns a WebP at the requested width, smaller than the original, cached for a year', async () => {
    const original = await noisyPng(1600, 900)
    const calls = stubOrigin({ [ARABIC]: { body: original } })
    const res = await get(q(ARABIC, 640))

    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/webp')
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    const body = Buffer.from(await res.arrayBuffer())
    const meta = await sharp(body).metadata()
    expect(meta.format).toBe('webp')
    expect(meta.width).toBe(640)
    expect(meta.height).toBe(360)
    expect(body.length).toBeLessThan(original.length)
    expect(calls).toEqual([ARABIC])
  })

  it('never enlarges: a width beyond the source returns the source width', async () => {
    stubOrigin({ [PLAIN]: { body: await noisyPng(500, 300) } })
    const res = await get(q(PLAIN, 1920))
    expect(res.status).toBe(200)
    expect((await sharp(Buffer.from(await res.arrayBuffer())).metadata()).width).toBe(500)
  })

  it('converts a CMYK JPEG to sRGB', async () => {
    const cmyk = await sharp(await noisyPng(800, 600)).toColourspace('cmyk').jpeg().toBuffer()
    expect((await sharp(cmyk).metadata()).space).toBe('cmyk')
    stubOrigin({ [PLAIN]: { body: cmyk, type: 'image/jpeg' } })
    const res = await get(q(PLAIN, 384))
    const meta = await sharp(Buffer.from(await res.arrayBuffer())).metadata()
    expect(meta.space).toBe('srgb')
    expect(meta.width).toBe(384)
  })

  it('serves the original bytes when re-encoding would make the file bigger', async () => {
    // A solid-colour lossless WebP is a few dozen bytes; lossy VP8 carries more overhead.
    const tiny = await sharp({
      create: { width: 8, height: 8, channels: 3, background: '#c03' },
    })
      .webp({ lossless: true })
      .toBuffer()
    const reencoded = await sharp(tiny).webp({ quality: 75 }).toBuffer()
    expect(reencoded.length).toBeGreaterThanOrEqual(tiny.length) // the premise of this test
    stubOrigin({ [PLAIN]: { body: tiny, type: 'image/webp' } })
    const res = await get(q(PLAIN, 16))
    const body = Buffer.from(await res.arrayBuffer())
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/webp')
    expect(body.equals(tiny)).toBe(true)
  })

  it("serves a request whose src a browser re-encoded (%27 for ') without a redirect", async () => {
    const apostrophe = "/api/media/file/d'une.png"
    stubOrigin({ [apostrophe]: { body: await noisyPng(900, 600) } })
    const res = await get(resizedImageUrl(apostrophe, 640)!.split('?')[1])
    expect(res.status).toBe(200)
    expect((await sharp(Buffer.from(await res.arrayBuffer())).metadata()).width).toBe(640)
  })

  it('redirects a non-resizable type (GIF) to the original instead of re-encoding it', async () => {
    stubOrigin({ [PLAIN]: { body: Buffer.from('GIF89a'), type: 'image/gif' } })
    const res = await get(q(PLAIN, 640))
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(PLAIN)
  })

  it('404s a file that does not exist', async () => {
    stubOrigin({})
    const res = await get(q(PLAIN, 640))
    expect(res.status).toBe(404)
  })

  it('falls back to the original, uncached, when the upstream fails or sends nothing', async () => {
    stubOrigin({ [PLAIN]: { throws: true } })
    let res = await get(q(PLAIN, 640))
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(PLAIN)
    expect(res.headers.get('cache-control')).toBe('no-store')

    stubOrigin({ [PLAIN]: { status: 204 } })
    res = await get(q(PLAIN, 640))
    expect(res.status).toBe(302)

    stubOrigin({ [PLAIN]: { status: 500, body: Buffer.from('x') } })
    res = await get(q(PLAIN, 640))
    expect(res.status).toBe(302)

    stubOrigin({ [PLAIN]: { body: Buffer.from('not an image at all'), type: 'image/png' } })
    res = await get(q(PLAIN, 640))
    expect(res.status).toBe(302)
  })

  it('answers 400 to anything but a canonical media request, without fetching', async () => {
    const calls = stubOrigin({})
    for (const bad of [
      `src=${encodeURIComponent('https://evil.example/x.jpg')}&w=640&q=75`,
      `src=${encodeURIComponent('/api/users/me')}&w=640&q=75`,
      `src=${encodeURIComponent('/api/media/file/..%2F..%2Fusers')}&w=640&q=75`,
      `src=${encodeURIComponent(PLAIN)}&w=641&q=75`,
      `src=${encodeURIComponent(PLAIN)}&w=640&q=50`,
      ``,
    ]) {
      const res = await get(bad)
      expect(res.status, bad).toBe(400)
    }
    expect(calls).toEqual([])
  })

  it('redirects any other spelling of a valid request to its canonical URL, without resizing', async () => {
    const calls = stubOrigin({})
    const res = await get(`w=640&src=${encodeURIComponent(PLAIN)}&q=75&cachebust=1`)
    expect(res.status).toBe(308)
    expect(res.headers.get('location')).toBe(`/img?${q(PLAIN, 640)}`)
    expect(calls).toEqual([])
  })
})
