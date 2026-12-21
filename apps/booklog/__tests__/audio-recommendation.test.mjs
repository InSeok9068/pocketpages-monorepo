import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { beforeEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const require = createRequire(import.meta.url)
globalThis.__hooks = fileURLToPath(new URL('../pb_hooks', import.meta.url))
const store = new Map()
globalThis.$app = { store: () => store }
beforeEach(() => store.clear())
const source = readFileSync(new URL('../pb_hooks/pages/api/books/audio-recommendation.ejs', import.meta.url), 'utf8')
const script = new vm.Script('(function () {' + source.match(/<script server>([\s\S]*?)<\/script>/)[1] + '})()')
const description = '차분한 문체와 절제된 감정 표현이 돋보이는 가족소설입니다. '.repeat(4).trim()
const book = { title: '테스트 책', author: '저자 지음', isbn13: '9788972754190', description, updated: '1' }
const choice = { voice: 'Algieba', style: 'literary', why: '부드러운 목소리와 절제된 낭독이 어울립니다.' }

function recommend(fields = {}, result = { ok: true, json: choice }, detail = null) {
  const calls = []
  const lookups = []
  const record = { ...book, ...fields }
  let response
  script.runInNewContext({
    request: { method: 'POST', auth: { get: (name) => ({ id: 'admin', admin_manager: true })[name] } },
    body: () => ({ bookId: 'book', fileId: 'file', title: '무시할 제목', description: '미리보기 본문' }),
    response: {
      header() {},
      json: (status, data) => {
        response = { status, ...data }
      },
    },
    env: (name) => ({ DATA4LIBRARY_APIKEY: 'test', VERCEL_AI_GATEWAY_API_KEY: 'test' })[name],
    $app: {
      findFirstRecordByFilter() {},
      findRecordById: () => ({ get: (name) => record[name] }),
      findRecordsByFilter: () => [],
    },
    resolve(name) {
      if (name === 'data4library-service')
        return {
          getBookDetail(_config, input) {
            lookups.push(input.isbn13)
            if (!detail) throw new Error('offline')
            return { book: detail }
          },
        }
      return require('../pb_hooks/pages/_private/' + name + '.js')
    },
    require(name) {
      if (name !== '@pocketpages/ai') return require(name)
      return {
        createAiClient: () => ({
          vercelAiGateway(input) {
            calls.push(input)
            return result
          },
        }),
      }
    },
    dbg() {},
    warn() {},
    error() {},
  })
  return { response, calls, lookups }
}

test('Audio recommendations use only catalog fields and current options, with cache and cooldown', () => {
  const { calls, response, lookups } = recommend({
    description: '<p>' + description + '</p>',
    metadata_json: '개인 자료',
  })
  assert.deepEqual(response, { status: 200, ok: true, voice: choice.voice, style: choice.style, reason: choice.why })
  assert.deepEqual(lookups, [])
  assert.equal(calls[0].tools, undefined)
  const { voices, styles, ...input } = JSON.parse(calls[0].input)
  assert.deepEqual(input, { title: book.title, author: '저자', publisher: '', classification: '', description })
  const options = require('../pb_hooks/pages/_private/book-audio-data.js').getVoiceStyleOptions()
  assert.deepEqual(
    voices.map((v) => v.voice),
    options.voices.map((v) => v.voice)
  )
  assert.deepEqual(
    styles.map((s) => s.style),
    options.styles.map((s) => s.key)
  )
  const cached = recommend()
  assert.deepEqual(cached.response, response)
  assert.equal(cached.calls.length, 0)
  assert.equal(recommend({ updated: '2' }).response.status, 429)
})

test('A matching library description avoids web search; mismatched ISBN or outage uses title and author search', () => {
  const short = { description: '' }
  const enriched = recommend(short, undefined, book)
  assert.deepEqual(enriched.lookups, [book.isbn13])
  assert.equal(enriched.calls[0].tools, undefined)
  assert.equal(JSON.parse(enriched.calls[0].input).description, description)
  for (const detail of [null, { ...book, isbn13: '0000000000000' }]) {
    store.clear()
    const { calls } = recommend(short, undefined, detail)
    assert.equal(calls[0].tools[0].type, 'vercel:perplexity_search')
    assert.match(calls[0].tools[0].config.query, /^테스트 책 저자 /)
    assert.equal(calls[0].tool_choice, 'required')
    assert.equal(JSON.parse(calls[0].input).description, '')
  }
})

test('Unidentified books, unsupported settings, invalid reasons and Gateway failures never return a selection', () => {
  assert.equal(recommend({ description: '', author: '' }).calls.length, 0)
  for (const invalid of [
    { voice: 'unknown' },
    { style: 'null' },
    { voice: null, style: null },
    { why: 1 },
    { why: '가'.repeat(121) },
  ]) {
    store.clear()
    const { response } = recommend({}, { ok: true, json: { ...choice, ...invalid } })
    assert.equal(response.ok, false)
    assert.equal(response.voice, undefined)
    assert.equal(response.style, undefined)
  }
  store.clear()
  const failed = recommend({}, { ok: false, statusCode: 429 })
  assert.equal(failed.response.status, 502)
  assert.equal(failed.calls.length, 1)
})
