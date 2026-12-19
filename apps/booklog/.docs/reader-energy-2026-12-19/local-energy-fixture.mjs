/* global window, document, URL, FormData, Buffer */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { expect } from '@playwright/test'
import {
  badRequest,
  bookmarkFromForm,
  fulfillReaderApiDefault,
  listBookmarksPayload,
  listHighlightsPayload,
  loadProgressPayload,
  positionFromForm,
  progressConflict,
  readerApiInputError,
  readForm,
  readingSessionPayload,
  saveProgressPayload,
} from '../../tests/fake-booklog-api.mjs'

const require = createRequire(import.meta.url)
const { render } = require('pocketbase-ejs')
const pagesRoot = new URL('../../pb_hooks/pages/', import.meta.url)

const readerBody = render(
  readFileSync(new URL('(reader)/books/[bookId]/read.ejs', pagesRoot), 'utf8').replace(
    /<script server>[\s\S]*?<\/script>/,
    ''
  ),
  {
    asset: (value) => value,
    env: () => '',
    bookId: 'book',
    bookFileId: 'file',
    userId: 'real-book-user',
    bookFileHash: 'real-book-hash',
    epubReaderUrl: '/test.epub',
    initialShelfStatus: 'reading',
    aiAudioAvailable: true,
    bookTitle: '실제 책',
    showAudioDetail: false,
  }
)

async function mockReader(page, book) {
  const state = { serverPosition: null, saves: 0 }
  await page.addInitScript(() => {
    let realEpub = null
    Object.defineProperty(window, 'ePub', {
      configurable: true,
      get: () =>
        realEpub
        && function (...args) {
          const created = realEpub(...args)
          window.__book = created
          return created
        },
      set: (value) => {
        realEpub = value
      },
    })
  })
  await page.route(
    (url) => url.protocol === 'http:' || url.protocol === 'https:',
    async (route) => {
      const url = new URL(route.request().url())
      if (url.pathname.startsWith('/assets/')) {
        return route.fulfill({ path: fileURLToPath(new URL(url.pathname.slice(1), pagesRoot)) })
      }
      if (url.pathname === '/test.epub') return route.fulfill({ body: book, contentType: 'application/epub+zip' })
      if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/xapi/')) {
        const form = route.request().method() === 'POST' ? await readForm(route) : new FormData()
        const inputError = url.pathname.startsWith('/api/books/') ? readerApiInputError(url.pathname, form) : ''
        if (inputError) return badRequest(route, inputError)
        if (url.pathname === '/api/books/load-progress') {
          return route.fulfill({ json: loadProgressPayload(state.serverPosition) })
        }
        if (url.pathname === '/api/books/save-progress') {
          const conflict = progressConflict(state.serverPosition, form)
          if (conflict) return route.fulfill({ status: 409, json: conflict })
          state.serverPosition = positionFromForm(form)
          state.saves += 1
          return route.fulfill({ json: saveProgressPayload() })
        }
        if (url.pathname === '/api/books/list-bookmarks') return route.fulfill({ json: listBookmarksPayload([]) })
        if (url.pathname === '/api/books/save-bookmark') {
          const bookmark = bookmarkFromForm('bookmark0000001', form)
          return route.fulfill({ json: { ok: true, message: '책갈피를 저장했습니다.', bookmark } })
        }
        if (url.pathname === '/api/books/list-highlights') {
          return route.fulfill({ json: listHighlightsPayload([], form) })
        }
        if (url.pathname === '/api/books/save-reading-session') {
          return route.fulfill({ json: readingSessionPayload(form) })
        }
        return fulfillReaderApiDefault(route)
      }
      return route.fulfill({
        contentType: 'text/html',
        body:
          '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>[x-cloak]{display:none!important}</style><link rel="stylesheet" href="/assets/uno.min.css"><link rel="stylesheet" href="/assets/style.css"><script defer src="/assets/vendor/alpine-3.17.4-cdn.min.js"></script></head><body class="m-0">'
          + readerBody
          + '</body></html>',
      })
    }
  )
  return state
}

async function waitUntilReady(page) {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const root = document.querySelector('section[x-data]')
          return !!(window.Alpine && root && !window.Alpine.$data(root).loading && window.__book)
        }),
      { timeout: 180_000 }
    )
    .toBe(true)
  await page.waitForTimeout(800)
}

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

export { mockReader, waitUntilReady, wav }
