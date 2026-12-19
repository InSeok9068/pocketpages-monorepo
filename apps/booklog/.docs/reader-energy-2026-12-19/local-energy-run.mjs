/* global process, console, URL */
/* global window, document, localStorage, Alpine, __book, comp, inspectView, probe, timing, MutationObserver, PerformanceObserver, booklogAudio */
import { chromium } from '@playwright/test'
import { mockReader, waitUntilReady, wav } from './local-energy-fixture.mjs'
import { audioProgressPayload, audioChunkPayload } from '../../tests/fake-booklog-api.mjs'
import fs from 'node:fs'
import path from 'node:path'

const dir = process.env.BOOKLOG_REAL_EPUB_DIR
if (!dir) throw new Error('BOOKLOG_REAL_EPUB_DIR에 로컬 EPUB 폴더를 지정하세요.')
const files = fs
  .readdirSync(dir)
  .filter((n) => /\.epub$/i.test(n))
  .sort()
const [mode, ...ids] = process.argv.slice(2)
if (!['pilot', 'reading', 'paced', 'audio', 'integer', 'follow', 'auto', 'slow'].includes(mode) || !ids.length) {
  throw new Error('측정 모드와 scan.json의 도서 번호가 필요합니다. 예: pilot 1')
}
if (ids.some((id) => !/^\d+$/.test(id) || !files[Number(id)])) throw new Error('유효하지 않은 도서 번호입니다.')
const out = '.cache/booklog-energy-rerun/'
fs.mkdirSync(out, { recursive: true })
const assets = new URL('../../pb_hooks/pages/assets/', import.meta.url)
const source = fs.readFileSync(new URL('booklog-reader.js', assets), 'utf8')
const audioSrc = fs.readFileSync(new URL('booklog-audio.js', assets), 'utf8')
const injected = `
  function measureMethod(fn,key) {
    return function(){
      const start=performance.now();let value
      try {value=fn.apply(this,arguments);return value}
      finally { const s=window.probe; if(s){(s[key] ||= []).push(performance.now()-start); if(key==='find' && !value)s.misses++} }
    }
  }
  captureReadingAnchor=measureMethod(captureReadingAnchor,'anchor')
  getCurrentProgressPayload=measureMethod(getCurrentProgressPayload,'payload')
  findVisibleTopPosition=measureMethod(findVisibleTopPosition,'visible')
  findListeningNode=measureMethod(findListeningNode,'find')
  followListeningPosition=measureMethod(followListeningPosition,'follow')
  runAutoSave=measureMethod(runAutoSave,'save')
  window.inspectView=function(){
    const manager=renditionInstance.manager
    for(const view of manager.views.all()){
      const c=view.contents
      if(c && !c.measured){ c.measured=true; c.textHeight=measureMethod(c.textHeight,'height') }
    }
    return manager.container
  }
`
const reader = source
  .replace('  function init(component) {', injected + '  function init(component) {')
  .replace(
    '  function getReadableText(node) {',
    '  function getReadableText(node) { if(window.probe) window.probe.clones++;'
  )
// 리더의 함수 이름이나 조건이 바뀌면 비교가 적용되지 않은 결과를 내지 않는다.
if (
  !reader.includes('window.inspectView=function')
  || !reader.includes('window.probe.clones++')
  || !source.includes('&& Math.abs(view.contents.textHeight() - view.height())')
  || (mode === 'integer' && !audioSrc.includes('session.state.cloudAudioPosition = chapterPosition(session)'))
)
  throw new Error('측정 대상 코드가 바뀌었습니다. 계측 지점을 확인하세요.')

const browser = await chromium.launch({ channel: 'chrome', headless: true })
const round = (n) => Number(n.toFixed(2))
const emit = (data) => {
  fs.appendFileSync(out + mode + '.jsonl', JSON.stringify(data) + '\n')
  console.log(JSON.stringify(data))
}
async function run(id) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    baseURL: 'http://127.0.0.1:8090',
    serviceWorkers: 'block',
  })
  try {
    const page = await context.newPage()
    page.setDefaultTimeout(20000)
    const errors = []
    page.on('pageerror', (err) => errors.push(err.name))
    const state = await mockReader(page, fs.readFileSync(path.join(dir, files[id])))
    let narration = ''
    let posts = 0
    await page.route('**/*', (route) => {
      const u = new URL(route.request().url())
      if (!/^https?:$/.test(u.protocol)) return route.fallback()
      if (u.origin !== 'http://127.0.0.1:8090') return route.abort()
      if (u.pathname === '/assets/booklog-reader.js')
        return route.fulfill({
          contentType: 'application/javascript',
          body: reader.replace(
            '&& Math.abs(view.contents.textHeight() - view.height())',
            '&& !window.skipCheck && Math.abs(view.contents.textHeight() - view.height())'
          ),
        })
      if (u.pathname === '/assets/booklog-audio.js' && mode === 'integer')
        return route.fulfill({
          contentType: 'application/javascript',
          body: audioSrc.replace(
            'session.state.cloudAudioPosition = chapterPosition(session)',
            'session.state.cloudAudioPosition = Math.floor(chapterPosition(session))'
          ),
        })
      if (u.pathname === '/api/books/audio-progress') {
        if (route.request().method() === 'POST') {
          posts++
          return route.fulfill({ json: { ok: true } })
        }
        return route.fulfill({ json: audioProgressPayload(null, [30]) })
      }
      if (u.pathname === '/api/books/audio-chunk')
        return route.fulfill({
          json: audioChunkPayload({
            chunkId: 'chunk0000000000',
            chunkCount: 1,
            timeline: [30],
            parts: [{ text: narration, durationSeconds: 30 }],
          }),
        })
      if (u.pathname === '/xapi/books/audio-file') return route.fulfill({ body: wav, contentType: 'audio/wav' })
      return route.fallback()
    })
    await page.addInitScript(() => {
      localStorage.setItem('booklog:reader-settings:real-book-user', JSON.stringify({ theme: 'night' }))
    })
    const cdp = await context.newCDPSession(page)
    await cdp.send('Performance.enable')
    const metrics = async () =>
      Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]))
    await page.goto('/books/book/read')
    await waitUntilReady(page)
    await page.waitForFunction(
      () => {
        const c = Alpine.$data(document.querySelector('section[x-data]'))
        return c.progressLocationsStatus === 'ready' || !!c.errorMessage
      },
      null,
      { timeout: 90000 }
    )
    const chapter = await page.evaluate(async (byImage) => {
      const book = window.__book
      window.comp = Alpine.$data(document.querySelector('section[x-data]'))
      if (comp.errorMessage) throw Error('reader init failed')
      let best = { score: -1 }
      for (const section of book.spine.spineItems) {
        const doc = await section.load(book.load.bind(book))
        const body = doc.querySelector('body') || doc
        const score = byImage ? body.querySelectorAll('img,image').length : body.textContent.replace(/\s+/g, '').length
        section.unload()
        if (score > best.score) best = { score, index: section.index, href: section.href }
      }
      comp.goToTocItem({ href: best.href, label: 'probe' })
      return { index: best.index, score: best.score }
    }, id === 54)
    await page.waitForFunction(
      (index) =>
        __book.rendition.manager.views.all().some((v) => v.section.index === index && v.contents?.document?.body),
      chapter.index
    )
    await page.waitForTimeout(1800)
    const info = await page.evaluate((index) => {
      const v = __book.rendition.manager.views.all().find((v) => v.section.index === index)
      const body = v.contents.document.body
      const container = inspectView()
      const rect = v.iframe.getBoundingClientRect()
      container.scrollTop +=
        rect.top - container.getBoundingClientRect().top + Math.max(0, (rect.height - container.clientHeight) * 0.4)
      window.timing = new PerformanceObserver((list) => {
        if (window.probe) probe.long.push(...list.getEntries().map((e) => e.duration))
      })
      timing.observe({ type: 'longtask' })
      const player = document.querySelector('#reader-cloud-audio')
      player.addEventListener('timeupdate', () => {
        if (window.probe) probe.ticks++
      })
      const text = document.querySelector('span[x-text*="formatAudioTime(cloudAudioPosition)"]')
      new MutationObserver((records) => {
        if (window.probe) probe.mutations += records.length
      }).observe(text, { childList: true, characterData: true, subtree: true })
      container.addEventListener(
        'scroll',
        () => {
          if (window.probe) probe.scrolls++
        },
        { passive: true }
      )
      return {
        theme: comp.readerTheme,
        chapterHeight: Math.round(rect.height),
        paras: body.querySelectorAll('p,li,h1,h2,h3,h4,h5,h6,blockquote,pre').length,
        imgs: body.querySelectorAll('img,image').length,
      }
    }, chapter.index)
    await page.waitForTimeout(1600)
    await page.mouse.move(190, 440)
    emit({ id, mode, version: browser.version(), ...chapter, ...info, errors })
    async function sample(label, job) {
      const saves = state.saves,
        startPosts = posts
      await page.evaluate(() => {
        window.probe = {
          clones: 0,
          misses: 0,
          ticks: 0,
          mutations: 0,
          scrolls: 0,
          long: [],
          top: inspectView().scrollTop,
        }
      })
      const a = await metrics()
      await job()
      const b = await metrics()
      const stats = await page.evaluate(() => {
        const s = probe
        window.probe = null
        s.delta = Math.round(inspectView().scrollTop - s.top)
        delete s.top
        return s
      })
      const sec = b.Timestamp - a.Timestamp
      const ms = (k) => round((b[k] - a[k]) * 1000)
      const data = {
        id,
        label,
        sec: round(sec),
        taskMs: ms('TaskDuration'),
        threadMs: ms('ThreadTime'),
        scriptMs: ms('ScriptDuration'),
        layoutMs: ms('LayoutDuration'),
        layouts: b.LayoutCount - a.LayoutCount,
        styles: b.RecalcStyleCount - a.RecalcStyleCount,
        saves,
        savePosts: state.saves - saves,
        audioPosts: posts - startPosts,
        errors: errors.length,
      }
      for (const [key, x] of Object.entries(stats)) {
        if (!Array.isArray(x)) {
          data[key] = x
          continue
        }
        if (!x.length) continue
        x.sort((a, b) => a - b)
        data[key] = [
          x.length,
          round(x.reduce((a, b) => a + b, 0)),
          round(x[Math.floor(x.length * 0.95)]),
          round(x.at(-1)),
        ]
      }
      emit(data)
    }
    const wait = (ms) => page.waitForTimeout(ms)
    if (mode === 'paced') {
      await wait(5500)
      await sample('idle-long', () => wait(61000))
      await sample('paced', async () => {
        for (const d of [1, 1, 1, 1]) {
          await page.evaluate((d) => inspectView().scrollBy({ top: 540 * d, behavior: 'smooth' }), d)
          await wait(15000)
        }
      })
    } else if (['audio', 'integer', 'follow', 'auto'].includes(mode)) {
      await page.evaluate(
        (v) => {
          window.followProbe = v
        },
        mode === 'follow' || mode === 'auto'
      )
      const keys = await page.evaluate((index) => {
        const v = __book.rendition.manager.views.all().find((v) => v.section.index === index)
        const nodes = [...v.contents.document.body.querySelectorAll('p,li,h1,h2,h3,h4,h5,h6,blockquote,pre')]
        const visible = nodes.findIndex((n) => n.getBoundingClientRect().top + v.iframe.getBoundingClientRect().top > 0)
        if (window.followProbe) {
          let y = 0
          const keys = []
          for (const n of nodes.slice(visible)) {
            const t = n.textContent.replace(/\s/g, '')
            const top = n.getBoundingClientRect().top + v.iframe.getBoundingClientRect().top
            if (t.length >= 20 && top >= y) {
              keys.push(t.slice(0, 20))
              y = top + 210
              if (keys.length === 10) break
            }
          }
          return keys
        }
        return nodes
          .slice(visible)
          .map((n) => n.textContent.replace(/\s/g, ''))
          .filter((t) => t.length >= 20)
          .slice(0, 10)
          .map((t) => t.slice(0, 20))
      }, chapter.index)
      if (keys.length < 5) throw Error('not enough paragraphs')
      for (const fail of ['integer', 'auto'].includes(mode) ? [false] : [false, true]) {
        narration = fail ? 'ENERGYTESTMISSING123456789' : keys.join('\n')
        await page.evaluate((v) => {
          window.autoProbe = v
        }, mode === 'auto')
        await page.evaluate((index) => {
          if (window.autoProbe) window.booklogReaderLogic.startCloudAudio(comp, true)
          else window.booklogAudio.start(comp, index, true)
        }, chapter.index)
        await page.waitForFunction(() => document.querySelector('#reader-cloud-audio').currentTime > 0.3)
        await sample(fail ? 'miss' : 'match', () => wait(mode === 'auto' ? 28100 : fail ? 10100 : 17100))
        if (mode === 'follow') {
          await page.evaluate(() => booklogAudio.toggle())
          await page.waitForFunction(() => !comp.cloudAudioActive && comp.cloudAudioSession)
          await wait(500)
          await sample(fail ? 'paused-miss' : 'paused-match', () => wait(10100))
        }
        await page.evaluate(() => booklogAudio.stop())
        await wait(1300)
        if (mode === 'follow' && fail) await sample('stopped', () => wait(10100))
      }
    } else {
      await wait(5500)
      if (mode === 'slow') await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
      await sample('idle', () => wait(mode === 'pilot' || mode === 'slow' ? 6100 : 21100))
      await sample('read', async () => {
        for (const d of [1, 1, -1, -1]) {
          await page.mouse.wheel(0, d * 520)
          await wait(mode === 'pilot' ? 670 : 4000)
        }
      })
      const sweep = async () => {
        for (const d of [1, -1, 1, -1]) {
          await page.evaluate((d) => inspectView().scrollBy({ top: 540 * d, behavior: 'smooth' }), d)
          await wait(650)
        }
      }
      await sample('scroll', sweep)
      if (id === 31 || id === 1 || mode === 'slow') {
        for (const skip of [true, true, false]) {
          await page.evaluate((skip) => {
            window.skipCheck = skip
          }, skip)
          await wait(700)
          await sample(skip ? 'without-height-check' : 'repeat-scroll', sweep)
        }
      }
    }
  } finally {
    await context.close()
  }
}
try {
  for (const id of ids)
    try {
      await run(Number(id))
    } catch (err) {
      console.error('Failed', id, err.stack.slice(0, 540))
      process.exitCode = 1
    }
} finally {
  await browser.close()
}
