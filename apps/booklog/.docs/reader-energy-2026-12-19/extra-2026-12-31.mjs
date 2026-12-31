/* global process, console, URL */
/* global window, document, localStorage, PerformanceObserver, Event */
// 수동 측정 전용. 로컬 EPUB의 본문, 경로, 위치 문자열은 출력하지 않는다.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from '@playwright/test'
import { mockReader, waitUntilReady } from './local-energy-fixture.mjs'

const dir = process.env.BOOKLOG_REAL_EPUB_DIR
const files = fs
  .readdirSync(dir)
  .filter((n) => /\.epub$/i.test(n))
  .sort()
const scan = JSON.parse(fs.readFileSync(new URL('results/scan.json', import.meta.url)))
const browser = await chromium.launch({ channel: 'chrome' })
const baseURL = 'http://127.0.0.1:8090'
const round = (x) => +x.toFixed(2)

async function run(id, font) {
  const chapter = { 1: 8, 31: 4 }[id]
  const book = fs.readFileSync(path.join(dir, files[id]))
  assert.equal(+(book.length / 1048576).toFixed(1), scan[id].MiB)
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })
  try {
    const page = await context.newPage()
    const wait = (ms) => page.waitForTimeout(ms)
    const requests = []
    let errors = 0
    page.on('pageerror', () => errors++)
    await mockReader(page, book)
    await page.route('**/*', (route) => {
      const u = new URL(route.request().url())
      if (/^https?:$/.test(u.protocol) && u.origin !== baseURL) return route.abort()
      if (/^\/(x?api)\//.test(u.pathname)) requests.push(u.pathname.split('/').at(-1))
      return route.fallback()
    })
    await page.addInitScript((fontSizePercent) => {
      if (window === window.top) {
        localStorage.setItem(
          'booklog:reader-settings:real-book-user',
          JSON.stringify({ theme: 'night', fontSizePercent })
        )
      }
    }, font)
    const cdp = await context.newCDPSession(page)
    await cdp.send('Performance.enable')
    const metrics = async () =>
      Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]))
    await page.goto('/books/book/read')
    await waitUntilReady(page)
    await page.waitForFunction(
      () => window.Alpine.$data(document.querySelector('section[x-data]')).progressLocationsStatus === 'ready',
      null,
      { timeout: 90000 }
    )
    await page.evaluate((i) => {
      window.c = window.Alpine.$data(document.querySelector('section[x-data]'))
      window.c.goToTocItem({ href: window.__book.spine.spineItems[i].href, label: 'test' })
    }, chapter)
    await page.waitForFunction(
      (i) =>
        window.__book.rendition.manager.views.all().some((v) => v.section.index === i && v.contents?.document?.body),
      chapter
    )
    await wait(1800)
    const setup = await page.evaluate((i) => {
      const manager = window.__book.rendition.manager
      const frame = manager.views
        .all()
        .find((v) => v.section.index === i)
        .iframe.getBoundingClientRect()
      const box = manager.container
      window.box = box
      box.scrollTop += frame.top - box.getBoundingClientRect().top + (frame.height - box.clientHeight) * 0.4
      window.long = []
      new PerformanceObserver((list) => window.long.push(...list.getEntries().map((e) => e.duration))).observe({
        type: 'longtask',
      })
      window.scrolls = 0
      box.addEventListener('scroll', () => window.scrolls++, { passive: true })
      return {
        actual: Number(window.c.readerFontSizePercent),
        height: Math.round(frame.height),
        theme: window.c.readerTheme,
      }
    }, chapter)
    assert.equal(setup.actual, font)
    assert.equal(setup.theme, 'night')
    await wait(6500)
    async function sample(label, action) {
      const top = await page.evaluate(() => {
        window.long.length = 0
        window.scrolls = 0
        return window.box.scrollTop
      })
      const start = requests.length
      const a = await metrics()
      await action()
      const b = await metrics()
      const details = await page.evaluate(
        (top) => ({
          long: window.long,
          scrolls: window.scrolls,
          delta: Math.round(window.box.scrollTop - top),
          conflict: window.c.positionConflictOpen,
          finish: window.c.finishPromptOpen,
          visible: document.visibilityState,
        }),
        top
      )
      const ms = (k) => round((b[k] - a[k]) * 1000)
      console.log(
        JSON.stringify({
          id,
          font,
          ...setup,
          label,
          version: browser.version(),
          elapsedMs: ms('Timestamp'),
          taskMs: ms('TaskDuration'),
          scriptMs: ms('ScriptDuration'),
          layoutMs: ms('LayoutDuration'),
          layouts: b.LayoutCount - a.LayoutCount,
          requests: requests.slice(start),
          errors,
          ...details,
        })
      )
    }
    await sample('idle', () => wait(21000))
    for (const rate of [1, 4]) {
      await cdp.send('Emulation.setCPUThrottlingRate', { rate })
      for (let i = 1; i <= 3; i++) {
        await sample('scroll-' + rate + 'x-' + i, async () => {
          for (const d of [1, 1, -1, -1]) {
            await page.evaluate((d) => window.box.scrollBy({ top: d * 540, behavior: 'smooth' }), d)
            await wait(1100)
          }
        })
      }
    }
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
    await wait(6000)
    if (id === 31 && font === 100) {
      // Headless 탭 전환은 visible로 남으므로 reader-sessions.spec.mjs처럼 앱의 이벤트 경로만 재현한다.
      const visibility = (state) =>
        page.evaluate((state) => {
          Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
          Object.defineProperty(document, 'hidden', { configurable: true, get: () => state === 'hidden' })
          document.dispatchEvent(new Event('visibilitychange'))
        }, state)
      for (const seconds of [4, 32, 4]) {
        await sample('hide', async () => {
          await visibility('hidden')
          await wait(500)
        })
        await sample('hidden-' + seconds, () => wait(seconds * 1000))
        await sample('return-' + seconds, async () => {
          await visibility('visible')
          await wait(2000)
        })
      }
      await sample('settled', () => wait(21000))
    }
  } finally {
    await context.close()
  }
}
try {
  for (const [id, font] of [
    [1, 100],
    [1, 200],
    [31, 200],
    [31, 100],
  ])
    await run(id, font)
} finally {
  await browser.close()
}
