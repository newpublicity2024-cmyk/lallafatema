// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import sharp from 'sharp'

import robots from '@/app/robots'
import { GET } from '@/app/(frontend)/og-image/route'
import { SOCIAL_IMAGE_MAX_BYTES } from '@/lib/image-resize'
import { parseSocialImageRequest, socialImagePath } from '@/lib/image-url'
import { FEED_PATH, SITEMAP_PATH, legacyWordPressTarget } from '@/lib/legacy-wordpress'
import { PUBLIC_MEDIA_PATH, SITE_URL, buildMetadata, socialImageUrl } from '@/lib/seo'
import { proxy } from '@/proxy'

/**
 * Reach regressions against the old WordPress site, measured on 2026-12-09:
 *  - robots.txt `Disallow: /api` hid every article photo (`/api/media/file/*`) from Google
 *    and from social crawlers;
 *  - indexable pages sent none of the robots directives Yoast sent (`max-image-preview:large`
 *    is what lets Google show a large image in Discover / Top Stories);
 *  - og:image was the 1–3 MB original, too heavy for WhatsApp previews;
 *  - Yoast's `/sitemap_index.xml` and WordPress's `/feed/` answered 404.
 */

const PNG_PATH = '/api/media/file/%D8%B5%D9%88%D8%B1%D8%A9-hero.png'
const JPG_PATH = '/api/media/file/cover-19.jpg'

describe('robots.txt', () => {
  const { rules } = robots()
  const all = (Array.isArray(rules) ? rules : [rules]).find((r) => r.userAgent === '*')!
  const list = (v: string | string[] | undefined) => (Array.isArray(v) ? v : v ? [v] : [])

  it('allows public media files while /api, /admin and /preview stay disallowed', () => {
    expect(list(all.allow)).toEqual(expect.arrayContaining(['/', PUBLIC_MEDIA_PATH]))
    expect(list(all.disallow)).toEqual(expect.arrayContaining(['/api', '/admin', '/preview']))
  })

  it('makes the media Allow the longer (winning) match inside /api, and nothing wider', () => {
    // Google/Bing/Twitter apply the longest matching rule; the Allow must be inside /api and
    // longer than it, so it wins for media files and nowhere else.
    expect(PUBLIC_MEDIA_PATH.startsWith('/api/')).toBe(true)
    expect(PUBLIC_MEDIA_PATH.length).toBeGreaterThan('/api'.length)
    expect(PUBLIC_MEDIA_PATH).toBe('/api/media/file/')
  })
})

describe('buildMetadata robots directives', () => {
  it('sends the Yoast set on indexable pages', () => {
    const meta = buildMetadata({ title: 't', path: '/celebrities/x-1' })
    expect(meta.robots).toEqual({
      index: true,
      follow: true,
      'max-image-preview': 'large',
      'max-snippet': -1,
      'max-video-preview': -1,
    })
  })

  it('sends only noindex/nofollow on noindex pages', () => {
    const meta = buildMetadata({ title: 't', path: '/search', noIndex: true })
    expect(meta.robots).toEqual({ index: false, follow: false })
  })
})

describe('social (og:image) URLs', () => {
  it('points same-site media at /og-image, relative or absolute', () => {
    const expected = `/og-image?src=${encodeURIComponent(PNG_PATH)}`
    expect(socialImagePath(PNG_PATH)).toBe(expected)
    expect(socialImagePath(`https://www.lallafatema.ma${PNG_PATH}`)).toBe(expected)
    expect(socialImagePath(`https://lallafatema.ma${PNG_PATH}`)).toBe(expected)
    expect(socialImageUrl(`${SITE_URL}${PNG_PATH}`)).toBe(`${SITE_URL}${expected}`)
  })

  it('leaves everything that is not a resizable same-site media file unchanged', () => {
    expect(socialImagePath('/api/media/file/logo.svg')).toBeNull()
    expect(socialImagePath('/api/media/file/anim.GIF')).toBeNull()
    expect(socialImagePath('https://evil.example/api/media/file/x.jpg')).toBeNull()
    expect(socialImagePath('/api/posts/1')).toBeNull()
    const cf = 'https://img.example/cdn-cgi/image/width=1200/https://lallafatema.ma/x.jpg'
    expect(socialImageUrl(cf)).toBe(cf)
    expect(socialImageUrl(undefined)).toBeUndefined()
    expect(socialImageUrl(null)).toBeUndefined()
  })

  it('round-trips: the route accepts exactly what the builder emits', () => {
    const query = socialImagePath(PNG_PATH)!.split('?')[1]
    const parsed = parseSocialImageRequest(new URLSearchParams(query))
    expect(parsed).toEqual({ ok: true, path: PNG_PATH, canonicalQuery: query })
    expect(parseSocialImageRequest(new URLSearchParams(`src=${encodeURIComponent(`https://www.lallafatema.ma${PNG_PATH}`)}`)).ok).toBe(false)
    expect(parseSocialImageRequest(new URLSearchParams('src=%2Fapi%2Fusers%2Fme')).ok).toBe(false)
  })

  it('puts the light variant in og:image and twitter:image at the declared 1200×630', () => {
    const meta = buildMetadata({ title: 't', path: '/x-1', image: `${SITE_URL}${JPG_PATH}` })
    const og = `${SITE_URL}/og-image?src=${encodeURIComponent(JPG_PATH)}`
    expect(meta.openGraph?.images).toEqual([{ url: og, width: 1200, height: 630, alt: 't' }])
    expect(meta.twitter?.images).toEqual([og])
  })
})

/** Deterministic noise — the worst case for JPEG size. */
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

function stubOrigin(files: Record<string, Upstream>) {
  vi.stubGlobal('fetch', async (input: URL | string) => {
    const url = new URL(String(input))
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
}

const getOg = (query: string) => GET(new NextRequest(`https://www.lallafatema.ma/og-image?${query}`))
const src = (path: string) => `src=${encodeURIComponent(path)}`

describe('GET /og-image', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('turns a heavy 4000 px PNG into a 1200×630 JPEG within the byte ceiling, cached a year', async () => {
    const original = await noisyPng(4000, 2600)
    stubOrigin({ [PNG_PATH]: { body: original } })
    const res = await getOg(src(PNG_PATH))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/jpeg')
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    const body = Buffer.from(await res.arrayBuffer())
    const meta = await sharp(body).metadata()
    expect([meta.format, meta.width, meta.height]).toEqual(['jpeg', 1200, 630])
    expect(body.length).toBeLessThanOrEqual(SOCIAL_IMAGE_MAX_BYTES)
  }, 60_000)

  it('flattens transparency onto white and always emits the declared size, even from a small source', async () => {
    const transparent = await sharp({
      create: { width: 300, height: 200, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toBuffer()
    stubOrigin({ [PNG_PATH]: { body: transparent } })
    const res = await getOg(src(PNG_PATH))
    const body = Buffer.from(await res.arrayBuffer())
    const { data, info } = await sharp(body).raw().toBuffer({ resolveWithObject: true })
    expect([info.width, info.height]).toEqual([1200, 630])
    expect(Math.min(data[0], data[1], data[2])).toBeGreaterThanOrEqual(250)
  })

  it('rejects foreign or non-media sources and canonicalises extra parameters', async () => {
    stubOrigin({})
    expect((await getOg(`src=${encodeURIComponent('https://evil.example/x.jpg')}`)).status).toBe(400)
    expect((await getOg('src=%2Fapi%2Fusers%2Fme')).status).toBe(400)
    const extra = await getOg(`${src(JPG_PATH)}&w=99`)
    expect(extra.status).toBe(308)
    expect(extra.headers.get('location')).toBe(`/og-image?${src(JPG_PATH)}`)
  })

  it('404s a missing file and falls back to the original on upstream failure or GIF', async () => {
    stubOrigin({ [JPG_PATH]: { throws: true }, '/api/media/file/a.gif': { body: Buffer.from('GIF89a'), type: 'image/gif' } })
    expect((await getOg(src('/api/media/file/none.jpg'))).status).toBe(404)
    const failed = await getOg(src(JPG_PATH))
    expect([failed.status, failed.headers.get('location')]).toEqual([302, JPG_PATH])
    const gif = await getOg(src('/api/media/file/a.gif'))
    expect([gif.status, gif.headers.get('location')]).toEqual([302, '/api/media/file/a.gif'])
  })
})

describe('old WordPress sitemap and feed URLs', () => {
  it.each([
    '/sitemap_index.xml',
    '/post-sitemap.xml',
    '/post-sitemap7.xml',
    '/post-sitemap10.xml',
    '/page-sitemap.xml',
    '/category-sitemap.xml',
    '/post_tag-sitemap2.xml',
    '/author-sitemap.xml',
    '/archive-template-sitemap.xml',
    '/penci-block-sitemap.xml',
    '/wp-sitemap.xml',
    '/wp-sitemap-posts-post-1.xml',
  ])('%s → /sitemap.xml', (path) => {
    expect(legacyWordPressTarget(path)).toBe(SITEMAP_PATH)
  })

  it.each([
    '/feed',
    '/feed/',
    '/feed/rss2/',
    '/feed/atom',
    '/category/%D8%A7%D9%84%D8%B1%D8%A6%D9%8A%D8%B3%D9%8A%D8%A9/%D9%85%D8%B4%D8%A7%D9%87%D9%8A%D8%B1/feed/',
    '/%D9%81%D9%88%D9%86%D8%AF%D8%A7%D9%86/feed',
  ])('%s → /rss.xml', (path) => {
    expect(legacyWordPressTarget(path)).toBe(FEED_PATH)
  })

  it.each([
    '/sitemap.xml',
    '/news-sitemap.xml',
    '/rss.xml',
    '/',
    '/celebrities',
    '/celebrities/feed-the-kids-12',
    '/feedback',
    '/magazine/12',
    '/img',
  ])('%s is a live route — left alone', (path) => {
    expect(legacyWordPressTarget(path)).toBeNull()
  })

  it('the proxy answers them with a 301 before (and without) fetching the redirect map', async () => {
    const fetchSpy = vi.fn(async () => {
      throw new Error('redirect map must not be needed')
    })
    vi.stubGlobal('fetch', fetchSpy)
    try {
      const res = await proxy(new NextRequest('https://www.lallafatema.ma/sitemap_index.xml?x=1'))
      expect(res.status).toBe(301)
      expect(res.headers.get('location')).toBe('https://www.lallafatema.ma/sitemap.xml')
      const feed = await proxy(new NextRequest('https://www.lallafatema.ma/feed'))
      expect([feed.status, feed.headers.get('location')]).toEqual([301, 'https://www.lallafatema.ma/rss.xml'])
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('the proxy still serves the per-post redirect map for everything else', async () => {
    vi.stubGlobal('fetch', async () =>
      Response.json({ '/فوندان/': { to: '/kitchen/fondant-12', type: 301 } }),
    )
    try {
      const res = await proxy(new NextRequest('https://www.lallafatema.ma/%D9%81%D9%88%D9%86%D8%AF%D8%A7%D9%86'))
      expect([res.status, res.headers.get('location')]).toEqual([301, 'https://www.lallafatema.ma/kitchen/fondant-12'])
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
