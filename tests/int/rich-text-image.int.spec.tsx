import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { RichTextBody } from '@/components/RichTextBody'

/**
 * Photos inside an article body (rich-text `upload` nodes — 652 of 1,574 live posts have at
 * least one). They used to render as an eager `<img src=original>`; they must now render
 * resized through `/img`, lazily, with the same alt and the same intrinsic size, while every
 * upload shape the new path does not handle still reaches Payload's default converter.
 */

afterEach(() => cleanup())

const para = (t: string) => ({
  type: 'paragraph',
  version: 1,
  direction: 'rtl',
  format: '',
  indent: 0,
  textFormat: 0,
  children: [{ type: 'text', text: t, format: 0, detail: 0, mode: 'normal', style: '', version: 1 }],
})

const doc = (children: unknown[]) => ({
  root: { type: 'root', version: 1, direction: 'rtl', format: '', indent: 0, children },
})

const URL_PNG = '/api/media/file/%D8%B5%D9%88%D8%B1%D8%A9-AbC123.png'

const upload = (value: unknown, fields: Record<string, unknown> | null = null, format = '') => ({
  type: 'upload',
  version: 3,
  format,
  relationTo: 'media',
  value,
  fields,
})

const media = (over: Record<string, unknown> = {}) => ({
  id: 7,
  url: URL_PNG,
  alt: 'نص بديل من المكتبة',
  filename: 'صورة-AbC123.png',
  mimeType: 'image/png',
  width: 1536,
  height: 1024,
  ...over,
})

describe('article-body photos', () => {
  it('render resized through /img with a lazy srcset and the original intrinsic size', () => {
    render(<RichTextBody data={doc([para('قبل'), upload(media(), { alt: 'نص بديل من المحرر' })])} />)
    const img = screen.getByAltText('نص بديل من المحرر') as HTMLImageElement

    expect(img.getAttribute('src')).toBe(`/img?src=${encodeURIComponent(URL_PNG)}&w=1080&q=75`)
    expect(img.getAttribute('loading')).toBe('lazy')
    expect(img.getAttribute('decoding')).toBe('async')
    expect(img.getAttribute('width')).toBe('1536')
    expect(img.getAttribute('height')).toBe('1024')
    expect(img.getAttribute('sizes')).toBe('(max-width: 1000px) 100vw, 1000px')

    const candidates = img.getAttribute('srcset')!.split(', ')
    // Only widths the 1536 px source can fill: 384, 640, 828, 1080, 1200 (not 1920).
    expect(candidates.map((c) => c.split(' ')[1])).toEqual(['384w', '640w', '828w', '1080w', '1200w'])
    for (const c of candidates) expect(c.startsWith('/img?src=')).toBe(true)
    expect(img.outerHTML).not.toContain(`src="${URL_PNG}"`)
  })

  it("falls back to the library's alt text, then to an empty alt", () => {
    render(<RichTextBody data={doc([upload(media())])} />)
    expect(screen.getByAltText('نص بديل من المكتبة')).toBeTruthy()
    cleanup()
    const { container } = render(<RichTextBody data={doc([upload(media({ alt: null }))])} />)
    expect(container.querySelector('img')!.getAttribute('alt')).toBe('')
  })

  it('offers one small candidate for a source narrower than every listed width', () => {
    const { container } = render(<RichTextBody data={doc([upload(media({ width: 300, height: 200 }))])} />)
    const img = container.querySelector('img')!
    expect(img.getAttribute('srcset')).toBe(`/img?src=${encodeURIComponent(URL_PNG)}&w=384&q=75 384w`)
    expect(img.getAttribute('src')).toBe(`/img?src=${encodeURIComponent(URL_PNG)}&w=384&q=75`)
  })

  it('keeps the stored alignment on the image element', () => {
    const { container } = render(<RichTextBody data={doc([upload(media(), null, 'center')])} />)
    expect(container.querySelector('img')!.getAttribute('style')).toContain('text-align: center')
  })

  it("leaves a non-image upload to Payload's default converter (a link to the file)", () => {
    const pdf = media({ mimeType: 'application/pdf', url: '/api/media/file/issue-12.pdf', filename: 'issue-12.pdf' })
    const { container } = render(<RichTextBody data={doc([upload(pdf)])} />)
    const link = container.querySelector('a')!
    expect(link.getAttribute('href')).toBe('/api/media/file/issue-12.pdf')
    expect(container.querySelector('img')).toBeNull()
  })

  it("leaves an image the loader does not resize (SVG) to Payload's default converter", () => {
    const svg = media({ mimeType: 'image/svg+xml', url: '/api/media/file/logo.svg' })
    const { container } = render(<RichTextBody data={doc([upload(svg)])} />)
    const img = container.querySelector('img')!
    expect(img.getAttribute('src')).toBe('/api/media/file/logo.svg')
    expect(img.getAttribute('srcset')).toBeNull()
  })

  it('renders nothing for an unpopulated relation (bare id), as before', () => {
    const { container } = render(<RichTextBody data={doc([para('نص'), upload(7)])} />)
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).toBe('نص')
  })
})
