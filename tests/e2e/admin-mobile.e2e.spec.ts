/**
 * The back office on a phone (iPhone-13-class: 390 px wide, touch, real mobile viewport).
 *
 * Reported 2026-12-03: the admin "works perfectly on the PC, but on the phone the fields are
 * not showing and it's messy". Measured on Payload 3.85.1 + this repo's theme before the fix:
 *
 *  - Live preview hid EVERY field. Payload remembers the toggle per user and per collection
 *    (`payload_preferences` → `{ editViewType: 'live-preview' }`), so switching it on at a PC
 *    follows the journalist to their phone, where Payload gives the preview window
 *    `width: 100%` and the form column, its flex sibling, is crushed to 0 px.
 *  - The open menu is a 100vw grid column, so it shoved the page sideways (644 px wide) and
 *    squeezed the form into a ~190 px strip instead of covering the screen.
 *  - List tables, the tabs strip (Site Settings: 3 of 6 tabs unreachable), the header and the
 *    status strip all ran past the 390 px screen; inputs were 14 px, so iPhone Safari zoomed
 *    on every tap; the date picker opened with its month arrows off the top of the screen.
 *
 * The fix is CSS only: src/styles/admin-mobile.scss. Every test is titled with the gate id it
 * proves in the local ledger (.unlazy/admin-mobile/GATES.md), and every one failed before it.
 *
 * LOCAL DATABASE ONLY. Opening a "create" screen autosaves an empty draft (posts, pages) and
 * the suite seeds an admin account, so pointed at the shared Neon DB — which is production —
 * it would put fixtures in front of the live newsroom. The suite skips itself unless
 * DATABASE_URL is local; E2E_ALLOW_SHARED_DB=1 overrides that deliberately.
 *
 *   DATABASE_URL=postgres://user@127.0.0.1:5432/db PLAYWRIGHT_PORT=3217 \
 *     pnpm test:e2e tests/e2e/admin-mobile.e2e.spec.ts --reporter=line
 */
import { devices, expect, test } from '@playwright/test'
import type { Browser, BrowserContextOptions, Page } from '@playwright/test'
import { getPayload } from 'payload'
import type { CollectionSlug } from 'payload'
import sharp from 'sharp'

import config from '../../src/payload.config.js'
import { login } from '../helpers/login'
import { cleanupTestUser, seedTestUser, testUser } from '../helpers/seedUser'

const PHONE_W = 390

const PHONE: BrowserContextOptions = {
  viewport: { width: PHONE_W, height: 664 },
  screen: { width: PHONE_W, height: 844 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 2,
  userAgent: devices['iPhone 13'].userAgent,
  locale: 'ar',
}

// A portrait tablet: Payload's live-preview squeeze starts at 1024 px, not just on phones.
const TABLET: BrowserContextOptions = {
  ...PHONE,
  viewport: { width: 810, height: 1080 },
  screen: { width: 810, height: 1080 },
  userAgent: devices['iPad (gen 7)'].userAgent,
}

const dbHost = (() => {
  try {
    return new URL(process.env.DATABASE_URL ?? '').hostname
  } catch {
    return ''
  }
})()
const LOCAL_DB = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(dbHost)

test.skip(
  !LOCAL_DB && process.env.E2E_ALLOW_SHARED_DB !== '1',
  `DATABASE_URL host "${dbHost}" is not local; this suite writes drafts and an admin account (see header)`,
)
// Not serial: each test opens its own screen, so one failure must not hide the others.
test.describe.configure({ timeout: 10 * 60_000 })

let page: Page
let baseURL = ''

/**
 * Documents this suite caused to exist. Opening a "create" screen of an autosaving collection
 * (posts, pages) creates a draft and moves the URL to /<id>; each one is recorded here and
 * deleted in afterAll, so a run leaves the database exactly as it found it.
 */
const created: Array<{ slug: string; id: string }> = []

async function signedInPage(browser: Browser, options: BrowserContextOptions): Promise<Page> {
  const context = await browser.newContext({ ...options, baseURL })
  const p = await context.newPage()
  await login({ page: p, serverURL: baseURL, user: testUser })
  return p
}

/** Navigate and let the client hydrate (the nav and doc controls settle after hydration). */
async function open(p: Page, path: string): Promise<void> {
  await p.goto(path)
  await p.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {})
  await p.evaluate(() => document.fonts.ready.then(() => undefined))
  await p.waitForTimeout(300)
  const autosaved = path.match(/^\/admin\/collections\/([^/]+)\/create$/)
  const landed = new URL(p.url()).pathname.match(/^\/admin\/collections\/([^/]+)\/([^/]+)$/)
  if (autosaved && landed && landed[1] === autosaved[1] && landed[2] !== 'create')
    created.push({ slug: landed[1], id: landed[2] })
}

/** innerWidth grows past the device width on a real mobile viewport when content overflows. */
async function widths(p: Page): Promise<{ inner: number; scroll: number }> {
  return p.evaluate(() => ({ inner: window.innerWidth, scroll: document.documentElement.scrollWidth }))
}

async function firstDocId(p: Page, slug: string): Promise<string | number | undefined> {
  const res = await p.request.get(`${baseURL}/api/${slug}?limit=1&depth=0&draft=true`)
  if (!res.ok()) return undefined
  const body = (await res.json()) as { docs?: Array<{ id: string | number }> }
  return body.docs?.[0]?.id
}

async function adminSlugs(p: Page): Promise<{ collections: string[]; globals: string[] }> {
  const res = await p.request.get(`${baseURL}/api/access`)
  expect(res.ok(), 'GET /api/access').toBe(true)
  const body = (await res.json()) as { collections?: Record<string, unknown>; globals?: Record<string, unknown> }
  return {
    // payload-* are Payload's own bookkeeping collections, not admin screens
    collections: Object.keys(body.collections ?? {}).filter((s) => !s.startsWith('payload-')),
    globals: Object.keys(body.globals ?? {}),
  }
}

/** Every edit-type screen: create + first existing doc per collection, every global, the account. */
async function editRoutes(p: Page): Promise<string[]> {
  const { collections, globals } = await adminSlugs(p)
  const routes: string[] = ['/admin/account']
  for (const slug of collections) {
    routes.push(`/admin/collections/${slug}/create`)
    const id = await firstDocId(p, slug)
    if (id !== undefined) routes.push(`/admin/collections/${slug}/${id}`)
  }
  for (const slug of globals) routes.push(`/admin/globals/${slug}`)
  return routes
}

/**
 * In-page geometry helpers, installed once per document. `shown` is the part of an element's
 * width actually on screen after the viewport and every clipping/scrolling ancestor.
 */
const GEOMETRY = `
  window.__lf = {
    visible(el) {
      const cs = getComputedStyle(el)
      if (cs.display === 'none' || cs.visibility === 'hidden') return false
      if (el.closest('[inert]')) return false
      const r = el.getBoundingClientRect()
      return r.width > 0 && r.height > 0
    },
    shown(el) {
      const vw = document.documentElement.clientWidth
      const r = el.getBoundingClientRect()
      let left = Math.max(r.left, 0)
      let right = Math.min(r.right, vw)
      for (let a = el.parentElement; a; a = a.parentElement) {
        if (/(hidden|clip|auto|scroll)/.test(getComputedStyle(a).overflowX)) {
          const ar = a.getBoundingClientRect()
          left = Math.max(left, ar.left)
          right = Math.min(right, ar.right)
        }
      }
      return Math.max(0, right - left)
    },
    name(el) {
      return el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') +
        (el.classList.length ? '.' + [...el.classList].slice(0, 2).join('.') : '')
    },
  }
`

type Box = { left: number; right: number; top: number; bottom: number; width: number; height: number }

async function box(p: Page, selector: string): Promise<Box | null> {
  return p.evaluate((sel) => {
    const el = document.querySelector(sel)
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }
  }, selector)
}

test.beforeAll(async ({ browser }, testInfo) => {
  baseURL = String(testInfo.project.use.baseURL ?? '')
  expect(baseURL, 'playwright baseURL').not.toBe('')
  await seedTestUser()
  page = await signedInPage(browser, PHONE)
  await page.context().addInitScript(GEOMETRY)
})

test.afterAll(async () => {
  await page?.context().close()
  // Local API, like the seed helpers: a cookie-authenticated REST DELETE is refused (403) by
  // Payload's CSRF check unless the origin happens to be on the allowlist.
  const payload = await getPayload({ config })
  for (const { slug, id } of created.splice(0)) {
    await payload
      .delete({ collection: slug as CollectionSlug, id: /^\d+$/.test(id) ? Number(id) : id, overrideAccess: true })
      .catch((err: unknown) => console.warn(`cleanup: ${slug}/${id}: ${(err as Error).message}`))
  }
  await cleanupTestUser()
})

test('G1: no admin screen is wider than the phone', async () => {
  const { collections, globals } = await adminSlugs(page)
  const routes = ['/admin', ...collections.map((s) => `/admin/collections/${s}`), ...(await editRoutes(page))]
  // positive control: the sweep really covers the admin, not an empty list
  expect(routes.length).toBeGreaterThan(collections.length + globals.length + 10)

  const tooWide: string[] = []
  const check = async (what: string) => {
    const { inner, scroll } = await widths(page)
    if (inner !== PHONE_W || scroll > PHONE_W) tooWide.push(`${what}: ${Math.max(inner, scroll)}px`)
  }
  for (const route of routes) {
    await open(page, route)
    await check(route)
  }
  // The list's panels open in place: the Columns picker held a pill wider than the phone.
  for (const panel of ['columns', 'where']) {
    await open(page, '/admin/collections/posts')
    await page.locator(`.list-controls__toggle-${panel}`).click()
    await page.waitForTimeout(500)
    await check(`/admin/collections/posts + ${panel} panel`)
  }
  expect(tooWide, `screens wider than the ${PHONE_W}px phone`).toEqual([])
})

test('G2: live preview leaves every field visible, full width, above the preview', async ({ browser }) => {
  const id = await firstDocId(page, 'posts')
  expect(id, 'a post to open').toBeDefined()
  const tablet = await signedInPage(browser, TABLET)
  await tablet.context().addInitScript(GEOMETRY)
  try {
    for (const p of [page, tablet]) {
      // Payload saves the toggle from a setTimeout (POST /api/payload-preferences/<key>); wait
      // for that write, or a navigation can cancel it and the next load forgets the toggle.
      const toggle = async () => {
        const saved = p.waitForResponse(
          (r) => r.url().includes('/api/payload-preferences/collection-posts') && r.request().method() === 'POST',
        )
        await p.locator('#live-preview-toggler').click()
        expect((await saved).ok(), 'preference saved').toBe(true)
      }
      await open(p, `/admin/collections/posts/${id}`)
      const previewing = p.locator('.collection-edit--is-live-previewing')
      if ((await previewing.count()) === 0) await toggle()
      await expect(previewing).toHaveCount(1)
      // The preference is stored per user, which is how a desktop choice reaches the phone:
      // the state under test must survive a fresh load.
      await open(p, `/admin/collections/posts/${id}`)
      await expect(previewing, 'live preview remembered across loads').toHaveCount(1)

      const vw = await p.evaluate(() => document.documentElement.clientWidth)
      const main = await box(p, '.collection-edit__main')
      const preview = await box(p, '.live-preview-window')
      expect(main, 'form column').not.toBeNull()
      expect(preview, 'preview window').not.toBeNull()
      expect(main!.width, `form column width at ${vw}px`).toBeGreaterThanOrEqual(vw * 0.9)
      expect(preview!.top, 'preview sits below the fields').toBeGreaterThanOrEqual(main!.bottom - 1)
      expect((await widths(p)).scroll).toBeLessThanOrEqual(vw)

      const title = p.locator('#field-title')
      await title.scrollIntoViewIfNeeded()
      await title.click() // actionability: visible, unobscured, receives the tap
      await expect(title).toBeFocused()

      // restore the preference so later tests see the default edit view
      await toggle()
      await expect(previewing).toHaveCount(0)
    }
  } finally {
    await tablet.context().close()
  }
})

test('G3: the menu covers the screen, closes cleanly, and blocks nothing when closed', async () => {
  const id = await firstDocId(page, 'posts')
  await open(page, `/admin/collections/posts/${id}`)
  const openNav = page.locator('aside.nav.nav--nav-open')

  await page.locator('.app-header__mobile-nav-toggler').click()
  await expect(openNav).toHaveCount(1)
  await page.waitForTimeout(400) // opacity transition
  const nav = await box(page, 'aside.nav')
  const wrap = await box(page, '.template-default__wrap')
  const vh = await page.evaluate(() => window.innerHeight)
  expect(await widths(page)).toEqual({ inner: PHONE_W, scroll: PHONE_W })
  expect(nav!.left, 'menu reaches the left edge').toBeLessThanOrEqual(0)
  expect(nav!.right, 'menu reaches the right edge').toBeGreaterThanOrEqual(PHONE_W)
  expect(nav!.top, 'menu starts at the top').toBeLessThanOrEqual(0)
  expect(nav!.bottom, 'menu reaches the bottom').toBeGreaterThanOrEqual(vh - 1)
  expect(wrap!.width, 'page underneath keeps its full width').toBeGreaterThanOrEqual(PHONE_W - 1)
  // Nothing from the page may paint through the sheet. Payload's scroll fades carry
  // z-index 1111 and did: a 43 px gradient square showed over the menu. This strip of the
  // sheet holds no menu content, so every pixel must be the sheet's white.
  const strip = await page.screenshot({ clip: { x: 100, y: 100, width: 100, height: 50 }, scale: 'css' })
  const { data, info } = await sharp(strip).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  let off = 0
  for (let i = 0; i < data.length; i += info.channels) if (Math.min(data[i], data[i + 1], data[i + 2]) < 250) off++
  expect(off, 'page pixels showing through the open menu').toBe(0)

  await page.locator('.nav__mobile-close').click()
  await expect(openNav).toHaveCount(0)
  const title = page.locator('#field-title')
  await title.click() // the closed, invisible menu must not swallow the tap
  await expect(title).toBeFocused()

  await page.locator('.app-header__mobile-nav-toggler').click()
  await expect(openNav).toHaveCount(1)
  await page.locator('aside.nav #nav-categories').click()
  await page.waitForURL(/\/admin\/collections\/categories(\?|$)/)
  await expect(openNav, 'choosing an item closes the menu').toHaveCount(0)
  await page.waitForTimeout(400)
  expect(await widths(page)).toEqual({ inner: PHONE_W, scroll: PHONE_W })
})

test('G4: every tab is on screen and the last one opens its fields', async () => {
  await open(page, '/admin/globals/site-settings')
  const tabs = page.locator('.tabs-field__tab-button')
  const count = await tabs.count()
  expect(count, 'Site Settings tabs').toBeGreaterThanOrEqual(4)

  const cut = await page.evaluate(() => {
    const lf = (window as unknown as { __lf: { shown(e: Element): number } }).__lf
    return [...document.querySelectorAll('.tabs-field__tab-button')]
      .map((t) => ({ t: (t.textContent ?? '').trim(), w: t.getBoundingClientRect().width, s: lf.shown(t) }))
      .filter((x) => x.s < x.w - 1)
      .map((x) => `${x.t}: ${Math.round(x.s)}/${Math.round(x.w)}px shown`)
  })
  expect(cut, 'tabs cut off').toEqual([])

  await tabs.last().click()
  await expect(tabs.last()).toHaveClass(/tabs-field__tab-button--active/)
  const shownFields = await page.evaluate(() => {
    const lf = (window as unknown as { __lf: { visible(e: Element): boolean; shown(e: Element): number } }).__lf
    return [...document.querySelectorAll('.tabs-field .field-type')].filter(
      (f) => lf.visible(f) && lf.shown(f) >= f.getBoundingClientRect().width - 1,
    ).length
  })
  expect(shownFields, 'fields of the last tab, fully on screen').toBeGreaterThan(0)
})

test('G5: every visible field on every edit screen is on screen and usable', async () => {
  const routes = await editRoutes(page)
  expect(routes.length).toBeGreaterThan(10)
  const problems: string[] = []
  let fieldsSeen = 0
  for (const route of routes) {
    await open(page, route)
    const r = await page.evaluate(() => {
      type LF = { visible(e: Element): boolean; shown(e: Element): number; name(e: Element): string }
      const lf = (window as unknown as { __lf: LF }).__lf
      const vw = document.documentElement.clientWidth
      const out: string[] = []
      const fields = [...document.querySelectorAll('.field-type')].filter((f) => lf.visible(f))
      for (const f of fields) {
        const b = f.getBoundingClientRect()
        if (b.left < -1 || b.right > vw + 1 || lf.shown(f) < b.width - 1)
          out.push(`${lf.name(f)} at [${Math.round(b.left)},${Math.round(b.right)}]`)
      }
      // A react-select's own <input> auto-sizes to its text, so the select is measured by its
      // control box instead.
      const textBoxes = [
        ...document.querySelectorAll(
          '.field-type input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=file]), .field-type textarea',
        ),
      ].filter((e) => !e.closest('.rs__control'))
      const selects = [...document.querySelectorAll('.field-type .rs__control')]
      for (const e of [...textBoxes, ...selects].filter((e) => lf.visible(e))) {
        const w = e.getBoundingClientRect().width
        if (w < 160) out.push(`${lf.name(e)} only ${Math.round(w)}px wide`)
      }
      return { out, n: fields.length }
    })
    fieldsSeen += r.n
    for (const o of r.out) problems.push(`${route}: ${o}`)
  }
  expect(fieldsSeen, 'fields inspected across the sweep').toBeGreaterThan(50)
  expect(problems, 'fields off screen, clipped or too narrow').toEqual([])
})

test('G6: header keeps the avatar on screen and its buttons are tappable', async () => {
  // the longest post title is the worst case for the breadcrumb
  const res = await page.request.get(`${baseURL}/api/posts?limit=100&depth=0&draft=true`)
  const docs = ((await res.json()) as { docs: Array<{ id: number; title?: string }> }).docs
  expect(docs.length).toBeGreaterThan(0)
  const longest = docs.reduce((a, b) => ((b.title ?? '').length > (a.title ?? '').length ? b : a))

  for (const route of [`/admin/collections/posts/${longest.id}`, '/admin/account']) {
    await open(page, route)
    const account = await box(page, '.app-header__account')
    const toggler = await box(page, '.app-header__mobile-nav-toggler')
    expect(account, `${route}: avatar`).not.toBeNull()
    expect(account!.left, `${route}: avatar left edge`).toBeGreaterThanOrEqual(0)
    expect(account!.right, `${route}: avatar right edge`).toBeLessThanOrEqual(PHONE_W)
    for (const [what, b] of [['avatar', account!], ['menu button', toggler!]] as const) {
      expect(b.width, `${route}: ${what} width`).toBeGreaterThanOrEqual(40)
      expect(b.height, `${route}: ${what} height`).toBeGreaterThanOrEqual(40)
    }
    expect((await widths(page)).inner).toBe(PHONE_W)
  }
})

test('G7: the status strip shows every item in full', async () => {
  const id = await firstDocId(page, 'posts')
  await open(page, `/admin/collections/posts/${id}`)
  const r = await page.evaluate(() => {
    type LF = { visible(e: Element): boolean; shown(e: Element): number }
    const lf = (window as unknown as { __lf: LF }).__lf
    const items = [...document.querySelectorAll('.doc-controls__meta .doc-controls__list-item')].filter((e) =>
      lf.visible(e),
    )
    return {
      n: items.length,
      cut: items
        .filter((e) => lf.shown(e) < e.getBoundingClientRect().width - 1)
        .map((e) => `${(e.textContent ?? '').trim().slice(0, 30)}: ${Math.round(lf.shown(e))}/${Math.round(e.getBoundingClientRect().width)}px`),
    }
  })
  expect(r.n, 'status, last modified and created').toBeGreaterThanOrEqual(2)
  expect(r.cut, 'strip items cut off').toEqual([])

  // The bar is sticky at `top: -56px`: the strip's band scrolls away and the publish row pins
  // to the very top. A taller band (the wrap made it 72 px) leaves a blank strip above it.
  await page.evaluate(() => window.scrollTo(0, 1500))
  await page.waitForTimeout(400)
  const pinned = await box(page, '.doc-controls__controls-wrapper')
  expect(pinned!.top, 'publish row pinned to the top once scrolled').toBeGreaterThanOrEqual(-1)
  expect(pinned!.top, 'publish row pinned to the top once scrolled').toBeLessThanOrEqual(1)
})

test('G8: inputs and the editor are 16px or larger so iPhone Safari does not zoom', async () => {
  const id = await firstDocId(page, 'posts')
  await open(page, `/admin/collections/posts/${id}`)
  const r = await page.evaluate(() => {
    type LF = { visible(e: Element): boolean; name(e: Element): string }
    const lf = (window as unknown as { __lf: LF }).__lf
    const els = [
      ...document.querySelectorAll(
        'input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=file]), textarea, [contenteditable="true"]',
      ),
    ].filter((e) => lf.visible(e))
    return {
      n: els.length,
      small: els
        .map((e) => ({ e, px: parseFloat(getComputedStyle(e).fontSize) }))
        .filter((x) => x.px < 16)
        .map((x) => `${lf.name(x.e)} ${x.px}px`),
    }
  })
  expect(r.n, 'text inputs on a post').toBeGreaterThanOrEqual(5)
  expect(r.small, 'inputs under 16px').toEqual([])
})

test('G9: the list table scrolls inside its card and its last column is reachable', async () => {
  await open(page, '/admin/collections/posts')
  const r = await page.evaluate(() => {
    const t = document.querySelector('.collection-list .table') as HTMLElement | null
    if (!t) return null
    const vw = document.documentElement.clientWidth
    const card = t.getBoundingClientRect()
    const overflowing = t.scrollWidth > t.clientWidth
    t.scrollTo({ left: getComputedStyle(t).direction === 'rtl' ? -t.scrollWidth : t.scrollWidth })
    const ths = t.querySelectorAll('thead th')
    const last = ths[ths.length - 1]?.getBoundingClientRect()
    return {
      vw,
      card: { left: card.left, right: card.right },
      overflowing,
      columns: ths.length,
      last: last ? { left: last.left, right: last.right } : null,
    }
  })
  expect(r, 'list table').not.toBeNull()
  // measured against the phone, not clientWidth: an overflowing page widens clientWidth too
  expect(r!.vw, 'layout viewport').toBe(PHONE_W)
  expect(r!.card.left, 'card left edge').toBeGreaterThanOrEqual(0)
  expect(r!.card.right, 'card right edge').toBeLessThanOrEqual(PHONE_W)
  // positive control: there really are more columns than fit, so the reveal below is exercised
  expect(r!.overflowing, 'columns wider than the card').toBe(true)
  expect(r!.last!.left, 'last column, scrolled into view').toBeGreaterThanOrEqual(r!.card.left - 1)
  expect(r!.last!.right, 'last column, scrolled into view').toBeLessThanOrEqual(r!.card.right + 1)
  expect((await widths(page)).inner).toBe(PHONE_W)

  // The bulk-action bar is fixed to the bottom of the screen. Empty, it used to cover the last
  // 32 px of the list; with a row selected, "unpublish" was cut and "delete" was off-screen.
  const idle = await box(page, '.collection-list__list-selection')
  expect(idle?.height ?? 0, 'empty bulk bar covering the list').toBe(0)
  await page.locator('.collection-list .table tbody input[type=checkbox]').first().check({ force: true })
  await expect(page.locator('.collection-list__list-selection .list-selection')).toBeVisible()
  const bulk = await page.evaluate(() => {
    type LF = { visible(e: Element): boolean; shown(e: Element): number }
    const lf = (window as unknown as { __lf: LF }).__lf
    const buttons = [...document.querySelectorAll('.collection-list__list-selection button')].filter((b) => lf.visible(b))
    return {
      n: buttons.length,
      cut: buttons
        .filter((b) => {
          const x = b.getBoundingClientRect()
          return x.left < 0 || x.right > 390 || lf.shown(b) < x.width - 1
        })
        .map((b) => (b.textContent ?? '').trim()),
    }
  })
  expect(bulk.n, 'bulk actions (select all, edit, publish, unpublish, delete)').toBeGreaterThanOrEqual(3)
  expect(bulk.cut, 'bulk actions off screen').toEqual([])
  await page.locator('.collection-list .table tbody input[type=checkbox]').first().uncheck({ force: true })
})

test('G10: the date picker opens on screen with a tappable month arrow', async () => {
  const id = await firstDocId(page, 'posts')
  await open(page, `/admin/collections/posts/${id}`)
  const input = page.locator('.date-time-picker input').first()
  await input.scrollIntoViewIfNeeded()
  await input.click()
  const calendar = page.locator('.react-datepicker').first()
  await expect(calendar).toBeVisible()
  await page.waitForTimeout(300)
  const b = await box(page, '.react-datepicker')
  const vh = await page.evaluate(() => window.innerHeight)
  expect(b!.top, 'calendar top').toBeGreaterThanOrEqual(0)
  expect(b!.bottom, 'calendar bottom').toBeLessThanOrEqual(vh)
  expect(b!.left, 'calendar left').toBeGreaterThanOrEqual(0)
  expect(b!.right, 'calendar right').toBeLessThanOrEqual(PHONE_W)
  await page.locator('.react-datepicker__navigation--next').click() // not covered by the sticky bars
  await page.keyboard.press('Escape')
})
