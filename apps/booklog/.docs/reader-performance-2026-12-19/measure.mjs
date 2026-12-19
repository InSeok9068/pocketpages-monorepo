/* global process, console, URL, window, document, localStorage, IDBObjectStore, PerformanceObserver, requestAnimationFrame, performance, Alpine, __book, c, p, player, booklogAudio, Buffer, setTimeout */
import { chromium, webkit } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { mockReader, wav } from '../reader-energy-2026-12-19/local-energy-fixture.mjs'
import { audioChunkPayload, audioProgressPayload, listBookmarksPayload } from '../../tests/fake-booklog-api.mjs'

const [mode, ...ids] = process.argv.slice(2)
const dir = process.env.BOOKLOG_REAL_EPUB_DIR
const chapters = { 1: 8, 31: 4, 42: 8, 44: 53, 46: 23, 54: 17 }
const scan = JSON.parse(fs.readFileSync(new URL('../reader-energy-2026-12-19/results/scan.json', import.meta.url)))
const files = fs
  .readdirSync(dir)
  .filter((n) => /\.epub$/i.test(n))
  .sort()
if (
  ![
    'pilot',
    'startup',
    'ui',
    'slow',
    'cycles',
    'search',
    'no-list',
    'mse',
    'file',
    'mp3-file',
    'clicks',
    'webkit',
    'network',
  ].includes(mode)
  || !ids.length
)
  throw Error('측정 모드와 책 번호가 필요합니다.')
const reader = fs.readFileSync(new URL('../../pb_hooks/pages/assets/booklog-reader.js', import.meta.url), 'utf8')
const touch = 'bookCacheWritePromise = touchCachedBookBuffer().catch(function () {})'
if (!reader.includes(touch)) throw Error('캐시 계측 지점 확인 필요')
const base = 'http://127.0.0.1:8090'
const out = '.cache/booklog-performance/'
fs.mkdirSync(out, { recursive: true })
const log = out + mode + '-' + Date.now() + '.jsonl'
const chrome = mode !== 'webkit'
const browser = await (chrome ? chromium.launch({ channel: 'chrome' }) : webkit.launch())
const round = (n) => +n.toFixed(2)
const mb = (n) => round(n / 1048576)
const mp3 = Buffer.alloc(417 * 460)
for (let i = 0; i < 460; i++) mp3.set([255, 251, 144, 100], 417 * i)
const seconds = mode === 'file' ? 30 : (460 * 1152) / 44100
const timeline = Array(4).fill(seconds)

function probe() {
  if (window !== window.top) return
  localStorage.setItem('booklog:reader-settings:real-book-user', JSON.stringify({ theme: 'night' }))
  const now = () => Math.round(performance.now())
  const p = (window.p = {
    idb: [],
    long: [],
    frames: [],
    live: 0,
    mse: 0,
    appends: 0,
    ready: 0,
    first: 0,
    locations: 0,
  })
  for (const type of ['longtask', 'long-animation-frame']) {
    if (!window.PerformanceObserver?.supportedEntryTypes?.includes(type)) continue
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (type === 'longtask') p.long.push([Math.round(e.startTime), Math.round(e.duration)])
        else
          p.frames.push([
            Math.round(e.startTime),
            Math.round(e.duration),
            Math.round(e.blockingDuration),
            Math.round(e.scripts.reduce((n, s) => n + s.forcedStyleAndLayoutDuration, 0)),
          ])
      }
    }).observe({ type, buffered: true })
  }
  for (const method of ['get', 'put']) {
    const fn = IDBObjectStore.prototype[method]
    IDBObjectStore.prototype[method] = function (...args) {
      const start = now(),
        req = fn.apply(this, args)
      if (this.name === 'epubBuffers') {
        const sample = { method, start, sync: now() - start, bytes: args[0]?.buffer?.byteLength || 0 }
        p.idb.push(sample)
        req.addEventListener('success', () => {
          sample.ms = now() - start
        })
        this.transaction.addEventListener('complete', () => {
          sample.commit = now() - start
        })
      }
      return req
    }
  }
  const urls = new Set(),
    create = URL.createObjectURL.bind(URL),
    revoke = URL.revokeObjectURL.bind(URL)
  URL.createObjectURL = (value) => {
    const url = create(value)
    if (window.MediaSource && value instanceof window.MediaSource) p.mse++
    urls.add(url)
    p.live = urls.size
    return url
  }
  URL.revokeObjectURL = (url) => {
    urls.delete(url)
    p.live = urls.size
    revoke(url)
  }
  if (window.SourceBuffer) {
    const append = window.SourceBuffer.prototype.appendBuffer
    window.SourceBuffer.prototype.appendBuffer = function (...args) {
      p.appends++
      return append.apply(this, args)
    }
  }
  function check() {
    const root = document.querySelector('section[x-data]')
    if (root && window.Alpine && root._x_dataStack && !window.c) window.c = Alpine.$data(root)
    if (
      !p.first
      && window.__book
      && [...document.querySelectorAll('iframe')].some((f) => {
        const box = f.getBoundingClientRect()
        return (
          box.width
          && box.bottom > 0
          && box.top < window.innerHeight
          && f.contentDocument?.body?.childElementCount
          && window.getComputedStyle(f).visibility === 'visible'
        )
      })
    )
      p.first = now()
    if (!p.ready && window.c?.bookReady) p.ready = now()
    if (!p.locations && window.c?.progressLocationsStatus === 'ready') p.locations = now()
    if (!p.ready || !p.locations || !p.first) requestAnimationFrame(check)
  }
  requestAnimationFrame(check)
}

async function run(id, context, variant, iteration, book) {
  const page = await context.newPage()
  page.setDefaultTimeout(30000)
  let errors = 0,
    skipped = 0,
    count = 0,
    failSave = false,
    delay = 0,
    failChunk = false,
    failRead = false
  const requests = {}
  page.on('pageerror', () => errors++)
  page.on('console', (msg) => {
    if (msg.type() === 'warning' && msg.text().includes('search-section-skipped')) skipped++
  })
  const state = await mockReader(page, book)
  if (mode === 'mp3-file')
    await page.addInitScript(() => {
      window.MediaSource = undefined
    })
  await page.addInitScript(probe)
  if (mode === 'no-list')
    await page.addInitScript(() =>
      document.addEventListener('alpine:init', () => {
        document.querySelector('template[x-for^="result in searchResults"]').remove()
      })
    )
  await page.route('**/*', async (route) => {
    const req = route.request(),
      u = new URL(req.url()),
      name = u.pathname.split('/').at(-1)
    if (!/^https?:$/.test(u.protocol)) return route.fallback()
    if (u.origin !== base) return route.abort()
    if (u.pathname === '/assets/booklog-reader.js' && variant === 'no-touch')
      return route.fulfill({
        contentType: 'application/javascript',
        body: reader.replace(touch, 'bookCacheWritePromise = Promise.resolve()'),
      })
    if (
      ![
        'test.epub',
        'save-progress',
        'load-progress',
        'save-reading-session',
        'list-bookmarks',
        'list-highlights',
        'audio-progress',
        'audio-chunk',
        'audio-file',
      ].includes(name)
    )
      return route.fallback()
    const key = req.method() + ' ' + name
    requests[key] = (requests[key] || 0) + 1
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
    if (
      (failSave && name === 'audio-progress' && req.method() === 'POST')
      || (failChunk && name === 'audio-chunk')
      || (failRead && name === 'save-progress')
    ) {
      failChunk = false
      requests.failed = (requests.failed || 0) + 1
      return route.fulfill({ status: 503, json: { ok: false } })
    }
    if (name === 'list-bookmarks')
      return route.fulfill({
        json: listBookmarksPayload(
          Array.from({ length: count }, (_, i) => ({ id: String(i), label: 'test ' + i, progressPercent: 50 }))
        ),
      })
    if (name === 'audio-progress')
      return route.fulfill({ json: req.method() === 'POST' ? { ok: true } : audioProgressPayload(null, timeline) })
    if (name === 'audio-chunk') {
      const index = Number(u.searchParams.get('chunkIndex')),
        section = Number(u.searchParams.get('sectionIndex'))
      return route.fulfill({
        json: audioChunkPayload({
          sectionIndex: section,
          sectionOrder: [section],
          chunkCount: 4,
          chunkId: 'fixture' + index,
          timeline,
          parts: [{ text: 'local controlled test sentence.', durationSeconds: seconds }],
        }),
      })
    }
    if (name === 'audio-file')
      return route.fulfill(
        mode === 'file' ? { body: wav, contentType: 'audio/wav' } : { body: mp3, contentType: 'audio/mpeg' }
      )
    return route.fallback()
  })
  const cdp = chrome ? await context.newCDPSession(page) : null
  if (cdp) await cdp.send('Performance.enable')
  const metrics = async () =>
    cdp ? Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value])) : {}
  function delta(a, b) {
    if (!cdp) return {}
    const diff = (k) => round(1000 * (b[k] - a[k]))
    return {
      task: diff('TaskDuration'),
      thread: diff('ThreadTime'),
      script: diff('ScriptDuration'),
      layout: diff('LayoutDuration'),
      style: diff('RecalcStyleDuration'),
      layouts: b.LayoutCount - a.LayoutCount,
      heap: mb(b.JSHeapUsedSize),
    }
  }
  function emit(action, data) {
    const row = {
      mode,
      id,
      version: browser.version(),
      variant,
      iteration,
      action,
      ...data,
      requests,
      errors,
      skipped,
      saves: state.saves,
    }
    fs.appendFileSync(log, JSON.stringify(row) + '\n')
    console.log(
      id,
      variant,
      action,
      data.ms ?? data.ready ?? data.heap,
      data.task ?? '',
      data.results ?? '',
      data.long?.length ?? '',
      errors
    )
  }
  const initial = await metrics()
  await page.goto('/books/book/read', { waitUntil: 'commit' })
  await page.waitForFunction(() => window.p?.ready || window.c?.errorMessage, null, { timeout: 120000 })
  const ready = await metrics()
  await page.waitForFunction(() => window.p.locations && window.p.first, null, { timeout: 120000 })
  const locations = await metrics()
  await page.waitForTimeout(400)
  await page.waitForFunction(() => p.idb.every((op) => op.commit !== undefined))
  const start = await page.evaluate(() => {
    window.player = document.querySelector('#reader-cloud-audio')
    return { ...p, toc: c.tocItems.length, spine: __book.spine.spineItems.length }
  })
  emit('open', {
    ...start,
    bytes: book.length,
    display: delta(initial, ready),
    background: delta(ready, locations),
    tail: delta(locations, await metrics()),
  })
  if (mode === 'startup') {
    await page.close()
    return
  }
  if (mode === 'slow') await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
  const wait = (ms) => page.waitForTimeout(ms)
  const frames = () =>
    page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  async function step(action, fn, settle = 0) {
    const before = await metrics()
    const begin = await page.evaluate(() => performance.now())
    await fn()
    await frames()
    const ms = round((await page.evaluate(() => performance.now())) - begin)
    if (settle) await wait(settle)
    const after = await metrics()
    const info = await page.evaluate((begin) => {
      const b = player.buffered
      const key = 'booklog-audio-pending:' + window.booklogReaderConfig.readerCacheKey
      return {
        long: p.long.filter((e) => e[0] >= Math.floor(begin)),
        frames: p.frames.filter((e) => e[0] >= Math.floor(begin)),
        elements: document.getElementsByTagName('*').length,
        results: c.searchResults.length,
        rows: document.querySelectorAll('[x-on\\:click="goToSearchResult(result)"]').length,
        views: __book.rendition.manager.views.all().length,
        iframes: document.querySelectorAll('iframe').length,
        live: p.live,
        bookmarks: c.bookmarks.length,
        ...(p.mse || c.cloudAudioSession || p.audio
          ? {
              mse: p.mse,
              appends: p.appends,
              position: Math.round(c.cloudAudioPosition),
              active: c.cloudAudioActive,
              session: c.cloudAudioSession,
              pending: Object.keys(JSON.parse(localStorage.getItem(key) || '{}')).length,
              buffered: b.length ? Math.round(b.end(b.length - 1) - b.start(0)) : 0,
            }
          : {}),
      }
    }, begin)
    emit(action, { ms, settle, ...delta(before, after), ...info })
  }
  async function gc(action) {
    if (!cdp) return
    await wait(350)
    const raw = await metrics()
    await cdp.send('HeapProfiler.collectGarbage')
    await cdp.send('HeapProfiler.collectGarbage')
    const m = await metrics()
    const dom = await cdp.send('Memory.getDOMCounters')
    const heap = await cdp.send('Runtime.getHeapUsage')
    const info = await page.evaluate(() => ({
      live: p.live,
      views: __book.rendition.manager.views.all().length,
      iframes: document.querySelectorAll('iframe').length,
      loaded: __book.spine.spineItems.filter((s) => s.document).length,
      elements: document.getElementsByTagName('*').length,
      results: c.searchResults.length,
    }))
    emit(action, {
      before: mb(raw.JSHeapUsedSize),
      heap: mb(m.JSHeapUsedSize),
      backing: mb(heap.backingStorageSize),
      ...dom,
      ...info,
    })
  }
  const jump = async (index) => {
    await page.evaluate((i) => c.goToTocItem({ href: __book.spine.spineItems[i].href, label: 'test' }), index)
    await page.waitForFunction(
      (i) =>
        !c.loading
        && __book.rendition.manager.views.all().some((v) => v.section.index === i && v.contents?.document?.body),
      index
    )
  }
  const target = chapters[id]
  await step('chapter', () => jump(target), 900)
  const search = async (q) => {
    await page.evaluate((query) => {
      c.searchQuery = query
      c.performSearch()
    }, q)
    await page.waitForFunction(() => !c.searching)
  }
  const empty = '__unmatched_734596__'
  if (['ui', 'slow', 'pilot', 'webkit'].includes(mode)) {
    await step('controls', () => page.evaluate(() => c.toggleControls()))
    for (const name of ['toc', 'toc-again']) {
      await step(name, () =>
        page.evaluate(() => {
          c.openToc()
          return window.booklogReaderLogic.prepareToc(c)
        })
      )
      await step('close-' + name, () => page.evaluate(() => c.closeToc()))
    }
    for (const [method, arg] of [
      ['increaseReaderFontSize'],
      ['setReaderLineHeight', 'loose'],
      ['setReaderPageMargin', 'wide'],
      ['setReaderTheme', 'sepia'],
      ['resetReaderSettings'],
      ['setReaderTheme', 'night'],
    ]) {
      await step(method + (arg || ''), () => page.evaluate(([key, value]) => c[key](value), [method, arg]), 800)
    }
    for (const [width, height] of [
      [844, 390],
      [390, 844],
    ])
      await step('width-' + width, () => page.setViewportSize({ width, height }), 900)
    await step('highlights', () => page.evaluate(() => c.openHighlights()), 200)
    await page.evaluate(() => c.closeHighlights())
    for (count of [10, 250, 0]) {
      await step('bookmarks-' + count, async () => {
        await page.evaluate(() => c.openBookmarks())
        await page.waitForFunction((n) => !c.bookmarksLoading && c.bookmarks.length === n, count)
      })
      await page.evaluate(() => c.closeBookmarks())
    }
  }
  if (['ui', 'slow', 'search', 'no-list', 'pilot', 'webkit'].includes(mode)) {
    await step('search-panel', () => page.evaluate(() => c.openSearch()), 150)
    await step('no-match', () => search(empty))
    await gc('gc-before')
    await step('matches', () => search('있었다'))
    await step('repeat', () => search('있었다'))
    if (await page.evaluate(() => !!c.searchResults.length)) {
      await step(
        'result-jump',
        async () => {
          await page.evaluate(() => c.goToSearchResult(c.searchResults[Math.floor(c.searchResults.length / 2)]))
          await page.waitForFunction(() => !c.loading && !!c.returnPosition)
        },
        400
      )
      await step(
        'return',
        async () => {
          await page.evaluate(() => c.returnToReadingPosition())
          await page.waitForFunction(() => !c.loading && !c.returnPosition)
        },
        400
      )
      await page.evaluate(() => c.openSearch())
    }
    if (['search', 'no-list'].includes(mode)) {
      await step('clear-previous', () => search(''))
      await gc('gc-pre-stress')
      await step('single-char', () => search('그'), 200)
    }
    await step('close-results', () => page.evaluate(() => c.closeSearch()), 250)
    await gc('gc-closed')
    await step('clear', () => search(''))
    await gc('gc-cleared')
  }
  if (mode === 'cycles') {
    await gc('gc-0')
    for (let i = 1; i <= 20; i++) {
      await step(
        'cycle-' + i,
        async () => {
          await jump((target + 3) % start.spine)
          await frames()
          await jump(target)
          await page.evaluate(() => {
            c.openToc()
            return window.booklogReaderLogic.prepareToc(c)
          })
          await page.evaluate(() => {
            c.closeToc()
            c.openSearch()
          })
          await search('있었다')
          await frames()
          await page.evaluate(() => {
            c.closeSearch()
            c.searchQuery = ''
            c.performSearch()
            c.setReaderTheme('sepia')
            c.setReaderTheme('night')
          })
        },
        600
      )
      if ([1, 5, 10, 15, 20].includes(i)) await gc('gc-' + i)
    }
    await wait(3000)
    await gc('gc-rest')
  }
  if (mode === 'network') {
    const move = () =>
      page.evaluate(() => {
        __book.rendition.manager.container.scrollBy({ top: 560, behavior: 'smooth' })
      })
    await step('baseline', () => wait(6100))
    await step('idle', () => wait(10500))
    delay = 650
    failRead = true
    await step('failed-save', move, 6500)
    failRead = false
    await step('retry', () => wait(6500))
    await step(
      'burst',
      async () => {
        for (let i = 0; i < 8; i++) {
          await move()
          await wait(480)
        }
      },
      6100
    )
    await step('settled', () => wait(10200))
  }
  if (mode === 'clicks') {
    await page.evaluate(() => {
      p.events = []
      document.addEventListener(
        'click',
        (e) => {
          if (e.isTrusted) p.click = performance.now()
        },
        true
      )
      if (window.PerformanceObserver?.supportedEntryTypes?.includes('event')) {
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) if (e.name === 'click') p.events.push([e.startTime, e.duration])
        }).observe({ type: 'event', durationThreshold: 16, buffered: true })
      }
    })
    const click = async (name, method) => {
      await page.evaluate(() => {
        p.click = 0
        p.events = []
      })
      await page.locator('button[x-on\\:click="' + method + '()"]:visible').click()
      if (method === 'performSearch') await page.waitForFunction(() => !c.searching)
      await frames()
      const ms = await page.evaluate(() => (p.click ? performance.now() - p.click : null))
      await wait(300)
      emit(name, {
        ms: ms === null ? null : round(ms),
        ...(await page.evaluate(() => ({
          event: p.events.at(-1)?.[1] ?? null,
          results: c.searchResults.length,
          open: c.searchOpen,
          controls: c.controlsVisible,
        }))),
      })
    }
    const scroll = async (name) => {
      await step(
        name,
        async () => {
          for (const top of [540, 540, -540, -540]) {
            await page.evaluate((top) => __book.rendition.manager.container.scrollBy({ top, behavior: 'smooth' }), top)
            await wait(620)
          }
        },
        300
      )
    }
    await scroll('scroll-before')
    await click('menu', 'toggleControls')
    await click('panel', 'openSearch')
    await page.locator('#reader-search-input').fill('그')
    await click('submit', 'performSearch')
    await click('close', 'closeSearch')
    await gc('gc-hidden')
    await scroll('scroll-hidden')
    await click('menu-again', 'toggleControls')
    await click('panel-again', 'openSearch')
    await page.locator('#reader-search-input').fill('')
    await click('clear', 'performSearch')
    await click('close-cleared', 'closeSearch')
    await gc('gc-empty')
    await scroll('scroll-empty')
  }
  if (['mse', 'file', 'mp3-file'].includes(mode)) {
    await page.evaluate(() => {
      p.audio = true
    })
    const playing = () =>
      page.waitForFunction(() => c.cloudAudioActive && !c.cloudAudioBusy && !player.paused && player.currentTime > 0)
    const play = async () => {
      await page.evaluate(() => c.startCloudAudio(true))
      await playing()
    }
    const stop = () => page.evaluate(() => c.stopReadAloud())
    const toggle = () => page.evaluate(() => c.toggleCloudAudio())
    await gc('gc-audio-before')
    await step('start', play, 900)
    await step('listen', () => wait(3300))
    failSave = true
    await step('pause-offline', toggle, 600)
    failSave = false
    await step(
      'resume',
      async () => {
        await toggle()
        await playing()
      },
      500
    )
    await step(
      'seek',
      async () => {
        await page.evaluate((s) => booklogAudio.seekTo(s), seconds + 2)
        await page.waitForFunction((s) => !c.cloudAudioBusy && c.cloudAudioPosition >= s && !player.paused, seconds)
      },
      700
    )
    await step('stop', stop, 600)
    await step('restart', play, 650)
    await step('stop-again', stop, 350)
    await gc('gc-audio-warm')
    delay = 180
    failChunk = true
    await step('retry-503', play, 1100)
    await step('stop-retry', stop, 500)
    delay = 450
    await step(
      'cancel',
      async () => {
        await page.evaluate(() => c.startCloudAudio(true))
        await wait(100)
        await stop()
      },
      1000
    )
    delay = 0
    for (let i = 1; i <= 8; i++)
      await step(
        'restart-' + i,
        async () => {
          await play()
          await wait(260)
          await stop()
        },
        250
      )
    await gc('gc-audio-end')
  }
  await page.close()
}
try {
  for (const raw of ids) {
    const id = Number(raw)
    if (!chapters[id] || !files[id]) throw Error('도서 번호 확인 필요')
    const book = fs.readFileSync(path.join(dir, files[id]))
    if (+(book.length / 1048576).toFixed(1) !== scan[id].MiB) throw Error('기존 도서 순번 확인 필요')
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      baseURL: base,
      serviceWorkers: 'block',
    })
    const variants =
      mode === 'startup'
        ? ['cold', 'warm', ...([42, 54, 31].includes(id) ? ['no-touch', 'no-touch'] : []), 'warm']
        : ['cold']
    try {
      for (const [i, v] of variants.entries()) await run(id, context, v, i, book)
    } finally {
      await context.close()
    }
  }
} finally {
  await browser.close()
  console.log(log)
}
