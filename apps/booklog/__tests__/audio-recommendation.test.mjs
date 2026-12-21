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
const choice = { voice: 'Algieba', style: 'literary', mood: '잔잔한 여운' }

function recommend(fields = {}, ...results) {
  const { env = {}, ...bookFields } = fields
  const calls = []
  const record = { ...book, ...bookFields }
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
    env: (name) => ({ VERCEL_AI_GATEWAY_API_KEY: 'test', ...env })[name],
    $app: {
      findFirstRecordByFilter() {},
      findRecordById: () => ({ get: (name) => record[name] }),
      findRecordsByFilter: () => [],
    },
    resolve(name) {
      return require('../pb_hooks/pages/_private/' + name + '.js')
    },
    require(name) {
      if (name !== '@pocketpages/ai') return require(name)
      return {
        createAiClient: () => ({
          vercelAiGateway(input) {
            calls.push(input)
            return results.shift() || { ok: true, json: choice }
          },
        }),
      }
    },
    dbg() {},
    warn() {},
    error() {},
  })
  return { response, calls }
}

test('Audio recommendations use only catalog fields and current options, with cache and cooldown', () => {
  const { calls, response } = recommend({
    description: '<p>' + description + '</p>',
    metadata_json: '개인 자료',
  })
  assert.deepEqual(response, {
    status: 200,
    ok: true,
    voice: choice.voice,
    style: choice.style,
    reason: '잔잔한 여운에 어울리는 부드러운 남성 음색과 ‘담담한 문학 낭독’을 추천해요.',
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].model, 'alibaba/qwen3.7-flash')
  assert.equal(calls[0].reasoning_effort, 'none')
  assert.equal(calls[0].tools[0].type, 'vercel:perplexity_search')
  assert.match(calls[0].tools[0].config.query, /^테스트 책 저자 /)
  assert.equal(calls[0].tool_choice, 'required')
  const { voices, styles, moods, ...input } = JSON.parse(calls[0].input)
  assert.ok(moods.includes(choice.mood))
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

test('낭독 추천 전용 모델을 우선하고 미지정 시 기존 공통 모델 설정을 유지한다', () => {
  const env = { BOOKLOG_RECOMMENDATION_TEXT_MODEL: 'alibaba/qwen3.5-flash' }
  const legacy = recommend({ env })
  assert.equal(legacy.calls[0].model, env.BOOKLOG_RECOMMENDATION_TEXT_MODEL)
  assert.equal(legacy.calls[0].reasoning_effort, 'none')
  store.clear()
  const dedicated = recommend({ env: { ...env, BOOKLOG_AUDIO_RECOMMENDATION_MODEL: 'alibaba/qwen3.7-flash' } })
  assert.equal(dedicated.calls[0].model, 'alibaba/qwen3.7-flash')
})

test('Audio recommendations accept Kore with suspense and Fenrir with dialogue', () => {
  for (const selection of [
    { voice: 'Kore', style: 'suspense', mood: '서늘한 긴장감' },
    { voice: 'Fenrir', style: 'dialogue', mood: '빠른 전개' },
  ]) {
    store.clear()
    const { response } = recommend({}, { ok: true, json: selection })
    assert.equal(response.voice, selection.voice)
    assert.equal(response.style, selection.style)
  }
})

test('Search failures fall back once to a sufficient description, never to the title alone', () => {
  const offline = { ok: false, statusCode: 503 }
  const fallback = recommend({}, offline)
  assert.equal(fallback.response.ok, true)
  assert.equal(fallback.calls.length, 2)
  assert.equal(fallback.calls[0].tool_choice, 'required')
  assert.equal(fallback.calls[1].tools, undefined)
  assert.equal(fallback.calls[1].tool_choice, undefined)
  assert.equal(fallback.calls[1].input, fallback.calls[0].input)
  store.clear()
  const short = recommend({ description: '' }, offline)
  assert.equal(short.calls.length, 1)
  assert.equal(short.calls[0].tool_choice, 'required')
  assert.equal(short.response.ok, false)
  store.clear()
  const anonymous = recommend({ author: '' })
  assert.equal(anonymous.response.ok, true)
  assert.equal(anonymous.calls[0].tools, undefined)
})

test('A reason revealing the narrator is hidden without losing the recommended settings', () => {
  const { response } = recommend({}, { ok: true, json: { ...choice, why: '1인칭 화자의 감정을 살립니다.' } })
  assert.equal(response.voice, choice.voice)
  assert.equal(response.style, choice.style)
  assert.doesNotMatch(response.reason, /1인칭|화자/)
  assert.match(response.reason, /부드러운 남성.*담담한 문학 낭독/)
})

test('Unidentified books, unsupported settings, invalid reasons and Gateway failures never return a selection', () => {
  assert.equal(recommend({ description: '', author: '' }).calls.length, 0)
  for (const invalid of [
    { voice: 'unknown' },
    { style: 'null' },
    { voice: null, style: null },
    { mood: null },
    { mood: '1인칭 화자와 사건의 결말' },
  ]) {
    store.clear()
    const { response, calls } = recommend({}, { ok: true, json: { ...choice, ...invalid } })
    assert.equal(calls.length, 1)
    assert.equal(response.ok, false)
    assert.equal(response.voice, undefined)
    assert.equal(response.style, undefined)
  }
  for (const statusCode of [401, 402, 403, 429]) {
    store.clear()
    const failed = recommend({}, { ok: false, statusCode })
    assert.equal(failed.response.status, 502)
    assert.equal(failed.calls.length, 1)
  }
})
