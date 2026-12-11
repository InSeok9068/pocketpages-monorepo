/* global window, document */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import {
  audioChunkPayload,
  audioPositionInputError,
  audioProgressInputError,
  audioProgressPayload,
  badRequest,
  fulfillReaderApiDefault,
  listBookmarksPayload,
  listHighlightsPayload,
  readForm,
} from './fake-booklog-api.mjs'

const require = createRequire(new URL('../package.json', import.meta.url))
const { render } = require('pocketbase-ejs')
const { zipSync, strToU8 } = require('fflate')
const pagesRoot = new URL('../pb_hooks/pages/', import.meta.url)

const epubFiles = {
  'mimetype': strToU8('application/epub+zip'),
  'META-INF/container.xml': strToU8(
    '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
  ),
  'book.opf': strToU8(
    '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">tts-test</dc:identifier><dc:title>낭독 테스트</dc:title><dc:language>ko</dc:language></metadata><manifest><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/></manifest><spine><itemref idref="chapter"/></spine></package>'
  ),
  'nav.xhtml': strToU8(
    '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="chapter.xhtml">첫 번째 챕터</a></li></ol></nav></body></html>'
  ),
  'chapter.xhtml': strToU8(
    '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>첫 번째 챕터</title></head><body><h1>첫 번째 챕터</h1><p>책을 듣는 시간을 함께합니다.</p></body></html>'
  ),
}
const epub = zipSync(epubFiles)

// 실제 오디오 디코딩과 네이티브 플레이어를 검증하기 위한 30초 무음 WAV입니다.
const wav = Buffer.alloc(44 + 24000 * 2 * 30)
wav.write('RIFF', 0)
wav.writeUInt32LE(wav.length - 8, 4)
wav.write('WAVEfmt ', 8)
wav.writeUInt32LE(16, 16)
wav.writeUInt16LE(1, 20)
wav.writeUInt16LE(1, 22)
wav.writeUInt32LE(24000, 24)
wav.writeUInt32LE(48000, 28)
wav.writeUInt16LE(2, 32)
wav.writeUInt16LE(16, 34)
wav.write('data', 36)
wav.writeUInt32LE(wav.length - 44, 40)

function renderReader(aiAudioAvailable) {
  const template = readFileSync(new URL('(reader)/books/[bookId]/read.ejs', pagesRoot), 'utf8').replace(
    /<script server>[\s\S]*?<\/script>/,
    ''
  )
  return render(template, {
    asset: (path) => path,
    env: () => '',
    bookId: 'book',
    bookFileId: 'file',
    userId: 'test-user',
    bookFileHash: 'test-hash',
    epubReaderUrl: '/test.epub',
    initialShelfStatus: 'reading',
    aiAudioAvailable,
    bookTitle: '낭독 <테스트>',
    showAudioDetail: true,
  })
}

function readerHtml(body) {
  return (
    '<!doctype html><html><head><meta charset="utf-8"><style>[x-cloak]{display:none!important}</style><link rel="stylesheet" href="/assets/uno.min.css"><script defer src="/assets/vendor/alpine-3.17.4-cdn.min.js"></script></head><body>'
    + body
    + '</body></html>'
  )
}

async function openReadAloudPanel(page) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const root = document.querySelector('section[x-data]')
        return window.Alpine && !window.Alpine.$data(root).loading
      })
    )
    .toBeTruthy()
  await page.evaluate(() => window.Alpine.$data(document.querySelector('section[x-data]')).openReadAloud())
}

test('Reader without generated AI audio offers only the local audiobook', () => {
  const body = renderReader(false)
  expect(body).toContain("readAloudEngine: 'local'")
  expect(body).toContain('AI 음성 · 생성된 음성 없음')
  expect(body).not.toContain('reader-cloud-audio')
  expect(body).not.toContain('AI 오디오북 생성')
  const available = renderReader(true)
  expect(available).toContain("readAloudEngine: 'ai'")
  expect(available).toContain('reader-cloud-audio')
})

test('Reader plays generated AI audio and reuses it after stopping', async ({ page, browserName }) => {
  test.skip(
    browserName === 'webkit' && process.platform === 'win32',
    'Windows Playwright WebKit rejects standalone PCM WAV playback; verify Safari on an Apple device.'
  )
  const lookups = []
  const anchors = []
  let downloads = 0
  let savedProgress = null
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.addInitScript(() => {
    window.wakeLockLog = []
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: {
        request(type) {
          const sentinel = new EventTarget()
          sentinel.released = false
          sentinel.release = () => {
            if (!sentinel.released) {
              sentinel.released = true
              window.wakeLockLog.push('release')
              sentinel.dispatchEvent(new Event('release'))
            }
            return Promise.resolve()
          }
          window.wakeLockLog.push('request:' + type)
          return Promise.resolve(sentinel)
        },
      },
    })
  })
  const lastWakeLock = () => page.evaluate(() => window.wakeLockLog.at(-1) || '')
  const body = renderReader(true)
  await page.route(
    (url) => url.protocol === 'http:' || url.protocol === 'https:',
    async (route) => {
      const url = new URL(route.request().url())
      if (url.pathname.startsWith('/assets/')) {
        return route.fulfill({ path: fileURLToPath(new URL(url.pathname.slice(1), pagesRoot)) })
      }
      if (url.pathname === '/test.epub')
        return route.fulfill({ body: Buffer.from(epub), contentType: 'application/epub+zip' })
      if (url.pathname === '/api/books/audio-position') {
        const inputError = audioPositionInputError(url)
        if (inputError) return badRequest(route, inputError)
        anchors.push(url.searchParams.get('sectionIndex') + ':' + url.searchParams.get('anchor'))
        return route.fulfill({ json: { ok: true, chunkIndex: 0, seconds: 0 } })
      }
      if (url.pathname === '/api/books/audio-chunk') {
        lookups.push(
          route.request().method()
            + ':'
            + url.searchParams.get('sectionIndex')
            + ':'
            + url.searchParams.get('chunkIndex')
        )
        return route.fulfill({
          json: audioChunkPayload({
            chunkId: 'chunk0000000000',
            chunkCount: 1,
            timeline: [10],
            parts: [{ text: '첫 번째 챕터\n\n책을 듣는 시간을 함께합니다.', durationSeconds: 10 }],
          }),
        })
      }
      if (url.pathname === '/xapi/books/audio-file') {
        downloads += 1
        return route.fulfill({ body: wav, contentType: 'audio/wav' })
      }
      if (url.pathname === '/api/books/audio-progress') {
        if (route.request().method() === 'POST') {
          const form = await readForm(route)
          const inputError = audioProgressInputError(form)
          if (inputError) return badRequest(route, inputError)
          savedProgress = {
            sectionIndex: 0,
            chunkIndex: 0,
            seconds: Math.min(Number(form.get('seconds')), 10),
            isCompleted: form.get('isCompleted') === 'true',
          }
          return route.fulfill({ json: { ok: true } })
        }
        return route.fulfill({ json: audioProgressPayload(savedProgress, [10]) })
      }
      if (url.pathname === '/api/books/list-bookmarks') return route.fulfill({ json: listBookmarksPayload([]) })
      if (url.pathname === '/api/books/list-highlights') {
        return route.fulfill({ json: listHighlightsPayload([], await readForm(route)) })
      }
      if (url.pathname.startsWith('/api/')) return fulfillReaderApiDefault(route)
      return route.fulfill({ contentType: 'text/html', body: readerHtml(body) })
    }
  )
  await page.goto('/books/book/read')
  await openReadAloudPanel(page)
  const start = page.getByRole('button', { name: '이어 듣기', exact: true })
  await start.click()
  const player = page.locator('#reader-cloud-audio')
  await expect.poll(() => player.evaluate((audio) => audio.readyState)).toBeGreaterThan(0)
  await expect(page.getByText('1 / 1 구간')).toBeVisible()
  await expect(page.getByRole('slider', { name: '챕터 재생 위치' })).toBeVisible()
  await expect(page.getByRole('button', { name: '일시 정지', exact: true })).toBeVisible()
  const media = await page.evaluate(() => ({
    artist: navigator.mediaSession.metadata && navigator.mediaSession.metadata.artist,
    state: navigator.mediaSession.playbackState,
  }))
  expect(media).toEqual({ artist: '낭독 <테스트>', state: 'playing' })
  await expect.poll(lastWakeLock, 'listening keeps the screen awake').toBe('request:screen')
  const sleep = page.getByRole('button', { name: /^잠자기 타이머/ })
  await expect(sleep).toHaveText('타이머')
  await sleep.click()
  await expect(sleep).toHaveText('15분')
  await player.evaluate((audio) => {
    audio.currentTime = 5
  })
  await page.getByRole('button', { name: '정지', exact: true }).click()
  await expect(start).toContainText('부터')
  await expect.poll(lastWakeLock, 'stopping lets the screen sleep').toBe('release')
  await start.click()
  await expect.poll(() => player.evaluate((audio) => audio.currentTime), { timeout: 3_000 }).toBeGreaterThanOrEqual(4.9)
  expect(lookups.every((lookup) => lookup === 'GET:0:0')).toBe(true)
  expect(downloads).toBe(1)
  await page.getByRole('button', { name: '정지', exact: true }).click()
  await page.evaluate(async () => {
    await window.caches.delete('booklog-audio-v3')
    window.localStorage.clear()
  })
  await page.reload()
  await openReadAloudPanel(page)
  await page.getByRole('button', { name: '이어 듣기', exact: true }).click()
  await expect.poll(() => player.evaluate((audio) => audio.currentTime), { timeout: 3_000 }).toBeGreaterThanOrEqual(4.9)
  expect(downloads).toBe(2)
  expect(lookups.every((lookup) => lookup === 'GET:0:0')).toBe(true)
  // 정지하면 이어 들을 위치를 서버에서 다시 받아 표시하므로, 그 값이 반영된 뒤에 긴 챕터명을 넣어야 덮이지 않습니다.
  const resumePreview = page.waitForResponse(
    (response) => response.url().includes('/api/books/audio-progress') && response.request().method() === 'GET'
  )
  await page.getByRole('button', { name: '정지', exact: true }).click()
  const { progress } = await (await resumePreview).json()
  const previewLabel = await page.evaluate(
    (seconds) => window.booklogAudio.formatTime(seconds) + '부터',
    progress.chapterSeconds || 0
  )
  await expect
    .poll(() =>
      page.evaluate(() => window.Alpine.$data(document.querySelector('section[x-data]')).cloudAudioResumeLabel)
    )
    .toBe(previewLabel)
  await expect(page.getByRole('button', { name: '현재 챕터 처음부터' })).toBeHidden()
  const viewport = page.viewportSize()
  await page.setViewportSize({ width: 400, height: 700 })
  const resumeTime = page.getByRole('button', { name: '이어 듣기', exact: true }).getByText('0:57부터')
  await page.evaluate(() => {
    const data = window.Alpine.$data(document.querySelector('section[x-data]'))
    data.cloudAudioResumeChapter = '내게 친절하지 않은 사람에게 친절하지 않을 것'
    data.cloudAudioResumeLabel = '0:57부터'
  })
  await expect(resumeTime).toBeVisible()
  expect(await resumeTime.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await page.setViewportSize(viewport)
  await page.getByRole('button', { name: '지금 보는 곳부터 듣기' }).click()
  await expect.poll(() => anchors.length).toBe(1)
  expect(anchors[0]).toMatch(/^0:.*책을 듣는 시간을 함께합니다/)
  await expect.poll(() => player.evaluate((audio) => !audio.paused)).toBe(true)
  await expect(page.getByText('1 / 1 구간')).toBeVisible()
  await page.getByRole('button', { name: '듣는 곳으로 이동' }).click()
  await expect(page.getByRole('heading', { name: '책 듣기' })).toBeHidden()
  await expect(
    page.getByRole('button', { name: '듣는 곳으로 이동' }),
    'the mini player offers the same move'
  ).toBeEnabled()
  await expect.poll(() => player.evaluate((audio) => !audio.paused)).toBe(true)
  const miniPause = page.getByRole('button', { name: 'AI 음성 일시 정지' })
  await expect(miniPause).toBeVisible()
  await expect(page.getByRole('button', { name: 'AI 음성 조작 열기' })).toContainText('첫 번째 챕터')
  await expect.poll(lastWakeLock).toBe('request:screen')
  const passage = page
    .frameLocator('#epub-reader iframe')
    .first()
    .getByText('책을 듣는 시간을 함께합니다.', { exact: true })
  await passage.click()
  await page.keyboard.down('Space')
  await expect.poll(() => player.evaluate((audio) => audio.paused)).toBe(true)
  await page.keyboard.down('Space')
  expect(await player.evaluate((audio) => audio.paused), 'holding Space does not toggle again').toBe(true)
  await page.keyboard.up('Space')
  await page.keyboard.press('Space')
  await expect.poll(() => player.evaluate((audio) => audio.paused)).toBe(false)

  await page.getByRole('button', { name: '메뉴 열기', exact: true }).click()
  await page.getByRole('button', { name: '검색', exact: true }).click()
  const search = page.locator('#reader-search-input')
  await search.fill('오디오')
  await search.press('End')
  await search.press('Space')
  await expect(search).toHaveValue('오디오 ')
  expect(await player.evaluate((audio) => audio.paused)).toBe(false)
  await page.getByRole('button', { name: '검색 닫기' }).click()
  await miniPause.focus()
  await page.keyboard.press('Space')
  await expect.poll(() => player.evaluate((audio) => audio.paused)).toBe(true)
  await expect.poll(lastWakeLock, 'pausing lets the screen sleep').toBe('release')
  await expect(page.getByRole('button', { name: 'AI 음성 재생' })).toBeVisible()
  await page.getByRole('button', { name: 'AI 음성 조작 열기' }).click()
  await expect(page.getByRole('button', { name: '듣는 곳으로 이동' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'AI 음성 재생' })).toBeHidden()
  expect(errors).toEqual([])
})

test('Seeking while paused keeps the audiobook paused, and device voice resumes from the paused sentence', async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName === 'webkit' && process.platform === 'win32',
    'Windows Playwright WebKit rejects standalone PCM WAV playback; verify Safari on an Apple device.'
  )
  const errors = []
  const saves = []
  page.on('pageerror', (error) => errors.push(error.message))
  // 기기 음성은 브라우저마다 소리가 달라, 읽으려고 넘긴 문장과 멈춤·재개 호출만 기록하는 대역으로 바꿉니다.
  await page.addInitScript(() => {
    const record = { spoken: [], pauses: 0, resumes: 0 }
    window.__speech = record
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: {
        speaking: false,
        paused: false,
        pending: false,
        getVoices: () => [],
        speak: (utterance) => record.spoken.push(utterance.text),
        cancel: () => {},
        pause: () => {
          record.pauses += 1
        },
        resume: () => {
          record.resumes += 1
        },
        addEventListener: () => {},
        removeEventListener: () => {},
      },
    })
    window.SpeechSynthesisUtterance = function (text) {
      this.text = text
    }
  })
  const chunks = [
    {
      chunkId: 'chunk0000000000',
      parts: [
        { text: '첫 조각', durationSeconds: 10 },
        { text: '첫 문장입니다.\n둘째 문장입니다.', durationSeconds: 10, ready: false },
      ],
    },
    { chunkId: 'chunk0000000001', parts: [{ text: '둘째 구간', durationSeconds: 10 }] },
  ]
  const body = renderReader(true)
  await page.route(
    (url) => url.protocol === 'http:' || url.protocol === 'https:',
    async (route) => {
      const url = new URL(route.request().url())
      if (url.pathname.startsWith('/assets/')) {
        return route.fulfill({ path: fileURLToPath(new URL(url.pathname.slice(1), pagesRoot)) })
      }
      if (url.pathname === '/test.epub')
        return route.fulfill({ body: Buffer.from(epub), contentType: 'application/epub+zip' })
      if (url.pathname === '/api/books/audio-chunk') {
        const chunk = chunks[Number(url.searchParams.get('chunkIndex'))]
        return route.fulfill({ json: audioChunkPayload({ ...chunk, chunkCount: 2, timeline: [20, 10] }) })
      }
      if (url.pathname === '/xapi/books/audio-file') return route.fulfill({ body: wav, contentType: 'audio/wav' })
      if (url.pathname === '/api/books/audio-progress') {
        if (route.request().method() === 'POST') {
          const form = await readForm(route)
          const inputError = audioProgressInputError(form)
          if (inputError) return badRequest(route, inputError)
          saves.push({ chunkId: form.get('chunkId'), seconds: Number(form.get('seconds')) })
          return route.fulfill({ json: { ok: true } })
        }
        return route.fulfill({ json: audioProgressPayload(null, [20, 10]) })
      }
      if (url.pathname === '/api/books/list-bookmarks') return route.fulfill({ json: listBookmarksPayload([]) })
      if (url.pathname === '/api/books/list-highlights') {
        return route.fulfill({ json: listHighlightsPayload([], await readForm(route)) })
      }
      if (url.pathname.startsWith('/api/')) return fulfillReaderApiDefault(route)
      return route.fulfill({ contentType: 'text/html', body: readerHtml(body) })
    }
  )
  const state = () =>
    page.evaluate(() => {
      const data = window.Alpine.$data(document.querySelector('section[x-data]'))
      return {
        active: data.cloudAudioActive,
        busy: data.cloudAudioBusy,
        deviceVoice: data.cloudAudioDeviceVoice,
        position: data.cloudAudioPosition,
        spoken: window.__speech.spoken.slice(),
      }
    })
  const player = page.locator('#reader-cloud-audio')
  const toggle = page.getByRole('button', { name: /^(재생|일시 정지)$/ })

  await page.goto('/books/book/read')
  await openReadAloudPanel(page)
  await page.getByRole('button', { name: '이어 듣기', exact: true }).click()
  await expect.poll(() => player.evaluate((audio) => !audio.paused)).toBe(true)
  await page.getByRole('button', { name: '일시 정지', exact: true }).click()
  await expect.poll(() => player.evaluate((audio) => audio.paused)).toBe(true)
  await expect(toggle).toHaveAccessibleName('재생')

  await page.evaluate(() => window.booklogAudio.seekTo(15))
  await expect.poll(async () => (await state()).deviceVoice).toBe(true)
  let current = await state()
  expect(current.active, 'moving onto a device-voice part while paused does not start speaking').toBe(false)
  expect(current.spoken).toEqual([])
  expect(current.position, 'the position lands on the sentence that covers 15s').toBeGreaterThan(14)
  expect(current.position).toBeLessThan(15)
  await expect(toggle).toHaveAccessibleName('재생')
  await expect.poll(() => saves.length, 'the moved position is saved even without playing').toBeGreaterThan(0)

  await page.evaluate(() => window.booklogAudio.seekTo(3))
  await expect.poll(async () => (await state()).deviceVoice).toBe(false)
  await expect.poll(() => player.evaluate((audio) => audio.currentTime)).toBeGreaterThanOrEqual(2.9)
  expect(await player.evaluate((audio) => audio.paused), 'moving back onto AI audio stays paused').toBe(true)
  expect((await state()).active).toBe(false)

  await page.evaluate(() => window.booklogAudio.seekTo(25))
  await expect.poll(async () => (await state()).busy).toBe(false)
  await expect.poll(() => player.evaluate((audio) => audio.currentTime)).toBeGreaterThanOrEqual(4.9)
  expect(await player.evaluate((audio) => audio.paused), 'moving to another chunk stays paused').toBe(true)
  expect(saves.at(-1).chunkId).toBe('chunk0000000001')

  await toggle.click()
  await expect.poll(() => player.evaluate((audio) => !audio.paused)).toBe(true)
  await expect(toggle).toHaveAccessibleName('일시 정지')
  await page.evaluate(() => window.booklogAudio.seekTo(15))
  await expect
    .poll(async () => (await state()).spoken, 'seeking while playing keeps playing')
    .toEqual(['둘째 문장입니다.'])
  expect((await state()).active).toBe(true)

  await toggle.click()
  current = await state()
  expect(current.active).toBe(false)
  expect(await page.evaluate(() => window.__speech.pauses)).toBe(1)
  await toggle.click()
  current = await state()
  expect(current.active).toBe(true)
  expect(current.spoken, 'resuming re-speaks the paused sentence instead of relying on resume()').toEqual([
    '둘째 문장입니다.',
    '둘째 문장입니다.',
  ])
  expect(errors).toEqual([])
})

test('A playback speed change applies to the voice playing now and stays for the next part', async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName === 'webkit' && process.platform === 'win32',
    'Windows Playwright WebKit rejects standalone PCM WAV playback; verify Safari on an Apple device.'
  )
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const chunk = {
    chunkId: 'chunk0000000000',
    chunkCount: 1,
    timeline: [20],
    parts: [
      { text: '첫 조각', durationSeconds: 10 },
      { text: '둘째 조각', durationSeconds: 10 },
    ],
  }
  const body = renderReader(true)
  await page.route(
    (url) => url.protocol === 'http:' || url.protocol === 'https:',
    async (route) => {
      const url = new URL(route.request().url())
      if (url.pathname.startsWith('/assets/')) {
        return route.fulfill({ path: fileURLToPath(new URL(url.pathname.slice(1), pagesRoot)) })
      }
      if (url.pathname === '/test.epub')
        return route.fulfill({ body: Buffer.from(epub), contentType: 'application/epub+zip' })
      if (url.pathname === '/api/books/audio-chunk') return route.fulfill({ json: audioChunkPayload(chunk) })
      if (url.pathname === '/xapi/books/audio-file') return route.fulfill({ body: wav, contentType: 'audio/wav' })
      if (url.pathname === '/api/books/audio-progress') {
        if (route.request().method() === 'POST') {
          const inputError = audioProgressInputError(await readForm(route))
          return inputError ? badRequest(route, inputError) : route.fulfill({ json: { ok: true } })
        }
        return route.fulfill({ json: audioProgressPayload(null, chunk.timeline) })
      }
      if (url.pathname === '/api/books/list-bookmarks') return route.fulfill({ json: listBookmarksPayload([]) })
      if (url.pathname === '/api/books/list-highlights') {
        return route.fulfill({ json: listHighlightsPayload([], await readForm(route)) })
      }
      if (url.pathname.startsWith('/api/')) return fulfillReaderApiDefault(route)
      return route.fulfill({ contentType: 'text/html', body: readerHtml(body) })
    }
  )
  const player = page.locator('#reader-cloud-audio')
  const rate = () => player.evaluate((audio) => audio.playbackRate)
  const speed = page.getByRole('button', { name: '재생 속도' })

  await page.goto('/books/book/read')
  await openReadAloudPanel(page)
  await page.getByRole('button', { name: '이어 듣기', exact: true }).click()
  await expect.poll(() => player.evaluate((audio) => !audio.paused)).toBe(true)
  await expect(page.getByRole('button', { name: '일시 정지', exact: true })).toBeVisible()
  expect(await rate()).toBe(1)

  await speed.click()
  await expect(speed).toHaveText('1.2x')
  await expect.poll(rate, 'the voice playing now speeds up at once').toBe(1.2)
  const firstSource = await player.evaluate((audio) => audio.src)

  await page.evaluate(() => window.booklogAudio.seekTo(15))
  await expect.poll(() => player.evaluate((audio) => audio.src)).not.toBe(firstSource)
  await expect.poll(() => player.evaluate((audio) => !audio.paused)).toBe(true)
  expect(await rate(), 'the next part keeps the chosen speed').toBe(1.2)
  expect(errors).toEqual([])
})

test('Moving to another chapter keeps a paused audiobook paused and a playing one playing', async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName === 'webkit' && process.platform === 'win32',
    'Windows Playwright WebKit rejects standalone PCM WAV playback; verify Safari on an Apple device.'
  )
  const errors = []
  const saves = []
  page.on('pageerror', (error) => errors.push(error.message))
  const chapter = (sectionIndex) => ({
    chunkId: 'chapter' + sectionIndex + '0000000',
    chunkCount: 1,
    timeline: [10],
    sectionOrder: [0, 1],
    sectionIndex,
    parts: [{ text: sectionIndex + 1 + '장 낭독', durationSeconds: 10 }],
  })
  const body = renderReader(true)
  await page.route(
    (url) => url.protocol === 'http:' || url.protocol === 'https:',
    async (route) => {
      const url = new URL(route.request().url())
      if (url.pathname.startsWith('/assets/')) {
        return route.fulfill({ path: fileURLToPath(new URL(url.pathname.slice(1), pagesRoot)) })
      }
      if (url.pathname === '/test.epub')
        return route.fulfill({ body: Buffer.from(epub), contentType: 'application/epub+zip' })
      if (url.pathname === '/api/books/audio-chunk') {
        return route.fulfill({ json: audioChunkPayload(chapter(Number(url.searchParams.get('sectionIndex')))) })
      }
      if (url.pathname === '/xapi/books/audio-file') return route.fulfill({ body: wav, contentType: 'audio/wav' })
      if (url.pathname === '/api/books/audio-progress') {
        if (route.request().method() === 'POST') {
          const form = await readForm(route)
          const inputError = audioProgressInputError(form)
          if (inputError) return badRequest(route, inputError)
          saves.push({ chunkId: form.get('chunkId'), seconds: Number(form.get('seconds')) })
          return route.fulfill({ json: { ok: true } })
        }
        return route.fulfill({ json: audioProgressPayload(null, [10]) })
      }
      if (url.pathname === '/api/books/list-bookmarks') return route.fulfill({ json: listBookmarksPayload([]) })
      if (url.pathname === '/api/books/list-highlights') {
        return route.fulfill({ json: listHighlightsPayload([], await readForm(route)) })
      }
      if (url.pathname.startsWith('/api/')) return fulfillReaderApiDefault(route)
      return route.fulfill({ contentType: 'text/html', body: readerHtml(body) })
    }
  )
  const player = page.locator('#reader-cloud-audio')
  const chapterOrder = () =>
    page.evaluate(() => window.Alpine.$data(document.querySelector('section[x-data]')).cloudAudioChapterOrder)
  const pause = page.getByRole('button', { name: '일시 정지', exact: true })
  const play = page.getByRole('button', { name: '재생', exact: true })

  await page.goto('/books/book/read')
  await openReadAloudPanel(page)
  await page.getByRole('button', { name: '이어 듣기', exact: true }).click()
  await expect.poll(() => player.evaluate((audio) => !audio.paused)).toBe(true)
  await expect(pause).toBeVisible()
  await pause.click()
  await expect(play).toBeVisible()

  await page.getByRole('button', { name: '다음 챕터' }).click()
  await expect.poll(chapterOrder).toBe('2 / 2')
  await expect.poll(() => saves.some((save) => save.chunkId === 'chapter10000000' && save.seconds === 0)).toBe(true)
  expect(await player.evaluate((audio) => audio.paused), 'a paused audiobook stays paused in the new chapter').toBe(
    true
  )
  await expect(play).toBeVisible()

  await play.click()
  await expect.poll(() => player.evaluate((audio) => !audio.paused)).toBe(true)
  await expect(pause).toBeVisible()
  await page.getByRole('button', { name: '이전 챕터' }).click()
  await expect.poll(chapterOrder).toBe('1 / 2')
  await expect
    .poll(() => player.evaluate((audio) => !audio.paused), 'a playing audiobook keeps playing in the new chapter')
    .toBe(true)
  expect(errors).toEqual([])
})

// MediaSource가 없는 iPhone은 조각마다 파일을 바꿔 재생해, 조각이 끝날 때 오는 pause가 재생 중 표시와 화면 꺼짐 방지를 풀었습니다.
test('Playback stays shown as playing across part and chunk boundaries, and a pause while loading is kept', async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName === 'webkit' && process.platform === 'win32',
    'Windows Playwright WebKit rejects standalone PCM WAV playback; verify Safari on an Apple device.'
  )
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  // 잠금화면 조작을 흉내 내려고, 등록된 재생·일시 정지 처리기와 알린 재생 상태를 기록합니다.
  await page.addInitScript(() => {
    window.wakeLockLog = []
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: {
        request(type) {
          const sentinel = new EventTarget()
          sentinel.release = () => {
            window.wakeLockLog.push('release')
            return Promise.resolve()
          }
          window.wakeLockLog.push('request:' + type)
          return Promise.resolve(sentinel)
        },
      },
    })
    const media = { handlers: {}, states: [] }
    window.__media = media
    Object.defineProperty(navigator, 'mediaSession', {
      configurable: true,
      value: {
        metadata: null,
        setActionHandler: (action, handler) => {
          media.handlers[action] = handler
        },
        setPositionState: () => {},
        set playbackState(value) {
          media.states.push(value)
        },
      },
    })
  })
  const chunks = [
    {
      chunkId: 'chunk0000000000',
      parts: [
        { text: '첫 조각', durationSeconds: 10 },
        { text: '둘째 조각', durationSeconds: 10 },
      ],
    },
    { chunkId: 'chunk0000000001', parts: [{ text: '다음 구간', durationSeconds: 10 }] },
  ]
  let releaseNextChunk = () => {}
  const nextChunkGate = new Promise((resolve) => {
    releaseNextChunk = resolve
  })
  const body = renderReader(true)
  await page.route(
    (url) => url.protocol === 'http:' || url.protocol === 'https:',
    async (route) => {
      const url = new URL(route.request().url())
      if (url.pathname.startsWith('/assets/')) {
        return route.fulfill({ path: fileURLToPath(new URL(url.pathname.slice(1), pagesRoot)) })
      }
      if (url.pathname === '/test.epub')
        return route.fulfill({ body: Buffer.from(epub), contentType: 'application/epub+zip' })
      if (url.pathname === '/api/books/audio-chunk') {
        const chunkIndex = Number(url.searchParams.get('chunkIndex'))
        if (chunkIndex === 1) await nextChunkGate
        return route.fulfill({ json: audioChunkPayload({ ...chunks[chunkIndex], chunkCount: 2, timeline: [20, 10] }) })
      }
      if (url.pathname === '/xapi/books/audio-file') return route.fulfill({ body: wav, contentType: 'audio/wav' })
      if (url.pathname === '/api/books/audio-progress') {
        if (route.request().method() === 'POST') {
          const inputError = audioProgressInputError(await readForm(route))
          return inputError ? badRequest(route, inputError) : route.fulfill({ json: { ok: true } })
        }
        return route.fulfill({ json: audioProgressPayload(null, [20, 10]) })
      }
      if (url.pathname === '/api/books/list-bookmarks') return route.fulfill({ json: listBookmarksPayload([]) })
      if (url.pathname === '/api/books/list-highlights') {
        return route.fulfill({ json: listHighlightsPayload([], await readForm(route)) })
      }
      if (url.pathname.startsWith('/api/')) return fulfillReaderApiDefault(route)
      return route.fulfill({ contentType: 'text/html', body: readerHtml(body) })
    }
  )
  const player = page.locator('#reader-cloud-audio')
  const state = () =>
    page.evaluate(() => {
      const data = window.Alpine.$data(document.querySelector('section[x-data]'))
      return { active: data.cloudAudioActive, busy: data.cloudAudioBusy, detail: data.cloudAudioDetail }
    })
  const finishPart = () =>
    player.evaluate((audio) => {
      audio.currentTime = Math.max(0, audio.duration - 0.2)
    })
  const pause = page.getByRole('button', { name: '일시 정지', exact: true })
  const play = page.getByRole('button', { name: '재생', exact: true })

  await page.goto('/books/book/read')
  await openReadAloudPanel(page)
  await page.getByRole('button', { name: '이어 듣기', exact: true }).click()
  await expect.poll(() => player.evaluate((audio) => !audio.paused)).toBe(true)
  // play 이벤트는 paused가 바뀐 뒤에 따로 오므로, 재생 중 표시가 반영된 다음부터 바뀜을 기록합니다.
  await expect.poll(async () => (await state()).active).toBe(true)
  await expect.poll(() => page.evaluate(() => window.wakeLockLog)).toEqual(['request:screen'])
  await page.evaluate(() => {
    window.__activeChanges = []
    window.__media.states = []
    window.Alpine.$data(document.querySelector('section[x-data]')).$watch('cloudAudioActive', (value) => {
      window.__activeChanges.push(value)
    })
  })

  const firstSource = await player.evaluate((audio) => audio.src)
  await finishPart()
  await expect.poll(() => player.evaluate((audio) => audio.src)).not.toBe(firstSource)
  await expect.poll(() => player.evaluate((audio) => !audio.paused)).toBe(true)
  expect(await page.evaluate(() => window.__activeChanges), 'the part boundary never shows a pause').toEqual([])
  expect(await page.evaluate(() => window.__media.states)).not.toContain('paused')

  await finishPart()
  await expect.poll(async () => (await state()).busy, 'the next chunk is still loading').toBe(true)
  expect((await state()).active, 'loading the next chunk still shows playing').toBe(true)
  await expect(pause, 'pause can be pressed while the next chunk loads').toBeEnabled()

  expect(
    await page.evaluate(() => window.wakeLockLog),
    'the screen stays awake across part and chunk boundaries'
  ).toEqual(['request:screen'])

  await page.evaluate(() => window.__media.handlers.pause())
  expect((await state()).active, 'a lock-screen pause while loading is shown at once').toBe(false)
  await expect
    .poll(() => page.evaluate(() => window.wakeLockLog.at(-1)), 'pausing lets the screen sleep')
    .toBe('release')
  await expect(play).toBeEnabled()

  releaseNextChunk()
  await expect.poll(async () => (await state()).detail).toContain('2 / 2 구간')
  await expect.poll(async () => (await state()).busy).toBe(false)
  await page.waitForTimeout(500)
  expect(await player.evaluate((audio) => audio.paused), 'the pause pressed while loading is kept').toBe(true)
  expect((await state()).active).toBe(false)

  await page.evaluate(() => window.__media.handlers.play())
  await expect.poll(() => player.evaluate((audio) => !audio.paused)).toBe(true)
  expect((await state()).active).toBe(true)

  await pause.click()
  await expect.poll(() => player.evaluate((audio) => audio.paused), 'a real pause still pauses').toBe(true)
  await expect.poll(async () => (await state()).active).toBe(false)
  await expect(play).toBeVisible()
  expect(errors).toEqual([])
})

// 417바이트 무음 MP3 프레임(MPEG-1 Layer III, 128kbps, 44.1kHz)을 이어 붙여, Android처럼 MediaSource로 이어 재생하는 경로를 탑니다.
const silentMp3Frame = Buffer.alloc(417)
silentMp3Frame.set([0xff, 0xfb, 0x90, 0x64])
const silentMp3 = (seconds) =>
  Buffer.concat(Array.from({ length: Math.ceil((seconds * 44100) / 1152) }, () => silentMp3Frame))

// 스트림이 첫 음성을 붙이기 전에 누른 일시 정지가 holdPaused에 남아, 한참 뒤 기기 음성 조각에서 혼자 멈췄습니다.
test('Streamed audio keeps a pause pressed before the first sound, then plays on across chunks and into a device-voice part', async ({
  page,
}) => {
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.addInitScript(() => {
    const record = { spoken: [] }
    window.__speech = record
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: {
        speaking: false,
        paused: false,
        pending: false,
        getVoices: () => [],
        speak: (utterance) => record.spoken.push(utterance.text),
        cancel: () => {},
        pause: () => {},
        resume: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
      },
    })
    window.SpeechSynthesisUtterance = function (text) {
      this.text = text
    }
    // 첫 음성을 스트림에 붙이는 순간을 붙잡아, 그 사이에 누른 조작을 확인합니다.
    const append = window.SourceBuffer.prototype.appendBuffer
    window.__appends = { count: 0, held: [], hold: false }
    window.SourceBuffer.prototype.appendBuffer = function (data) {
      window.__appends.count += 1
      if (window.__appends.hold) {
        window.__appends.held.push(() => append.call(this, data))
        return
      }
      return append.call(this, data)
    }
    window.__releaseAppends = () => {
      window.__appends.hold = false
      window.__appends.held.splice(0).forEach((run) => run())
    }
  })
  const chunks = [
    { chunkId: 'chunk0000000000', parts: [{ text: '첫 구간', durationSeconds: 2 }] },
    {
      chunkId: 'chunk0000000001',
      parts: [
        { text: '둘째 구간', durationSeconds: 2 },
        { text: '아직 만들지 못한 문장입니다.', durationSeconds: 2, ready: false },
      ],
    },
  ]
  const mp3 = silentMp3(2)
  const body = renderReader(true)
  await page.route(
    (url) => url.protocol === 'http:' || url.protocol === 'https:',
    async (route) => {
      const url = new URL(route.request().url())
      if (url.pathname.startsWith('/assets/')) {
        return route.fulfill({ path: fileURLToPath(new URL(url.pathname.slice(1), pagesRoot)) })
      }
      if (url.pathname === '/test.epub')
        return route.fulfill({ body: Buffer.from(epub), contentType: 'application/epub+zip' })
      if (url.pathname === '/api/books/audio-chunk') {
        const chunk = chunks[Number(url.searchParams.get('chunkIndex'))]
        return route.fulfill({ json: audioChunkPayload({ ...chunk, chunkCount: 2, timeline: [2, 4] }) })
      }
      if (url.pathname === '/xapi/books/audio-file') return route.fulfill({ body: mp3, contentType: 'audio/mpeg' })
      if (url.pathname === '/api/books/audio-progress') {
        if (route.request().method() === 'POST') {
          const inputError = audioProgressInputError(await readForm(route))
          return inputError ? badRequest(route, inputError) : route.fulfill({ json: { ok: true } })
        }
        return route.fulfill({ json: audioProgressPayload(null, [2, 4]) })
      }
      if (url.pathname === '/api/books/list-bookmarks') return route.fulfill({ json: listBookmarksPayload([]) })
      if (url.pathname === '/api/books/list-highlights') {
        return route.fulfill({ json: listHighlightsPayload([], await readForm(route)) })
      }
      if (url.pathname.startsWith('/api/')) return fulfillReaderApiDefault(route)
      return route.fulfill({ contentType: 'text/html', body: readerHtml(body) })
    }
  )
  await page.goto('/books/book/read')
  test.skip(
    !(await page.evaluate(() => !!window.MediaSource && window.MediaSource.isTypeSupported('audio/mpeg'))),
    'This browser cannot stream MP3 through MediaSource.'
  )
  const player = page.locator('#reader-cloud-audio')
  const state = () =>
    page.evaluate(() => {
      const data = window.Alpine.$data(document.querySelector('section[x-data]'))
      return {
        active: data.cloudAudioActive,
        busy: data.cloudAudioBusy,
        deviceVoice: data.cloudAudioDeviceVoice,
        detail: data.cloudAudioDetail,
        spoken: window.__speech.spoken.slice(),
      }
    })
  const pause = page.getByRole('button', { name: '일시 정지', exact: true })
  const play = page.getByRole('button', { name: '재생', exact: true })

  await openReadAloudPanel(page)
  await page.evaluate(() => {
    window.__appends.hold = true
  })
  await page.getByRole('button', { name: '이어 듣기', exact: true }).click()
  await expect
    .poll(() => page.evaluate(() => window.__appends.held.length), 'the stream waits for its first sound')
    .toBe(1)
  expect((await state()).busy).toBe(true)

  // 시작을 기다리는 동안 재생 → 일시 정지를 차례로 눌러, 마지막 선택인 일시 정지가 남는지 봅니다.
  await play.click()
  await expect(pause).toBeVisible()
  await pause.click()
  await expect(play).toBeVisible()

  await page.evaluate(() => window.__releaseAppends())
  await expect.poll(async () => (await state()).busy).toBe(false)
  await page.waitForTimeout(500)
  expect(await player.evaluate((audio) => audio.paused), 'the pause pressed before the first sound is kept').toBe(true)
  expect((await state()).active).toBe(false)

  await play.click()
  await expect.poll(() => player.evaluate((audio) => !audio.paused)).toBe(true)
  await expect.poll(async () => (await state()).active).toBe(true)
  await page.evaluate(() => {
    window.__activeChanges = []
    window.Alpine.$data(document.querySelector('section[x-data]')).$watch('cloudAudioActive', (value) => {
      window.__activeChanges.push(value)
    })
  })

  await expect
    .poll(async () => (await state()).detail, { timeout: 10_000, message: 'the stream moves into the next chunk' })
    .toContain('2 / 2 구간')
  await expect
    .poll(async () => (await state()).spoken, {
      timeout: 10_000,
      message: 'after the streamed sound ends, the device voice reads the part that has no AI audio yet',
    })
    .toEqual(['아직 만들지 못한 문장입니다.'])
  const current = await state()
  expect(current.active).toBe(true)
  expect(current.deviceVoice).toBe(true)
  expect(await page.evaluate(() => window.__activeChanges), 'playing on never showed a pause').toEqual([])
  expect(await page.evaluate(() => window.__appends.count), 'both chunks were streamed').toBeGreaterThanOrEqual(2)
  expect(errors).toEqual([])
})

test('Listening follow pauses while the reader scrolls and resumes only near the spoken paragraph', async ({
  page,
}) => {
  test.setTimeout(180_000)
  const paragraphs = Array.from(
    { length: 60 },
    (_value, index) =>
      `${index + 1}번째 문단입니다. 따라가기를 시험하려고 화면 여러 줄을 채우는 문장을 이어 씁니다. 같은 길이로 한 번 더 이어 적어 문단 높이를 맞춥니다.`
  )
  const longBook = zipSync({
    'mimetype': strToU8('application/epub+zip'),
    'META-INF/container.xml': strToU8(
      '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
    ),
    'book.opf': strToU8(
      '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">follow-test</dc:identifier><dc:title>따라가기 테스트</dc:title><dc:language>ko</dc:language></metadata><manifest><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/></manifest><spine><itemref idref="chapter"/></spine></package>'
    ),
    'nav.xhtml': strToU8(
      '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="chapter.xhtml">긴 챕터</a></li></ol></nav></body></html>'
    ),
    'chapter.xhtml': strToU8(
      '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>긴 챕터</title></head><body><h1>긴 챕터</h1>'
        + paragraphs.map((text) => `<p>${text}</p>`).join('')
        + '</body></html>'
    ),
  })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setViewportSize({ width: 400, height: 700 })
  const body = renderReader(true)
  await page.route(
    (url) => url.protocol === 'http:' || url.protocol === 'https:',
    async (route) => {
      const url = new URL(route.request().url())
      if (url.pathname.startsWith('/assets/')) {
        return route.fulfill({ path: fileURLToPath(new URL(url.pathname.slice(1), pagesRoot)) })
      }
      if (url.pathname === '/test.epub')
        return route.fulfill({ body: Buffer.from(longBook), contentType: 'application/epub+zip' })
      if (url.pathname === '/api/books/list-bookmarks') return route.fulfill({ json: listBookmarksPayload([]) })
      if (url.pathname === '/api/books/list-highlights') {
        return route.fulfill({ json: listHighlightsPayload([], await readForm(route)) })
      }
      if (url.pathname.startsWith('/api/')) return fulfillReaderApiDefault(route)
      return route.fulfill({ contentType: 'text/html', body: readerHtml(body) })
    }
  )
  await page.goto('/books/book/read')
  await expect
    .poll(() =>
      page.evaluate(() => {
        const root = document.querySelector('section[x-data]')
        return window.Alpine && !window.Alpine.$data(root).loading
      })
    )
    .toBeTruthy()
  // 실제 음성 대신 읽는 문장만 바꿔, 따라가기가 화면을 언제 옮기는지 봅니다.
  await page.evaluate((texts) => {
    window.__followTexts = texts
    window.__anchor = null
    window.booklogAudio.currentAnchor = () => window.__anchor
    const component = window.Alpine.$data(document.querySelector('section[x-data]'))
    component.cloudAudioSession = true
    component.cloudAudioActive = true
  }, paragraphs)
  const speak = (index) =>
    page.evaluate((value) => {
      window.__anchor = { sectionIndex: 0, text: window.__followTexts[value] }
    }, index)
  const spoken = () =>
    page.evaluate(() => {
      for (const frame of document.querySelectorAll('#epub-reader iframe')) {
        const node = frame.contentDocument && frame.contentDocument.querySelector('.booklog-listen-active')
        if (!node) continue
        return {
          index: window.__followTexts.indexOf(node.textContent.trim()),
          top: Math.round(frame.getBoundingClientRect().top + node.getBoundingClientRect().top),
        }
      }
      return null
    })
  const topOf = (index) =>
    page.evaluate((value) => {
      for (const frame of document.querySelectorAll('#epub-reader iframe')) {
        const node = Array.from(frame.contentDocument ? frame.contentDocument.querySelectorAll('p') : []).find(
          (candidate) => candidate.textContent.trim() === window.__followTexts[value]
        )
        if (node) return Math.round(frame.getBoundingClientRect().top + node.getBoundingClientRect().top)
      }
      return null
    }, index)
  const followTop = 700 * 0.13
  // Safari는 본문 iframe의 입력 이벤트를 리더에 넘기지 않아, 입력 없이 바깥 스크롤 영역만 움직여 그 상황을 재현합니다.
  const scrollReader = (delta) =>
    page.evaluate((value) => {
      const scroller = [
        document.querySelector('#epub-reader .epub-container'),
        document.getElementById('epub-reader'),
      ].find((element) => element && element.scrollHeight > element.clientHeight + 10)
      scroller.scrollBy({ top: value, behavior: 'instant' })
    }, delta)

  await speak(0)
  await expect.poll(async () => (await spoken())?.index).toBe(0)
  await speak(30)
  await expect.poll(async () => (await spoken())?.index).toBe(30)
  await expect
    .poll(async () => (await spoken())?.top, { message: 'a watching reader follows to the next paragraph' })
    .toBeGreaterThan(followTop - 40)
  await expect.poll(async () => Math.abs((await spoken()).top - followTop)).toBeLessThan(40)

  // 따라가기 이동이 끝난 뒤의 스크롤만 사용자 스크롤로 셉니다.
  await page.waitForTimeout(1700)
  const nextTop = await topOf(31)
  await scrollReader(-(610 - nextTop))
  const nudgedAt = Date.now()
  await expect.poll(() => topOf(31)).toBeGreaterThan(560)
  const nudgedTop = await topOf(31)
  await speak(31)
  await expect.poll(async () => (await spoken())?.index).toBe(31)
  await page.waitForTimeout(3000)
  expect(Math.abs((await spoken()).top - nudgedTop), 'the highlight moves without pulling the screen').toBeLessThan(3)
  await expect.poll(async () => Math.abs((await spoken()).top - followTop), { timeout: 35_000 }).toBeLessThan(40)
  expect(Date.now() - nudgedAt, 'following waits until thirty seconds after the last scroll').toBeGreaterThan(29_000)

  await page.waitForTimeout(1700)
  await scrollReader(2500)
  await expect.poll(async () => (await spoken()).top).toBeLessThan(-200)
  await speak(32)
  await expect.poll(async () => (await spoken())?.index).toBe(32)
  const farTop = (await spoken()).top
  await page.waitForTimeout(32_000)
  expect(Math.abs((await spoken()).top - farTop), 'a reader who left the paragraph keeps their place').toBeLessThan(3)

  await page.evaluate(() => window.Alpine.$data(document.querySelector('section[x-data]')).goToListeningPosition())
  await expect
    .poll(async () => {
      const current = await spoken()
      return current && current.top >= -10 && current.top < 300
    })
    .toBe(true)
  await speak(40)
  await expect
    .poll(
      async () => {
        const current = (await spoken()) || { index: -1, top: 9999 }
        return current.index === 40 && Math.abs(current.top - followTop) < 40
      },
      {
        message: 'returning with the button follows again without waiting',
        timeout: 5000,
      }
    )
    .toBe(true)
  await speak(48)
  await expect
    .poll(
      async () => {
        const current = (await spoken()) || { index: -1, top: 9999 }
        return current.index === 48 && Math.abs(current.top - followTop) < 40
      },
      {
        message: 'the follow scroll itself never counts as a reader scroll',
        timeout: 5000,
      }
    )
    .toBe(true)
  expect(errors).toEqual([])
})

// 일시 정지한 뒤 눈으로 읽는 화면을, 재생 중에 미뤄 둔 따라가기가 30초 뒤 혼자 옮기던 문제입니다.
test('A paused audiobook never moves the page on its own, and catches up once playing again', async ({ page }) => {
  test.setTimeout(120_000)
  const paragraphs = Array.from(
    { length: 60 },
    (_value, index) =>
      `${index + 1}번째 문단입니다. 따라가기를 시험하려고 화면 여러 줄을 채우는 문장을 이어 씁니다. 같은 길이로 한 번 더 이어 적어 문단 높이를 맞춥니다.`
  )
  const longBook = zipSync({
    'mimetype': strToU8('application/epub+zip'),
    'META-INF/container.xml': strToU8(
      '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
    ),
    'book.opf': strToU8(
      '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">paused-follow</dc:identifier><dc:title>멈춘 따라가기</dc:title><dc:language>ko</dc:language></metadata><manifest><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="chapter"/></spine></package>'
    ),
    'chapter.xhtml': strToU8(
      '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>긴 챕터</title></head><body><h1>긴 챕터</h1>'
        + paragraphs.map((text) => `<p>${text}</p>`).join('')
        + '</body></html>'
    ),
  })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setViewportSize({ width: 400, height: 700 })
  const body = renderReader(true)
  await page.route(
    (url) => url.protocol === 'http:' || url.protocol === 'https:',
    async (route) => {
      const url = new URL(route.request().url())
      if (url.pathname.startsWith('/assets/')) {
        return route.fulfill({ path: fileURLToPath(new URL(url.pathname.slice(1), pagesRoot)) })
      }
      if (url.pathname === '/test.epub')
        return route.fulfill({ body: Buffer.from(longBook), contentType: 'application/epub+zip' })
      if (url.pathname === '/api/books/list-bookmarks') return route.fulfill({ json: listBookmarksPayload([]) })
      if (url.pathname === '/api/books/list-highlights') {
        return route.fulfill({ json: listHighlightsPayload([], await readForm(route)) })
      }
      if (url.pathname.startsWith('/api/')) return fulfillReaderApiDefault(route)
      return route.fulfill({ contentType: 'text/html', body: readerHtml(body) })
    }
  )
  await page.goto('/books/book/read')
  await expect
    .poll(() =>
      page.evaluate(() => {
        const root = document.querySelector('section[x-data]')
        return window.Alpine && !window.Alpine.$data(root).loading
      })
    )
    .toBeTruthy()
  // 실제 음성 대신 읽는 문장과 재생 상태만 바꿔, 따라가기가 화면을 언제 옮기는지 봅니다.
  await page.evaluate((texts) => {
    window.__followTexts = texts
    window.__anchor = null
    window.booklogAudio.currentAnchor = () => window.__anchor
    const component = window.Alpine.$data(document.querySelector('section[x-data]'))
    component.cloudAudioSession = true
    component.cloudAudioActive = true
  }, paragraphs)
  const setPlaying = (playing) =>
    page.evaluate((value) => {
      window.Alpine.$data(document.querySelector('section[x-data]')).cloudAudioActive = value
    }, playing)
  const speak = (index) =>
    page.evaluate((value) => {
      window.__anchor = { sectionIndex: 0, text: window.__followTexts[value] }
    }, index)
  const spoken = () =>
    page.evaluate(() => {
      for (const frame of document.querySelectorAll('#epub-reader iframe')) {
        const node = frame.contentDocument && frame.contentDocument.querySelector('.booklog-listen-active')
        if (!node) continue
        return {
          index: window.__followTexts.indexOf(node.textContent.trim()),
          top: Math.round(frame.getBoundingClientRect().top + node.getBoundingClientRect().top),
        }
      }
      return null
    })
  const topOf = (index) =>
    page.evaluate((value) => {
      for (const frame of document.querySelectorAll('#epub-reader iframe')) {
        const node = Array.from(frame.contentDocument ? frame.contentDocument.querySelectorAll('p') : []).find(
          (candidate) => candidate.textContent.trim() === window.__followTexts[value]
        )
        if (node) return Math.round(frame.getBoundingClientRect().top + node.getBoundingClientRect().top)
      }
      return null
    }, index)
  const followTop = 700 * 0.13
  // Safari는 본문 iframe의 입력 이벤트를 리더에 넘기지 않아, 입력 없이 바깥 스크롤 영역만 움직여 그 상황을 재현합니다.
  const scrollReader = (delta) =>
    page.evaluate((value) => {
      const scroller = [
        document.querySelector('#epub-reader .epub-container'),
        document.getElementById('epub-reader'),
      ].find((element) => element && element.scrollHeight > element.clientHeight + 10)
      scroller.scrollBy({ top: value, behavior: 'instant' })
    }, delta)

  await speak(0)
  await expect.poll(async () => (await spoken())?.index).toBe(0)
  await speak(30)
  await expect.poll(async () => Math.abs(((await spoken()) || { top: 9999 }).top - followTop)).toBeLessThan(40)

  // 다음 문단이 화면 아래쪽에 걸치도록 직접 스크롤한 뒤 문장이 넘어가면, 따라가기는 화면을 옮기지 않고 미뤄 둡니다.
  await page.waitForTimeout(1700)
  await scrollReader(-(610 - (await topOf(31))))
  await expect.poll(() => topOf(31)).toBeGreaterThan(560)
  await speak(31)
  await expect.poll(async () => (await spoken())?.index).toBe(31)
  const heldTop = (await spoken()).top

  await setPlaying(false)
  await page.waitForTimeout(33_000)
  expect(
    Math.abs((await spoken()).top - heldTop),
    'thirty seconds after the last scroll, a paused audiobook still leaves the page alone'
  ).toBeLessThan(3)

  await setPlaying(true)
  await expect
    .poll(async () => Math.abs((await spoken()).top - followTop), {
      timeout: 5000,
      message: 'playing again brings the spoken paragraph back into place',
    })
    .toBeLessThan(40)
  expect(errors).toEqual([])
})

// 기기 음성 책 듣기는 독서 시간 집계 외에는 실제 흐름을 확인하는 테스트가 없었습니다.
test('The device-voice audiobook reads the chapter paragraph by paragraph and stops cleanly', async ({ page }) => {
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  // 기기 음성 대역: 넘긴 문장과 취소를 기록하고, 시작·끝 신호는 테스트가 직접 보냅니다.
  await page.addInitScript(() => {
    const record = { utterances: [], cancels: 0 }
    window.__speech = record
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: {
        speaking: false,
        paused: false,
        pending: false,
        getVoices: () => [{ name: '유나', lang: 'ko-KR', default: true, localService: true, voiceURI: '유나' }],
        speak: (utterance) => record.utterances.push(utterance),
        cancel: () => {
          record.cancels += 1
        },
        pause: () => {},
        resume: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
      },
    })
    window.SpeechSynthesisUtterance = function (text) {
      this.text = text
    }
  })
  const twoChapterBook = zipSync({
    'mimetype': strToU8('application/epub+zip'),
    'META-INF/container.xml': strToU8(
      '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
    ),
    'book.opf': strToU8(
      '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">device-voice</dc:identifier><dc:title>기기 음성</dc:title><dc:language>ko</dc:language></metadata><manifest><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/><item id="two" href="two.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/><itemref idref="two"/></spine></package>'
    ),
    'one.xhtml': strToU8(
      '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>첫 장</title></head><body><p>첫째 문단을 읽습니다.</p><p>둘째 문단을 읽습니다.</p><p>셋째 문단을 읽습니다.</p></body></html>'
    ),
    'two.xhtml': strToU8(
      '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>둘째 장</title></head><body><p>다음 장의 문단입니다.</p></body></html>'
    ),
  })
  const body = renderReader(false)
  await page.route(
    (url) => url.protocol === 'http:' || url.protocol === 'https:',
    async (route) => {
      const url = new URL(route.request().url())
      if (url.pathname.startsWith('/assets/')) {
        return route.fulfill({ path: fileURLToPath(new URL(url.pathname.slice(1), pagesRoot)) })
      }
      if (url.pathname === '/test.epub')
        return route.fulfill({ body: Buffer.from(twoChapterBook), contentType: 'application/epub+zip' })
      if (url.pathname === '/api/books/list-bookmarks') return route.fulfill({ json: listBookmarksPayload([]) })
      if (url.pathname === '/api/books/list-highlights') {
        return route.fulfill({ json: listHighlightsPayload([], await readForm(route)) })
      }
      if (url.pathname.startsWith('/api/')) return fulfillReaderApiDefault(route)
      return route.fulfill({ contentType: 'text/html', body: readerHtml(body) })
    }
  )
  const state = () =>
    page.evaluate(() => {
      const data = window.Alpine.$data(document.querySelector('section[x-data]'))
      const highlighted = [...document.querySelectorAll('#epub-reader iframe')]
        .map((frame) => frame.contentDocument && frame.contentDocument.querySelector('.booklog-read-aloud-active'))
        .find(Boolean)
      return {
        playing: data.readAloudPlaying,
        busy: data.readAloudBusy,
        message: data.readAloudMessage,
        highlighted: highlighted ? highlighted.textContent.trim() : '',
        spoken: window.__speech.utterances.map((utterance) => utterance.text),
        cancels: window.__speech.cancels,
      }
    })
  // 마지막으로 넘긴 문장이 소리 나기 시작하거나 끝난 것처럼 신호를 보냅니다.
  const startSpeaking = () => page.evaluate(() => window.__speech.utterances.at(-1).onstart())
  const finishSpeaking = () => page.evaluate(() => window.__speech.utterances.at(-1).onend())
  const play = page.getByRole('button', { name: '재생', exact: true })
  const stop = page.getByRole('button', { name: '정지', exact: true })

  await page.goto('/books/book/read')
  await openReadAloudPanel(page)
  await expect(page.locator('#reader-read-aloud-voice')).toHaveValue('유나')
  await play.click()
  await expect.poll(async () => (await state()).spoken).toEqual(['첫째 문단을 읽습니다.'])
  await startSpeaking()
  let current = await state()
  expect(current.playing).toBe(true)
  expect(current.message).toBe('현재 챕터를 읽는 중입니다.')
  expect(current.highlighted, 'the paragraph being read is highlighted').toBe('첫째 문단을 읽습니다.')
  await expect(page.getByRole('button', { name: '재생 중', exact: true })).toBeDisabled()

  await finishSpeaking()
  await expect.poll(async () => (await state()).spoken).toHaveLength(2)
  await startSpeaking()
  current = await state()
  expect(current.spoken.at(-1)).toBe('둘째 문단을 읽습니다.')
  expect(current.highlighted, 'the highlight moves with the voice').toBe('둘째 문단을 읽습니다.')
  expect(current.playing, 'playing stays on between paragraphs').toBe(true)

  await finishSpeaking()
  await expect.poll(async () => (await state()).spoken).toHaveLength(3)
  await startSpeaking()
  await finishSpeaking()
  await expect.poll(async () => (await state()).message).toBe('현재 챕터 읽기가 끝났습니다.')
  current = await state()
  expect(current.spoken, 'only the current chapter is read').toHaveLength(3)
  expect(current.playing).toBe(false)
  expect(current.highlighted, 'the highlight is cleared at the end').toBe('')

  // 정지 버튼은 음성을 취소하고, 늦게 온 끝 신호가 다음 문단을 다시 읽게 하지 않습니다.
  await play.click()
  await expect.poll(async () => (await state()).spoken).toHaveLength(4)
  await startSpeaking()
  const cancelsBeforeStop = (await state()).cancels
  await stop.click()
  current = await state()
  expect(current.message).toBe('책 듣기를 멈췄습니다.')
  expect(current.playing).toBe(false)
  expect(current.highlighted).toBe('')
  expect(current.cancels).toBeGreaterThan(cancelsBeforeStop)
  await finishSpeaking()
  await page.waitForTimeout(300)
  current = await state()
  expect(current.spoken, 'a late end signal after stopping reads nothing more').toHaveLength(4)
  expect(current.message, 'a late end signal does not replace the stop message').toBe('책 듣기를 멈췄습니다.')
  expect(current.playing).toBe(false)

  // 목차로 다른 장으로 옮기면 읽던 음성을 멈춥니다.
  await play.click()
  await expect.poll(async () => (await state()).spoken).toHaveLength(5)
  await startSpeaking()
  await page.evaluate(() =>
    window.Alpine.$data(document.querySelector('section[x-data]')).goToTocItem({ href: 'two.xhtml' })
  )
  await expect.poll(async () => (await state()).playing, 'moving to another chapter stops the voice').toBe(false)
  expect((await state()).highlighted).toBe('')
  await finishSpeaking()
  await page.waitForTimeout(300)
  expect((await state()).spoken, 'the old chapter does not continue after the move').toHaveLength(5)
  expect(errors).toEqual([])
})

// 전화·이어폰 분리·다른 앱 재생처럼 화면 밖에서 소리가 멈추는 경우와, 재생 중 파일이 깨진 경우, 재생 중 페이지를 떠나는 경우를 확인합니다.
async function routeSingleAudioChunk(
  page,
  { saves, brokenFile = () => false, book = epub, parts = [{ text: '한 조각', durationSeconds: 30 }] }
) {
  const chunk = {
    chunkId: 'chunk0000000000',
    chunkCount: 1,
    timeline: [parts.reduce((total, part) => total + part.durationSeconds, 0)],
    parts,
  }
  await page.addInitScript(() => {
    window.wakeLockLog = []
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: {
        request(type) {
          const sentinel = new EventTarget()
          sentinel.release = () => {
            window.wakeLockLog.push('release')
            return Promise.resolve()
          }
          window.wakeLockLog.push('request:' + type)
          return Promise.resolve(sentinel)
        },
      },
    })
  })
  const body = renderReader(true)
  await page.route(
    (url) => url.protocol === 'http:' || url.protocol === 'https:',
    async (route) => {
      const url = new URL(route.request().url())
      if (url.pathname.startsWith('/assets/')) {
        return route.fulfill({ path: fileURLToPath(new URL(url.pathname.slice(1), pagesRoot)) })
      }
      if (url.pathname === '/test.epub')
        return route.fulfill({ body: Buffer.from(book), contentType: 'application/epub+zip' })
      if (url.pathname === '/api/books/audio-chunk') return route.fulfill({ json: audioChunkPayload(chunk) })
      if (url.pathname === '/xapi/books/audio-file') {
        return brokenFile()
          ? route.fulfill({ body: Buffer.from('not audio at all'), contentType: 'audio/wav' })
          : route.fulfill({ body: wav, contentType: 'audio/wav' })
      }
      if (url.pathname === '/api/books/audio-progress') {
        if (route.request().method() === 'POST') {
          const form = await readForm(route)
          const inputError = audioProgressInputError(form)
          if (inputError) return badRequest(route, inputError)
          saves.push(Number(form.get('seconds')))
          return route.fulfill({ json: { ok: true } })
        }
        return route.fulfill({ json: audioProgressPayload(null, chunk.timeline) })
      }
      if (url.pathname === '/api/books/list-bookmarks') return route.fulfill({ json: listBookmarksPayload([]) })
      if (url.pathname === '/api/books/list-highlights') {
        return route.fulfill({ json: listHighlightsPayload([], await readForm(route)) })
      }
      if (url.pathname.startsWith('/api/')) return fulfillReaderApiDefault(route)
      return route.fulfill({ contentType: 'text/html', body: readerHtml(body) })
    }
  )
}

test('Listen from here starts at the visible passage and Go to listening position returns without restarting', async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName === 'webkit' && process.platform === 'win32',
    'Windows Playwright WebKit rejects standalone PCM WAV playback; verify Safari on an Apple device.'
  )
  const reading = '붉은 등대의 불빛이 안개를 가르자 새벽에 출항한 작은 배가 물결 너머로 서서히 모습을 드러냈습니다.'
  const listening = '은빛 고래가 수면을 가르며 솟구치자 갑판에 모여 있던 사람들이 숨을 죽이고 바다를 바라보았습니다.'
  const filler = (start) =>
    Array.from({ length: 24 }, (_, index) => `${start + index}번째 문단에는 항구에서 보낸 하루의 기록이 남아 있습니다.`)
  const before = filler(1)
  const after = filler(25)
  const book = zipSync({
    ...epubFiles,
    'chapter.xhtml': strToU8(
      '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>첫 번째 챕터</title></head><body>'
        + [...before, reading, listening, ...after].map((text) => `<p>${text}</p>`).join('')
        + '</body></html>'
    ),
  })
  const partDuration = 30
  // 서버의 위치 계산은 검증하지 않습니다. 고정 응답 36초를 두 번째 조각의 6초로 재생하는지만 확인합니다.
  const startOffset = 6
  const anchors = []
  const chunkQueries = []
  const expectedChunkQuery = 'bookId=book&chunkIndex=0&fileId=file&sectionIndex=0'
  const fileIds = []
  const samplesByFile = new Map([
    ['chunk0000000000-0', 1],
    ['chunk0000000000-1', 2],
    ['chunk0000000000-2', 3],
  ])
  const selectedFileId = 'chunk0000000000-1'
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setViewportSize({ width: 400, height: 700 })
  await routeSingleAudioChunk(page, {
    saves: [],
    book,
    parts: [before.join('\n'), `${reading}\n${listening}`, after.join('\n')].map((text) => ({
      text,
      durationSeconds: partDuration,
    })),
  })
  await page.route(
    (url) => url.pathname === '/api/books/audio-chunk',
    (route) => {
      const query = new URL(route.request().url()).searchParams
      query.sort()
      chunkQueries.push(query.toString())
      if (query.toString() !== expectedChunkQuery) return badRequest(route, 'Unexpected audio chunk query')
      return route.fallback()
    }
  )
  await page.route(
    (url) => url.pathname === '/xapi/books/audio-file',
    (route) => {
      const ids = new URL(route.request().url()).searchParams.getAll('chunkId')
      const sample = samplesByFile.get(ids[0])
      fileIds.push(...ids)
      if (ids.length !== 1 || sample === undefined) return badRequest(route, 'Unexpected audio file ID')
      const body = Buffer.from(wav)
      body.writeInt16LE(sample, 44)
      return route.fulfill({ body, contentType: 'audio/wav' })
    }
  )
  await page.route('**/api/books/audio-position?*', (route) => {
    const url = new URL(route.request().url())
    const inputError = audioPositionInputError(url)
    if (inputError) return badRequest(route, inputError)
    const section = url.searchParams.get('sectionIndex')
    const anchor = url.searchParams.get('anchor')
    anchors.push({ section, anchor })
    if (section !== '0' || !anchor.startsWith(reading)) return badRequest(route, 'Unexpected reading passage')
    return route.fulfill({ json: { ok: true, chunkIndex: 0, seconds: partDuration + startOffset } })
  })

  await page.goto('/books/book/read')
  const frame = page.frameLocator('#epub-reader iframe')
  const readingPassage = frame.getByText(reading, { exact: true })
  const listeningPassage = frame.getByText(listening, { exact: true })
  await expect(frame.getByText(before[0], { exact: true })).toBeInViewport()
  await readingPassage.evaluate((paragraph) => {
    const iframe = paragraph.ownerDocument.defaultView.frameElement
    const scroller = [iframe.closest('.epub-container'), iframe.closest('#epub-reader')].find(
      (element) => element.scrollHeight > element.clientHeight
    )
    const paragraphTop = iframe.getBoundingClientRect().top + paragraph.getBoundingClientRect().top
    scroller.scrollBy({ top: paragraphTop - scroller.getBoundingClientRect().top - 4, behavior: 'instant' })
  })
  await expect(readingPassage).toBeInViewport({ ratio: 0.9 })
  await expect(frame.getByText(before.at(-1), { exact: true })).not.toBeInViewport()
  await page.getByRole('button', { name: '메뉴 열기', exact: true }).click()
  await page.getByRole('button', { name: '책 듣기', exact: true }).click()
  const player = page.locator('#reader-cloud-audio')
  await player.evaluate((audio) => {
    audio.addEventListener(
      'seeked',
      () => {
        window.listeningStartTime = audio.currentTime
      },
      { once: true }
    )
  })
  await page.getByRole('button', { name: '지금 보는 곳부터 듣기', exact: true }).click()

  const playingTime = () => player.evaluate((audio) => (audio.paused || audio.seeking ? -1 : audio.currentTime))
  await expect.poll(() => anchors).toEqual([{ section: '0', anchor: expect.stringContaining(reading) }])
  await expect
    .poll(() => page.evaluate(() => window.listeningStartTime), 'the native audio seeks to the part-local offset')
    .toBeCloseTo(startOffset, 1)
  await expect
    .poll(playingTime, 'the native audio clock advances from the passage offset')
    .toBeGreaterThan(startOffset + 0.1)
  // 조각은 미리 내려받으므로 요청 순서가 아니라 재생 중인 WAV의 첫 샘플로 선택을 확인합니다.
  expect(fileIds).toContain(selectedFileId)
  const activeSample = await player.evaluate(async (audio) => {
    const response = await fetch(audio.currentSrc)
    return new DataView(await response.arrayBuffer()).getInt16(44, true)
  })
  expect(activeSample).toBe(samplesByFile.get(selectedFileId))
  await expect(readingPassage).toHaveClass(/booklog-listen-active/)

  await page.getByRole('button', { name: '15초 앞으로', exact: true }).click()
  await expect(listeningPassage).toHaveClass(/booklog-listen-active/)
  await page.getByRole('button', { name: '책 듣기 닫기', exact: true }).click()
  await frame.getByText(before[0], { exact: true }).scrollIntoViewIfNeeded()
  await expect(listeningPassage).not.toBeInViewport()

  const timeBeforeJump = await player.evaluate((audio) => {
    window.listeningJumpEvents = []
    for (const event of ['pause', 'play', 'emptied', 'seeking']) {
      audio.addEventListener(event, () => window.listeningJumpEvents.push(event))
    }
    return audio.currentTime
  })
  expect(timeBeforeJump).toBeGreaterThanOrEqual(startOffset + 15)
  await page.getByRole('button', { name: '듣는 곳으로 이동', exact: true }).click()
  await expect(listeningPassage).toBeInViewport({ ratio: 0.5 })
  await expect.poll(async () => (await listeningPassage.boundingBox())?.y).toBeLessThan(150)
  await expect
    .poll(playingTime, 'the same playback keeps advancing after the jump')
    .toBeGreaterThan(timeBeforeJump + 0.2)
  expect(await page.evaluate(() => window.listeningJumpEvents)).toEqual([])
  expect(anchors).toHaveLength(1)
  expect(chunkQueries).toEqual([expectedChunkQuery])
  expect(new Set(fileIds)).toEqual(new Set(samplesByFile.keys()))
  expect(errors).toEqual([])
})

const audioState = (page) =>
  page.evaluate(() => {
    const data = window.Alpine.$data(document.querySelector('section[x-data]'))
    return {
      active: data.cloudAudioActive,
      busy: data.cloudAudioBusy,
      session: data.cloudAudioSession,
      message: data.cloudAudioMessage,
      wakeLock: window.wakeLockLog.slice(),
    }
  })

test('When the phone stops the sound on its own, the screen shows paused, keeps the place and plays on from there', async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName === 'webkit' && process.platform === 'win32',
    'Windows Playwright WebKit rejects standalone PCM WAV playback; verify Safari on an Apple device.'
  )
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const saves = []
  await routeSingleAudioChunk(page, { saves })
  const player = page.locator('#reader-cloud-audio')

  await page.goto('/books/book/read')
  await openReadAloudPanel(page)
  await page.getByRole('button', { name: '이어 듣기', exact: true }).click()
  await expect.poll(() => player.evaluate((audio) => !audio.paused)).toBe(true)
  await expect.poll(async () => (await audioState(page)).wakeLock).toEqual(['request:screen'])
  await player.evaluate((audio) => {
    audio.currentTime = 12
  })
  await expect.poll(() => player.evaluate((audio) => audio.currentTime >= 12)).toBe(true)

  // 전화가 오거나 이어폰이 빠지면 브라우저가 플레이어를 직접 멈춥니다.
  const savesBefore = saves.length
  await player.evaluate((audio) => audio.pause())
  await expect.poll(async () => (await audioState(page)).active, 'the screen shows paused').toBe(false)
  let current = await audioState(page)
  expect(current.session, 'the listening session stays open to resume').toBe(true)
  expect(current.wakeLock, 'the screen may turn off again while paused').toEqual(['request:screen', 'release'])
  await expect(page.getByRole('button', { name: '재생', exact: true }).first()).toBeVisible()
  await expect.poll(() => saves.length, 'the place is saved when the sound stops').toBeGreaterThan(savesBefore)
  expect(saves.at(-1)).toBeGreaterThanOrEqual(12)
  await page.waitForTimeout(500)
  expect(await player.evaluate((audio) => audio.paused), 'nothing starts the sound again by itself').toBe(true)

  // 통화가 끝난 뒤 사용자가 재생을 누르면 멈춘 자리에서 이어집니다.
  await page.getByRole('button', { name: '재생', exact: true }).first().click()
  await expect.poll(() => player.evaluate((audio) => !audio.paused)).toBe(true)
  await expect.poll(async () => (await audioState(page)).active).toBe(true)
  current = await audioState(page)
  expect(await player.evaluate((audio) => audio.currentTime)).toBeGreaterThanOrEqual(12)
  expect(current.wakeLock.at(-1)).toBe('request:screen')
  expect(errors).toEqual([])
})

test('An audio file that cannot be played says so and leaves nothing shown as playing', async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName === 'webkit' && process.platform === 'win32',
    'Windows Playwright WebKit rejects standalone PCM WAV playback; verify Safari on an Apple device.'
  )
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await routeSingleAudioChunk(page, { saves: [], brokenFile: () => true })
  const player = page.locator('#reader-cloud-audio')

  await page.goto('/books/book/read')
  await openReadAloudPanel(page)
  await page.getByRole('button', { name: '이어 듣기', exact: true }).click()
  await expect
    .poll(async () => (await audioState(page)).message, 'the reader is told why nothing plays')
    .toMatch(/재생하지 못했습니다|불러오지 못했습니다/)
  const current = await audioState(page)
  expect(current.active).toBe(false)
  expect(current.busy, 'no loading spinner is left spinning').toBe(false)
  expect(current.session).toBe(false)
  expect(current.wakeLock.filter((entry) => entry.startsWith('request')).length).toBe(
    current.wakeLock.filter((entry) => entry === 'release').length
  )
  expect(await player.evaluate((audio) => audio.paused)).toBe(true)
  await expect(page.getByRole('button', { name: '이어 듣기', exact: true })).toBeEnabled()
  expect(errors).toEqual([])
})

test('Leaving the reader while listening saves the place it reached', async ({ page, browserName }) => {
  test.skip(
    browserName === 'webkit' && process.platform === 'win32',
    'Windows Playwright WebKit rejects standalone PCM WAV playback; verify Safari on an Apple device.'
  )
  const saves = []
  await routeSingleAudioChunk(page, { saves })
  const player = page.locator('#reader-cloud-audio')

  await page.goto('/books/book/read')
  await openReadAloudPanel(page)
  await page.getByRole('button', { name: '이어 듣기', exact: true }).click()
  await expect.poll(() => player.evaluate((audio) => !audio.paused)).toBe(true)
  await player.evaluate((audio) => {
    audio.currentTime = 21
  })
  await expect.poll(() => player.evaluate((audio) => audio.currentTime >= 21)).toBe(true)
  await expect.poll(() => saves.some((seconds) => seconds >= 21)).toBe(true)
  await player.evaluate((audio) => {
    audio.currentTime = 25
  })
  await expect.poll(() => player.evaluate((audio) => audio.currentTime >= 25)).toBe(true)
  // 화면을 닫거나 다른 페이지로 갈 때 브라우저가 보내는 신호입니다. Playwright는 실제 이동 뒤의 keepalive 요청을 가로채지 못해 신호를 직접 보냅니다.
  await page.evaluate(() => window.dispatchEvent(new window.PageTransitionEvent('pagehide', { persisted: false })))
  await expect.poll(() => saves.some((seconds) => seconds >= 25), 'the place reached is sent on the way out').toBe(true)
  expect(await player.evaluate((audio) => audio.paused), 'no sound is left playing').toBe(true)
  expect((await audioState(page)).active).toBe(false)
})
