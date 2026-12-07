import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import vm from 'node:vm'

function emptyChunkCountsDb() {
  return { newQuery: () => ({ bind: () => ({ one() {} }) }) }
}

const serviceRoot = fileURLToPath(new URL('../', import.meta.url))
const require = createRequire(new URL('../package.json', import.meta.url))
const aiSource = readFileSync(new URL('../../../packages/ai/index.js', import.meta.url), 'utf8')
const routeSource = readFileSync(new URL('../pb_hooks/pages/api/books/audio-chunk.ejs', import.meta.url), 'utf8')
  .replace('<script server>', '')
  .replace('</script>', '')

function createAi(response) {
  const requests = []
  const context = {
    module: { exports: {} },
    process: { env: { GEMINI_APIKEY: 'test-key' } },
    $http: {
      send(options) {
        requests.push(options)
        return response
      },
    },
    sleep() {
      throw new Error('Unexpected retry')
    },
  }
  vm.runInNewContext(aiSource, context)
  return { client: context.module.exports.createAiClient(), requests }
}

test('Gemini speech uses the configured key, separate styling, and WAV response', () => {
  const { client, requests } = createAi({
    statusCode: 200,
    json: {
      steps: [{ type: 'model_output', content: [{ type: 'audio', data: 'UklGRg==', mime_type: 'audio/wav' }] }],
    },
  })
  const result = client.geminiSpeech({ model: 'gemini-3.8-flash-tts', input: '원문 그대로.', style: '차분하게' })
  assert.equal(result.ok, true)
  assert.equal(result.audio.mimeType, 'audio/wav')
  assert.equal(requests[0].headers['x-goog-api-key'], 'test-key')
  assert.match(requests[0].url, /\/v1beta\/interactions$/)
  const payload = JSON.parse(requests[0].body)
  assert.equal(payload.input[0].content[0].text, '원문 그대로.')
  assert.equal(payload.input[0].content[0].annotations[0].style, '차분하게')
  assert.equal(payload.response_format.mime_type, 'audio/wav')
  client.geminiSpeech({ model: 'gemini-3.8-flash-lite-tts', input: '원문', mimeType: 'audio/mp3' })
  assert.deepEqual(JSON.parse(requests[1].body).response_format, { type: 'audio', mime_type: 'audio/mp3' })
})

test('Gemini quota errors are returned without a second call or fallback model', () => {
  const { client, requests } = createAi({ statusCode: 429, json: { error: { message: 'Quota exceeded' } } })
  const result = client.geminiSpeech({ model: 'gemini-3.8-flash-tts', input: '테스트' })
  assert.equal(result.ok, false)
  assert.equal(result.statusCode, 429)
  assert.equal(result.audio, null)
  assert.equal(requests.length, 1)
})

test('A successful HTTP response without audio is not a successful speech result', () => {
  const { client } = createAi({ statusCode: 200, json: { steps: [] } })
  assert.equal(client.geminiSpeech({ model: 'gemini-3.8-flash-tts', input: '테스트' }).ok, false)
})

test('Whole-book extraction keeps spine order and preserves each chapter text exactly once', () => {
  const { zipSync, strToU8 } = require('fflate')
  const context = { module: { exports: {} }, require, __hooks: serviceRoot + 'pb_hooks' }
  vm.runInNewContext(
    readFileSync(new URL('../pb_hooks/pages/_private/epub-reading-metrics.js', import.meta.url), 'utf8'),
    context
  )
  const paragraph = '오디오북 문장을 자연스럽게 읽습니다. '.repeat(400).trim()
  const bytes = zipSync({
    'META-INF/container.xml': strToU8(
      '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>'
    ),
    'OPS/book.opf': strToU8(
      '<package><manifest><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/><item id="two" href="two.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/><itemref idref="two"/></spine></package>'
    ),
    'OPS/one.xhtml': strToU8('<html><body><p>다른 챕터</p></body></html>'),
    'OPS/two.xhtml': strToU8(
      '<html><body><blockquote><p>' + paragraph + '</p></blockquote><script>실행 금지</script></body></html>'
    ),
  })
  const book = JSON.parse(JSON.stringify(context.module.exports.buildAudioBookFromBytes(bytes)))
  assert.deepEqual(
    book.map((section) => section.sectionIndex),
    [0, 1]
  )
  assert.deepEqual(book[0].chunks, ['다른 챕터'])
  const chunks = book[1].chunks
  assert.ok(chunks.length > 1)
  assert.ok(chunks.every((text) => text.length <= 3000))
  assert.equal(chunks.join(' ').replace(/\s+/g, ' '), paragraph)
})

function runRoute({
  authenticated = true,
  method = 'GET',
  owned = true,
  ready = true,
  split = false,
  query = {},
} = {}) {
  let result
  const queries = []
  const lookups = []
  const context = {
    request: {
      method,
      auth: authenticated ? { get: () => 'owner' } : null,
      url: { query: { bookId: 'book', fileId: 'file', sectionIndex: '2', chunkIndex: '1', ...query } },
    },
    response: {
      header() {},
      json(status, body) {
        result = { status, body }
      },
    },
    dbg() {},
    error() {},
    $app: {},
    env: () => '',
    resolve: () => ({
      findAuthorizedFile(app, userId, bookId, fileId) {
        queries.push({ userId, bookId, fileId })
        if (!owned) throw new Error('Not found')
      },
      getFileSettings: () => ({ configHash: 'settings' }),
      findChunk(app, fileId, configHash, sectionIndex, chunkIndex) {
        lookups.push({ fileId, configHash, sectionIndex, chunkIndex })
        return ready ? { id: 'chunk' } : null
      },
      countSectionChunks: () => 3,
      readSectionOrder: () => [1, 2, 4],
      findChunkParts: (app, chunk) => (split ? [] : [chunk]),
      sectionTimeline: () => [60, 60, 60],
      chunkView: (chunk, parts, bookId, chunkCount, order, timeline) => ({
        chunkId: chunk.id,
        parts: parts.length,
        chunkCount,
        order,
        timeline,
      }),
    }),
  }
  vm.runInNewContext('(function () {' + routeSource + '\n})()', context)
  return { result, queries, lookups }
}

function loadGenerationService() {
  const context = { module: { exports: {} } }
  vm.runInNewContext(
    readFileSync(new URL('../pb_hooks/pages/_private/book-audio-generation-service.js', import.meta.url), 'utf8'),
    context
  )
  return context.module.exports
}

function mp3Bytes({ frames, header, frameLength, id3 = true, trailer = true }) {
  const parts = []
  if (id3) parts.push(Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 20]), Buffer.alloc(20))
  for (let index = 0; index < frames; index += 1) {
    const frame = Buffer.alloc(frameLength)
    Buffer.from(header).copy(frame)
    parts.push(frame)
  }
  if (trailer) parts.push(Buffer.concat([Buffer.from('TAG'), Buffer.alloc(125)]))
  return Buffer.concat(parts)
}

test('Generated MP3 duration is calculated from frames for MPEG-1 and MPEG-2 streams', () => {
  const service = loadGenerationService()
  const mpeg1 = mp3Bytes({ frames: 100, header: [0xff, 0xfb, 0x90, 0x00], frameLength: 417 })
  const decoded = service.decodeMp3(mpeg1.toString('base64'), 'audio/mp3; rate=24000; channels=1')
  assert.ok(Buffer.from(decoded.bytes).equals(mpeg1))
  assert.ok(Math.abs(decoded.durationSeconds - (100 * 1152) / 44100) < 1e-9)
  const mpeg2 = mp3Bytes({ frames: 50, header: [0xff, 0xf3, 0xc4, 0x00], frameLength: 384, id3: false, trailer: false })
  const second = service.decodeMp3(mpeg2.toString('base64'), 'audio/mpeg')
  assert.ok(Math.abs(second.durationSeconds - (50 * 576) / 24000) < 1e-9)
})

function generateWithProviderResult(providerResult, overrides = {}) {
  const fields = {
    status: 'generating',
    generation_started_at: 'claim',
    attempt_count: 0,
    model: 'm',
    input_text: '본문',
    split_path: '',
    section_index: 3,
    chunk_index: 2,
    ...overrides,
  }
  const record = { get: (name) => fields[name], set: (name, value) => (fields[name] = value) }
  const created = []
  const app = {
    findRecordById: () => record,
    runInTransaction: (fn) =>
      fn({
        findRecordById: () => record,
        findCollectionByNameOrId: () => 'book_audio_chunks',
        save(saved) {
          if (saved !== record) created.push(saved.fields)
        },
      }),
  }
  const context = {
    module: { exports: {} },
    require: () => ({ createAiClient: () => ({ geminiSpeech: () => providerResult }) }),
    $security: { sha256: (text) => 'hash:' + text.length },
    $filesystem: { fileFromBytes: () => 'audio-file' },
    Record: function () {
      this.fields = {}
      this.get = (name) => this.fields[name]
      this.set = (name, value) => (this.fields[name] = value)
    },
  }
  vm.runInNewContext(
    readFileSync(new URL('../pb_hooks/pages/_private/book-audio-generation-service.js', import.meta.url), 'utf8'),
    context
  )
  const result = context.module.exports.generateClaimedChunk(app, 'key', 'chunk', 'claim')
  return { result, fields, created, maxAttempts: context.module.exports.MAX_ATTEMPTS }
}

const policyBlock = {
  ok: false,
  statusCode: 400,
  errorMessage: 'Request blocked for an unspecified policy reason. Please modify your input and retry.',
}

function longNarration(sentences) {
  return Array.from({ length: sentences }, (_, index) => '문장 ' + index + '번은 차분하게 이어지는 본문입니다.').join(
    ' '
  )
}

test('A chunk is halved at the sentence boundary nearest the middle and short text is not split', () => {
  const service = loadGenerationService()
  const text = longNarration(60)
  const [first, second] = service.splitInHalf(text)
  assert.equal(first + ' ' + second, text)
  assert.match(first, /입니다\.$/)
  assert.ok(Math.abs(first.length - second.length) < 40)
  const paragraphs = longNarration(20) + '\n\n' + longNarration(25)
  assert.equal(service.splitInHalf(paragraphs)[0], longNarration(20))
  const minimum = longNarration(13)
  assert.ok(minimum.length >= 300 && minimum.length < 330)
  assert.equal(service.splitInHalf(minimum).join(' '), minimum)
  assert.equal(service.splitInHalf(longNarration(12)), null)
  assert.equal(service.splitInHalf('가'.repeat(400)), null, 'text without boundaries is not cut mid-word')
  assert.equal(service.splitInHalf(longNarration(4), 80).join(' '), longNarration(4))
  assert.equal(service.splitInHalf(longNarration(3), 80), null)
})

test('A chunk blocked once is replaced by two ordered parts and short chunks keep retrying', () => {
  const text = longNarration(60)
  const split = generateWithProviderResult(policyBlock, { input_text: text })
  assert.equal(split.result.blocked, true)
  assert.equal(split.result.split, true)
  assert.equal(split.fields.status, 'split')
  assert.equal(split.fields.attempt_count, 1)
  assert.deepEqual(
    split.created.map((part) => [part.split_path, part.status, part.section_index, part.chunk_index]),
    [
      ['0', 'queued', 3, 2],
      ['1', 'queued', 3, 2],
    ]
  )
  assert.equal(split.created[0].input_text + ' ' + split.created[1].input_text, text)
  const nested = generateWithProviderResult(policyBlock, { attempt_count: 1, input_text: text, split_path: '1' })
  assert.deepEqual(
    nested.created.map((part) => part.split_path),
    ['10', '11']
  )
  const retried = generateWithProviderResult(policyBlock, { attempt_count: 3, input_text: text })
  assert.equal(retried.fields.status, 'split', 'a chunk reset by restart is split on its next block')
  const short = generateWithProviderResult(policyBlock, { input_text: longNarration(12) })
  assert.equal(short.fields.status, 'failed')
  assert.equal(short.created.length, 0)
  assert.equal(short.fields.attempt_count, 1, 'a short blocked part is retried once later')
  const shortAgain = generateWithProviderResult(policyBlock, { attempt_count: 1, input_text: longNarration(12) })
  assert.equal(shortAgain.fields.status, 'failed')
  assert.equal(shortAgain.fields.attempt_count, 5, 'a second block ends retries to save the daily quota')
  assert.match(shortAgain.fields.error_message, /^Gemini 정책 필터에 반복 차단되어 이 부분은 기기 음성으로 읽습니다/)
  const other = generateWithProviderResult(
    { ok: false, statusCode: 500, errorMessage: 'Internal' },
    { attempt_count: 1, input_text: text }
  )
  assert.equal(other.fields.status, 'failed', 'only policy blocks are split')
})

test('Job progress is shown by audio length, with chunk counts as a secondary line', () => {
  const context = {
    module: { exports: {} },
    __hooks: '',
    require: (name) => (name.startsWith('@') ? { dateutil: {} } : { toMs: () => NaN }),
    Date,
  }
  vm.runInNewContext(
    readFileSync(new URL('../pb_hooks/pages/_private/book-audio-job-service.js', import.meta.url), 'utf8'),
    context
  )
  const service = context.module.exports
  assert.equal(service.formatAudioDuration(20), '1분 미만')
  assert.equal(service.formatAudioDuration(12 * 60), '12분')
  assert.equal(service.formatAudioDuration(4 * 3600), '4시간')
  assert.equal(service.formatAudioDuration(4 * 3600 + 50 * 60), '4시간 50분')
  const job = {
    fields: { status: 'running', total_chunks: 106, ready_chunks: 3, failed_chunks: 4, next_run_at: '' },
    get(name) {
      return this.fields[name] ?? ''
    },
  }
  const timed = service.jobView(job, {
    readySeconds: 4 * 3600 + 50 * 60,
    totalSeconds: 7 * 3600 + 40 * 60,
    deviceSeconds: 90,
  })
  assert.equal(timed.statusLabel, '생성 중 · 4시간 50분 / 약 7시간 40분 (63%)')
  assert.equal(timed.chunkLabel, '3 / 106 구간 · 실패 4 · 기기 음성 약 2분')
  assert.equal(timed.percent, 63, 'the progress bar follows audio length, not chunk count')
  const untimed = service.jobView(job)
  assert.equal(untimed.statusLabel, '생성 중 · 2% (3 / 106 구간) · 실패 4')
  assert.equal(untimed.chunkLabel, '')
})

test('Restarting a job retries ordinary failures but not parts that policy blocks repeatedly', () => {
  const record = (fields) => ({
    fields: { ...fields },
    get(name) {
      return this.fields[name] ?? ''
    },
    set(name, value) {
      this.fields[name] = value
    },
  })
  const blockedPath = '/pages/_private/book-audio-generation-service.js'
  const context = {
    module: { exports: {} },
    __hooks: '',
    $security: { sha256: (text) => text },
    $dbx: { hashExp: () => ({}), not: () => ({}), exp: () => ({}), like: () => ({ match: () => ({}) }) },
    DynamicModel: function (fields) {
      Object.assign(this, fields)
    },
    Date,
  }
  const load = (file) => {
    const sandbox = { ...context, module: { exports: {} } }
    vm.runInNewContext(readFileSync(new URL('../pb_hooks' + file, import.meta.url), 'utf8'), sandbox)
    return sandbox.module.exports
  }
  context.require = (name) => (name === blockedPath ? load(blockedPath) : name.startsWith('@') ? { dateutil: {} } : {})
  const service = load('/pages/_private/book-audio-job-service.js')
  const blocked = record({
    section_index: 0,
    chunk_index: 0,
    split_path: '',
    text_hash: '첫 구간',
    status: 'failed',
    attempt_count: 5,
    error_message: 'Gemini 정책 필터에 반복 차단되어 이 부분은 기기 음성으로 읽습니다. reason',
  })
  const ordinary = record({
    section_index: 0,
    chunk_index: 1,
    split_path: '',
    text_hash: '둘째 구간',
    status: 'failed',
    attempt_count: 5,
    error_message: 'Gemini 음성 생성에 실패했습니다.',
  })
  const job = record({ file_id: 'file', config_hash: 'hash', status: 'running', total_chunks: 0 })
  const tx = {
    findRecordById: () => job,
    findRecordsByFilter: () => [blocked, ordinary],
    findCollectionByNameOrId: () => ({}),
    db: emptyChunkCountsDb,
    save() {},
    delete() {},
  }
  service.planJob({ runInTransaction: (fn) => fn(tx) }, 'job', [{ sectionIndex: 0, chunks: ['첫 구간', '둘째 구간'] }])
  assert.equal(ordinary.fields.attempt_count, 0, 'ordinary failures are retried after a restart')
  assert.equal(blocked.fields.attempt_count, 5, 'repeatedly blocked parts keep reading with the device voice')
})

test('Regenerating a repeatedly blocked part splits it down to 80 chars, while other parts are simply remade', () => {
  const record = (fields) => ({
    fields: { ...fields },
    get(name) {
      return this.fields[name] ?? ''
    },
    set(name, value) {
      this.fields[name] = value
    },
  })
  const generationPath = '/pages/_private/book-audio-generation-service.js'
  const created = []
  const context = {
    module: { exports: {} },
    __hooks: '',
    $security: { sha256: (text) => text },
    $dbx: { hashExp: () => ({}), not: () => ({}), exp: () => ({}), like: () => ({ match: () => ({}) }) },
    DynamicModel: function (fields) {
      Object.assign(this, fields)
    },
    Record: function () {
      const part = record({})
      created.push(part)
      return part
    },
    Date,
  }
  const load = (file) => {
    const sandbox = { ...context, module: { exports: {} } }
    vm.runInNewContext(readFileSync(new URL('../pb_hooks' + file, import.meta.url), 'utf8'), sandbox)
    return sandbox.module.exports
  }
  context.require = (name) =>
    name === generationPath ? load(generationPath) : name.startsWith('@') ? { dateutil: {} } : {}
  const service = load('/pages/_private/book-audio-job-service.js')
  const exhausted = 'Gemini 정책 필터에 반복 차단되어 이 부분은 기기 음성으로 읽습니다. reason'
  const chunk = (id, fields) =>
    record({
      id,
      file_id: 'file',
      config_hash: 'hash',
      section_index: 2,
      chunk_index: 5,
      split_path: '1',
      regenerate_requested: true,
      ...fields,
    })
  const chunks = {
    blocked: chunk('blocked', {
      status: 'failed',
      attempt_count: 5,
      error_message: exhausted,
      input_text: longNarration(4),
    }),
    tiny: chunk('tiny', { status: 'failed', attempt_count: 5, error_message: exhausted, input_text: longNarration(3) }),
    ready: chunk('ready', { status: 'ready', audio_file: 'a.mp3', input_text: longNarration(4) }),
    reviewed: chunk('reviewed', {
      status: 'ready',
      audio_file: 'b.mp3',
      duration_seconds: 280,
      error_message: '음성이 원문보다 짧게 생성됐습니다(초당 7.1자). 내용이 빠졌는지 들어 보고 필요하면 재생성해 주세요.',
      input_text: longNarration(20),
    }),
    shortReviewed: chunk('shortReviewed', {
      status: 'ready',
      audio_file: 'c.mp3',
      error_message: '음성이 원문보다 길게 생성됐습니다(초당 3.4자). 같은 부분을 반복했는지 들어 보고 필요하면 재생성해 주세요.',
      input_text: longNarration(12),
    }),
  }
  const job = record({ file_id: 'file', config_hash: 'hash', status: 'running', total_chunks: 3 })
  const app = {
    findRecordsByFilter: (collection, filter) =>
      filter.startsWith('regenerate') ? Object.values(chunks) : filter.includes('section_index') ? [] : [job],
    findRecordById: (collection, id) => chunks[id],
    findCollectionByNameOrId: () => ({}),
    runInTransaction: (fn) => fn(app),
    db: emptyChunkCountsDb,
    save() {},
    delete() {},
  }
  assert.equal(service.applyRegenerateRequests(app, Date.now()), 5)
  assert.equal(chunks.blocked.fields.status, 'split')
  assert.equal(chunks.blocked.fields.regenerate_requested, false)
  assert.deepEqual(
    created.slice(0, 2).map((part) => [
      part.fields.split_path,
      part.fields.status,
      part.fields.section_index,
      part.fields.chunk_index,
    ]),
    [
      ['10', 'queued', 2, 5],
      ['11', 'queued', 2, 5],
    ]
  )
  assert.equal(
    created
      .slice(0, 2)
      .map((part) => part.fields.input_text)
      .join(' '),
    longNarration(4)
  )
  assert.equal(chunks.reviewed.fields.status, 'split', 'audio left with a length note is remade as two parts')
  assert.equal(chunks.reviewed.fields.audio_file, '')
  assert.equal(chunks.reviewed.fields.duration_seconds, 0)
  assert.equal(chunks.reviewed.fields.regenerate_requested, false)
  assert.equal(
    created
      .slice(2)
      .map((part) => part.fields.input_text)
      .join(' '),
    longNarration(20)
  )
  assert.equal(chunks.shortReviewed.fields.status, 'queued', 'a noted part under 300 chars is remade as is')
  assert.equal(chunks.shortReviewed.fields.audio_file, '')
  assert.equal(chunks.tiny.fields.status, 'queued', 'a part under 80 chars is sent again as is')
  assert.equal(chunks.tiny.fields.attempt_count, 0)
  assert.equal(chunks.ready.fields.status, 'queued', 'a part that was not blocked is remade without splitting')
  assert.equal(chunks.ready.fields.audio_file, '')
})

test('Audio much shorter than its text is regenerated once and then split into two parts', () => {
  // MPEG-1 44.1kHz 프레임 하나는 1152/44100초입니다.
  const audioFor = (seconds) => ({
    ok: true,
    audio: {
      data: mp3Bytes({
        frames: Math.round((seconds * 44100) / 1152),
        header: [0xff, 0xfb, 0x90, 0x00],
        frameLength: 417,
        id3: false,
        trailer: false,
      }).toString('base64'),
      mimeType: 'audio/mp3',
    },
  })
  const text = longNarration(60)
  const letters = text.replace(/\s+/g, '').length
  const skipped = generateWithProviderResult(audioFor(letters / 8), { input_text: text })
  assert.equal(skipped.result.ok, false)
  assert.equal(skipped.fields.status, 'failed')
  assert.equal(skipped.fields.attempt_count, 1)
  assert.match(skipped.fields.error_message, /짧게 생성되어\(초당 8\.\d자\) 다시 만듭니다/)
  const split = generateWithProviderResult(audioFor(letters / 8), { input_text: text, attempt_count: 1 })
  assert.equal(split.result.ok, false)
  assert.equal(split.result.split, true)
  assert.equal(split.fields.status, 'split')
  assert.equal(split.fields.attempt_count, 2)
  assert.match(split.fields.error_message, /짧게 생성되어\(초당 8\.\d자\) 조각 2개로 나눠 다시 만듭니다/)
  assert.deepEqual(
    split.created.map((part) => [part.split_path, part.status, part.section_index, part.chunk_index]),
    [
      ['0', 'queued', 3, 2],
      ['1', 'queued', 3, 2],
    ]
  )
  assert.equal(split.created.map((part) => part.input_text).join(' '), text)
  const unsplittable = longNarration(12)
  const kept = generateWithProviderResult(audioFor(unsplittable.replace(/\s+/g, '').length / 8), {
    input_text: unsplittable,
    attempt_count: 1,
  })
  assert.ok(unsplittable.length >= 250 && unsplittable.length < 300)
  assert.equal(kept.result.ok, true)
  assert.equal(kept.fields.status, 'ready')
  assert.match(kept.fields.error_message, /짧게 생성됐습니다.*재생성해 주세요/)
  assert.equal(kept.created.length, 0, 'a part under 300 chars is saved with a note instead of split again')
  const normal = generateWithProviderResult(audioFor(letters / 5), { input_text: text })
  assert.deepEqual([normal.fields.status, normal.fields.error_message], ['ready', ''])
  const shortText = generateWithProviderResult(audioFor(20), { input_text: '가'.repeat(200) })
  assert.equal(shortText.fields.status, 'ready', 'very short text is not checked')
  const titleOnly = generateWithProviderResult(audioFor(2.7), { input_text: '가'.repeat(200) })
  assert.equal(titleOnly.fields.status, 'failed', 'short text read as a title alone is regenerated')
  assert.match(titleOnly.fields.error_message, /짧게 생성되어\(초당 74\.\d자\) 다시 만듭니다/)
  const titleOnlyAgain = generateWithProviderResult(audioFor(2.7), { input_text: '가'.repeat(200), attempt_count: 1 })
  assert.equal(titleOnlyAgain.fields.status, 'ready')
  assert.match(titleOnlyAgain.fields.error_message, /짧게 생성됐습니다.*재생성해 주세요/)
  const english = 'Paperback edition, New American Library, New York, 1984. '.repeat(8)
  const englishLetters = english.replace(/\s+/g, '').length
  const englishRead = generateWithProviderResult(audioFor(englishLetters / 9), { input_text: english })
  assert.deepEqual(
    [englishRead.fields.status, englishRead.fields.error_message],
    ['ready', ''],
    'English read at its normal pace is not mistaken for skipped Korean narration'
  )
  const englishEmpty = generateWithProviderResult(audioFor(englishLetters / 40), { input_text: english })
  assert.equal(englishEmpty.fields.status, 'failed', 'English audio that is nearly empty is still caught')
})

test('Audio much longer than its text is regenerated once and then split into two parts', () => {
  const audioFor = (seconds) => ({
    ok: true,
    audio: {
      data: mp3Bytes({
        frames: Math.round((seconds * 44100) / 1152),
        header: [0xff, 0xfb, 0x90, 0x00],
        frameLength: 417,
        id3: false,
        trailer: false,
      }).toString('base64'),
      mimeType: 'audio/mp3',
    },
  })
  const text = longNarration(60)
  const letters = text.replace(/\s+/g, '').length
  const repeated = generateWithProviderResult(audioFor(letters / 2.8), { input_text: text })
  assert.equal(repeated.result.ok, false)
  assert.equal(repeated.fields.status, 'failed')
  assert.equal(repeated.fields.attempt_count, 1)
  assert.match(repeated.fields.error_message, /길게 생성되어\(초당 2\.\d자\) 다시 만듭니다/)
  const split = generateWithProviderResult(audioFor(letters / 2.8), { input_text: text, attempt_count: 1 })
  assert.equal(split.result.split, true)
  assert.equal(split.fields.status, 'split')
  assert.match(split.fields.error_message, /길게 생성되어\(초당 2\.\d자\) 조각 2개로 나눠 다시 만듭니다/)
  assert.equal(split.created.length, 2)
  const unsplittable = longNarration(12)
  const kept = generateWithProviderResult(audioFor(unsplittable.replace(/\s+/g, '').length / 2.8), {
    input_text: unsplittable,
    attempt_count: 1,
  })
  assert.equal(kept.fields.status, 'ready')
  assert.match(kept.fields.error_message, /길게 생성됐습니다.*반복했는지.*재생성해 주세요/)
  const slow = generateWithProviderResult(audioFor(letters / 3.8), { input_text: text })
  assert.deepEqual([slow.fields.status, slow.fields.error_message], ['ready', ''], 'slow but normal narration passes')
  const pausedTitle = generateWithProviderResult(audioFor(120), { input_text: '가'.repeat(200) })
  assert.equal(pausedTitle.fields.status, 'ready', 'very short text is not checked')
})

test('Reclaiming a chunk interrupted by a restart counts an attempt and stops after the limit', () => {
  const service = loadGenerationService()
  const chunkWith = (fields) => ({ fields, get: (name) => fields[name], set: (name, value) => (fields[name] = value) })
  const txApp = { save() {} }
  const fresh = chunkWith({ status: 'queued', attempt_count: 0 })
  assert.ok(service.claimChunk(txApp, fresh))
  assert.equal(fresh.fields.attempt_count, 0, 'a normal claim is not an attempt')
  const interrupted = chunkWith({ status: 'generating', attempt_count: 1 })
  assert.ok(service.claimChunk(txApp, interrupted))
  assert.deepEqual([interrupted.fields.status, interrupted.fields.attempt_count], ['generating', 2])
  const crashing = chunkWith({ status: 'generating', attempt_count: 4 })
  assert.equal(service.claimChunk(txApp, crashing), '')
  assert.deepEqual([crashing.fields.status, crashing.fields.attempt_count], ['failed', 5])
})

test('Gemini policy blocks are retried later for that chunk only and keep the provider reason', () => {
  const blocked = generateWithProviderResult({
    ok: false,
    statusCode: 400,
    errorMessage: 'Request blocked for an unspecified policy reason. Please modify your input and retry.',
    responseJson: {
      error: {
        code: 400,
        status: 'INVALID_ARGUMENT',
        message: 'Request blocked for an unspecified policy reason.',
        details: [{ reason: 'POLICY_BLOCK' }],
      },
    },
  })
  assert.equal(blocked.result.blocked, true)
  assert.deepEqual(JSON.parse(blocked.result.detail), {
    code: 400,
    status: 'INVALID_ARGUMENT',
    message: 'Request blocked for an unspecified policy reason.',
    details: [{ reason: 'POLICY_BLOCK' }],
  })
  assert.equal(blocked.maxAttempts, 5)
  assert.equal(blocked.fields.status, 'failed')
  assert.equal(blocked.fields.attempt_count, 1)
  assert.match(blocked.fields.error_message, /정책 필터.*Request blocked/)
  assert.ok(Date.parse(blocked.fields.next_retry_at) > Date.now())
  const invalid = generateWithProviderResult({ ok: false, statusCode: 400, errorMessage: 'Invalid voice name' })
  assert.equal(invalid.result.blocked, false)
  const quota = generateWithProviderResult({ ok: false, statusCode: 429, errorMessage: 'Rate limit exceeded' })
  assert.equal(quota.result.statusCode, 429)
  assert.equal(quota.fields.attempt_count, 0)
})

test('Generated audio is rejected unless it is a valid MP3', () => {
  const service = loadGenerationService()
  const mpeg1 = mp3Bytes({ frames: 2, header: [0xff, 0xfb, 0x90, 0x00], frameLength: 417 }).toString('base64')
  assert.throws(() => service.decodeMp3(mpeg1, 'audio/wav'), /MP3 음성을 받지 못했습니다/)
  assert.throws(() => service.decodeMp3(Buffer.alloc(400).toString('base64'), 'audio/mp3'), /MP3/)
  assert.throws(() => service.decodeMp3('not base64!', 'audio/mp3'))
})

test('Audio chunk lookup requires authentication and GET', () => {
  assert.equal(runRoute({ authenticated: false }).result.status, 401)
  assert.equal(runRoute({ method: 'POST' }).result.status, 405)
})

test('Audio chunk lookup rejects unowned files before reading audio records', () => {
  const { result, queries, lookups } = runRoute({ owned: false })
  assert.equal(result.status, 404)
  assert.equal(queries[0].userId, 'owner')
  assert.equal(lookups.length, 0)
})

test('Audio chunk lookup rejects missing or invalid chapter positions', () => {
  assert.equal(runRoute({ query: { sectionIndex: '-1' } }).result.status, 400)
  assert.equal(runRoute({ query: { chunkIndex: '0.5' } }).result.status, 400)
  assert.equal(runRoute({ query: { chunkIndex: '' } }).result.status, 400)
})

test('Audio chunk lookup only returns generated audio and never generates it', () => {
  const found = runRoute()
  assert.equal(found.result.status, 200)
  assert.deepEqual(found.lookups[0], { fileId: 'file', configHash: 'settings', sectionIndex: 2, chunkIndex: 1 })
  assert.equal(found.result.body.chunkCount, 3)
  assert.equal(JSON.stringify(found.result.body.order), '[1,2,4]')
  const missing = runRoute({ ready: false })
  assert.equal(missing.result.status, 404)
  assert.equal(missing.result.body.reason, 'not-ready')
  assert.match(missing.result.body.message, /찾지 못했습니다/)
  assert.equal(runRoute({ split: true }).result.status, 404, 'a split chunk without parts is not playable')
})

test('A page without narration points to the next chapter that has narration', () => {
  const image = runRoute({ query: { sectionIndex: '3', chunkIndex: '0' } })
  assert.equal(image.result.status, 404)
  assert.equal(image.result.body.reason, 'no-text')
  assert.equal(image.result.body.nextSectionIndex, 4)
  assert.equal(image.lookups.length, 0, 'no chunk lookup for a page without narration')
  const end = runRoute({ query: { sectionIndex: '9', chunkIndex: '0' } })
  assert.equal(end.result.body.nextSectionIndex, -1)
  assert.match(end.result.body.message, /뒤로는 낭독할 본문이 없습니다/)
})

test('Chunk views number the chapter among chapters with narration and link its neighbours', () => {
  const context = {
    module: { exports: {} },
    require: () => ({}),
    __hooks: '',
    $security: { sha256: () => 'hash' },
  }
  vm.runInNewContext(
    readFileSync(new URL('../pb_hooks/pages/_private/book-audio-data.js', import.meta.url), 'utf8'),
    context
  )
  const fields = {
    id: 'c',
    config_hash: 'h',
    section_index: 7,
    file_id: 'f',
    status: 'ready',
    input_text: '본문',
    duration_seconds: 3,
  }
  const chunk = { get: (name) => fields[name] }
  const view = context.module.exports.chunkView(chunk, [chunk], 'book', 1, [1, 5, 7, 9], [3])
  assert.deepEqual(
    [view.chapterNumber, view.chapterTotal, view.previousSectionIndex, view.nextSectionIndex],
    [3, 4, 5, 9]
  )
  const last = context.module.exports.chunkView(chunk, [chunk], 'book', 1, [7], [3])
  assert.deepEqual([last.chapterNumber, last.previousSectionIndex, last.nextSectionIndex], [1, -1, -1])
})

function createPlayerHarness(fetchAudio, options = {}) {
  const values = options.storage || new Map()
  const listeners = { window: {}, document: {}, audio: {} }
  function bind(target, event, callback) {
    ;(listeners[target][event] ||= []).push(callback)
  }
  const diagnosticButton = { disabled: false }
  const diagnosticToggle = { textContent: '기록 시작', setAttribute() {} }
  const diagnosticStatus = { hidden: true, textContent: '' }
  const diagnosticField = {
    hidden: true,
    value: '',
    focus() {},
    select() {
      this.selected = true
    },
  }
  const cachedAudio = new Map()
  const requests = []
  const server = options.server || { progress: null, downloads: 0, chunkCount: 1, failSaves: false }
  const audio = {
    addEventListener: (event, callback) => bind('audio', event, callback),
    currentTime: 0,
    duration: 60,
    source: '',
    get src() {
      return this.source
    },
    set src(value) {
      this.source = value
      this.currentTime = 0
    },
    playbackRate: 1,
    paused: true,
    play() {
      this.paused = false
      this.onloadedmetadata?.()
      this.onplay?.()
      return Promise.resolve()
    },
    pause() {
      this.paused = true
      this.onpause?.()
    },
    removeAttribute() {
      this.src = ''
    },
    getAttribute: (name) => (name === 'data-book-title' ? '테스트 책' : null),
    load() {
      this.currentTime = 0
    },
  }
  const state = { readAloudRate: '1', cloudAudioBusy: false, cloudAudioActive: false, cloudAudioMessage: '' }
  const positionChunk = options.positionChunk ?? -1
  const positionSeconds = options.positionSeconds ?? 0
  const context = {
    window: {
      booklogReaderConfig: {
        readerCacheKey: 'user:hash',
        bookId: 'book',
        bookFileId: 'file',
      },
      speechSynthesis: options.speech,
      SpeechSynthesisUtterance: function (text) {
        this.text = text
      },
      MediaMetadata: options.mediaSession
        ? function (metadata) {
            Object.assign(this, metadata)
          }
        : undefined,
      location: { origin: 'http://localhost' },
      addEventListener: (event, callback) => bind('window', event, callback),
      caches: {
        open: async () => ({
          match: async (key) => (options.matchCache ? options.matchCache(key) : cachedAudio.get(key)?.clone()),
          put: async (key, response) => cachedAudio.set(key, response),
          keys: async () => [...cachedAudio.keys()],
          delete: async (key) => cachedAudio.delete(key),
        }),
      },
    },
    document: {
      visibilityState: 'visible',
      addEventListener: (event, callback) => bind('document', event, callback),
      getElementById: (id) => {
        if (id === 'reader-cloud-audio') return audio
        if (!options.diagnostics) return null
        return (
          {
            'reader-audio-diagnostics-copy': diagnosticButton,
            'reader-audio-diagnostics-toggle': diagnosticToggle,
            'reader-audio-diagnostics-status': diagnosticStatus,
            'reader-audio-diagnostics-text': diagnosticField,
          }[id] || null
        )
      },
    },
    navigator: {
      mediaSession: options.mediaSession,
      clipboard: options.clipboard,
      onLine: true,
      userAgent: 'Test Android',
    },
    localStorage: {
      get length() {
        return values.size
      },
      key: (index) => [...values.keys()][index] ?? null,
      getItem: (key) => values.get(key) || null,
      setItem: (key, value) => {
        if (options.storageFailure) throw new Error('QuotaExceededError')
        values.set(key, value)
      },
      removeItem: (key) => values.delete(key),
    },
    fetch: async (url, options = {}) => {
      if (url.startsWith('/api/books/audio-progress')) {
        if (options.method === 'POST') {
          if (server.failSaves) return new Response(JSON.stringify({ ok: false, message: 'offline' }), { status: 503 })
          if (server.rejectSaves) {
            server.rejected = (server.rejected || 0) + 1
            return new Response(JSON.stringify({ ok: false, message: 'invalid' }), { status: 400 })
          }
          const form = options.body
          const parts = String(form.get('chunkId')).split('-')
          server.progress = {
            sectionIndex: Number(parts[1]),
            chunkIndex: Number(parts[2]),
            seconds: Number(form.get('seconds')),
            isCompleted: form.get('isCompleted') === 'true',
          }
          server.saves = (server.saves || []).concat([
            parts[1] + ':' + parts[2] + ':' + form.get('isCompleted') + ':' + form.get('restart'),
          ])
          return new Response(JSON.stringify({ ok: true }))
        }
        const progress = server.progress ? { ...server.progress } : null
        if (
          progress
          && !progress.isCompleted
          && progress.seconds >= 60
          && progress.chunkIndex + 1 < server.chunkCount
        ) {
          progress.chunkIndex += 1
          progress.seconds = 0
        }
        return new Response(JSON.stringify({ ok: true, configHash: 'settings', progress }))
      }
      if (url.startsWith('/api/books/audio-position')) {
        const position = new URL(url, 'http://localhost').searchParams
        server.positionQueries = (server.positionQueries || []).concat([
          position.get('sectionIndex') + ':' + position.get('anchor'),
        ])
        return new Response(JSON.stringify({ ok: true, chunkIndex: positionChunk, seconds: positionSeconds }))
      }
      if (url.startsWith('/xapi/books/audio-file')) {
        server.downloads += 1
        return new Response(new Blob(['RIFF'], { type: 'audio/wav' }))
      }
      const lookup = new URL(url, 'http://localhost').searchParams
      const index = Number(lookup.get('chunkIndex'))
      const section = Number(lookup.get('sectionIndex'))
      requests.push(index)
      const response = await fetchAudio(index, options.signal, section)
      if (!response.ok) return response
      const result = await response.json()
      server.chunkCount = result.chunkCount
      const audioUrl = '/xapi/books/audio-file?chunkId=chunk-' + section + '-' + index
      return new Response(
        JSON.stringify({
          ...result,
          chunkId: 'chunk-' + section + '-' + index,
          configHash: 'settings',
          timeline: result.timeline || Array.from({ length: result.chunkCount }, () => 60),
          parts:
            result.parts
            || (result.fallbackText
              ? [{ audioUrl: '', fallbackText: result.fallbackText, durationSeconds: 0 }]
              : [{ audioUrl, fallbackText: '', durationSeconds: 60 }]),
        })
      )
    },
    URL,
    Response,
    Blob,
    FormData,
    AbortController,
    DOMException,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    atob,
    ...(options.Date ? { Date: options.Date } : {}),
  }
  vm.runInNewContext(
    readFileSync(new URL('../pb_hooks/pages/assets/booklog-audio.js', import.meta.url), 'utf8'),
    context
  )
  if (options.diagnostics && options.recording !== false) context.window.booklogAudio.toggleDiagnostics()
  return {
    logic: context.window.booklogAudio,
    state,
    audio,
    values,
    requests,
    server,
    document: context.document,
    diagnosticButton,
    diagnosticStatus,
    diagnosticField,
    emit: (target, event, details = {}) => (listeners[target][event] || []).forEach((callback) => callback(details)),
  }
}

const audioResponse = (count = 1) =>
  new Response(
    JSON.stringify({
      ok: true,
      chunkCount: count,
      audio: { data: 'UklGRg==', mimeType: 'audio/wav' },
    }),
    { headers: { 'Content-Type': 'application/json' } }
  )

async function flushPlayback() {
  for (let index = 0; index < 15; index += 1) await new Promise((resolve) => setImmediate(resolve))
}

test('Admin audio diagnostics retain transitions, hidden playback and lifecycle events across reloads', async () => {
  const player = createPlayerHarness(() => audioResponse(2), { diagnostics: true })
  player.logic.start(player.state, 0)
  await flushPlayback()
  player.audio.currentTime = 42
  player.document.visibilityState = 'hidden'
  player.emit('window', 'visibilitychange')
  player.emit('audio', 'waiting')
  player.emit('document', 'freeze')
  player.emit('document', 'resume')
  player.document.visibilityState = 'visible'
  player.emit('window', 'visibilitychange')
  player.audio.onended()
  await flushPlayback()
  const report = JSON.parse(player.logic.exportDiagnostics())
  const hidden = report.events.find((entry) => entry.event === 'visibilitychange' && entry.visibility === 'hidden')
  assert.equal(hidden.seconds, 42)
  assert.equal(hidden.audioId, 'chunk-0-0')
  for (const event of [
    'chunk-request',
    'audio-downloaded',
    'play',
    'waiting',
    'freeze',
    'resume',
    'ended',
    'part-transition',
  ]) {
    assert.ok(
      report.events.some((entry) => entry.event === event),
      event
    )
  }
  assert.ok(report.events.some((entry) => entry.event === 'play' && entry.chunk === 1))
  assert.equal(report.userAgent, 'Test Android')
  assert.doesNotMatch(JSON.stringify(report), /fallbackText|input_text|audioUrl|user:hash/)
  const reloaded = createPlayerHarness(() => audioResponse(), { diagnostics: true, storage: player.values })
  assert.ok(JSON.parse(reloaded.logic.exportDiagnostics()).events.some((entry) => entry.event === 'freeze'))
  assert.ok(JSON.parse(reloaded.logic.exportDiagnostics()).events.some((entry) => entry.event === 'page-init'))
  for (let index = 0; index < 1050; index += 1) reloaded.emit('window', 'online')
  assert.equal(JSON.parse(reloaded.logic.exportDiagnostics()).events.length, 1000)
  player.logic.stop()
})

test('Diagnostic clipboard supports direct copying and a selectable fallback on phones', async () => {
  let copied = ''
  const player = createPlayerHarness(() => audioResponse(), {
    diagnostics: true,
    clipboard: {
      writeText: async (text) => {
        copied = text
      },
    },
  })
  player.logic.copyDiagnostics(player.diagnosticButton)
  await flushPlayback()
  assert.equal(JSON.parse(copied).version, 1)
  assert.equal(player.diagnosticButton.disabled, false)
  assert.equal(player.diagnosticField.hidden, true)
  assert.match(player.diagnosticStatus.textContent, /복사했습니다/)
  for (const clipboard of [
    undefined,
    {
      writeText: async () => {
        throw new Error('NotAllowedError')
      },
    },
  ]) {
    const blocked = createPlayerHarness(() => audioResponse(), { diagnostics: true, clipboard })
    blocked.logic.copyDiagnostics(blocked.diagnosticButton)
    await flushPlayback()
    assert.equal(blocked.diagnosticButton.disabled, false)
    assert.equal(blocked.diagnosticField.hidden, false)
    assert.equal(blocked.diagnosticField.selected, true)
    assert.ok(JSON.parse(blocked.diagnosticField.value).events.length)
    assert.match(blocked.diagnosticStatus.textContent, /길게 눌러/)
  }
})

test('Diagnostics do not affect playback when storage fails and stay off without the admin control', async () => {
  const reader = createPlayerHarness(() => audioResponse())
  reader.logic.start(reader.state, 0)
  await flushPlayback()
  assert.equal(reader.state.cloudAudioActive, true)
  assert.equal(JSON.parse(reader.logic.exportDiagnostics()).events.length, 0)
  assert.equal(reader.values.has('booklog-audio-diagnostics:user:hash'), false)
  reader.logic.stop()
  const admin = createPlayerHarness(() => audioResponse(), { diagnostics: true, storageFailure: true })
  admin.logic.start(admin.state, 0)
  await flushPlayback()
  assert.equal(admin.state.cloudAudioActive, true)
  const report = JSON.parse(admin.logic.exportDiagnostics())
  assert.equal(report.storageAvailable, false)
  assert.ok(report.events.some((entry) => entry.event === 'play'))
  admin.logic.stop()
})

test('Diagnostic history expires, is limited across books, and recording stays off until requested', async () => {
  const storage = new Map()
  function saved(at) {
    return JSON.stringify([{ at: new Date(at).toISOString(), event: 'play' }])
  }
  for (let index = 0; index < 4; index += 1) {
    storage.set('booklog-audio-diagnostics:user:book' + index, saved(Date.now() - index * 1000))
  }
  storage.set('booklog-audio-diagnostics:user:expired', saved(Date.now() - 8 * 86400000))
  storage.set('booklog-audio-diagnostics:other:book', saved(Date.now() - 8 * 86400000))
  storage.set('unrelated-setting', 'keep')
  const player = createPlayerHarness(() => audioResponse(), { diagnostics: true, recording: false, storage })
  assert.equal(JSON.parse(player.logic.exportDiagnostics()).events.length, 0)
  assert.equal(storage.has('booklog-audio-diagnostics:user:expired'), false)
  assert.equal(storage.has('booklog-audio-diagnostics:other:book'), true)
  player.logic.start(player.state, 0)
  await flushPlayback()
  assert.equal(JSON.parse(player.logic.exportDiagnostics()).events.length, 0)
  player.logic.toggleDiagnostics()
  const keys = [...storage.keys()].filter((key) => key.startsWith('booklog-audio-diagnostics:user:'))
  assert.equal(keys.length, 3)
  assert.ok(keys.includes('booklog-audio-diagnostics:user:hash'))
  player.logic.toggleDiagnostics()
  const stopped = JSON.parse(player.logic.exportDiagnostics())
  assert.equal(stopped.recording, false)
  player.emit('window', 'online')
  assert.equal(JSON.parse(player.logic.exportDiagnostics()).events.length, stopped.events.length)
  player.logic.clearDiagnostics()
  assert.equal(storage.has('booklog-audio-diagnostics:user:hash'), false)
  assert.equal(JSON.parse(player.logic.exportDiagnostics()).events.length, 0)
  assert.equal(player.state.cloudAudioActive, true)
  assert.equal(storage.get('unrelated-setting'), 'keep')
  player.logic.stop()
})

test('Replay uses browser audio cache and restores server progress without downloading audio again', async () => {
  const { logic, state, audio, requests, server } = createPlayerHarness(() => audioResponse())
  logic.start(state, 0)
  await flushPlayback()
  assert.equal(state.cloudAudioActive, true)
  audio.currentTime = 12
  logic.stop()
  logic.start(state, 0)
  await flushPlayback()
  audio.onloadedmetadata()
  assert.equal(audio.currentTime, 12)
  assert.deepEqual(requests, [0, 0])
  assert.equal(server.downloads, 1)
  logic.stop()
})

test('Playback stops at a chunk that is not generated yet and resumes there later', async () => {
  let notGenerated = true
  const { logic, state, audio, requests } = createPlayerHarness((index) => {
    if (index === 1 && notGenerated)
      return new Response(JSON.stringify({ ok: false, message: '아직 생성되지 않았습니다.' }), { status: 404 })
    return audioResponse(2)
  })
  logic.start(state, 0)
  await flushPlayback()
  audio.currentTime = 60
  audio.onended()
  await flushPlayback()
  assert.equal(state.cloudAudioActive, false)
  assert.equal(state.cloudAudioMessage, '아직 생성되지 않았습니다.')
  notGenerated = false
  logic.start(state, 0)
  await flushPlayback()
  assert.deepEqual(requests, [0, 1, 1, 1])
  assert.match(state.cloudAudioDetail, /2 \/ 2/)
  logic.stop()
})

test('Stopping during a chunk lookup never starts late audio playback', async () => {
  let complete
  const { logic, state, audio } = createPlayerHarness(
    () =>
      new Promise((resolve) => {
        complete = resolve
      })
  )
  logic.start(state, 0)
  await flushPlayback()
  logic.stop()
  complete(audioResponse())
  await flushPlayback()
  assert.equal(state.cloudAudioActive, false)
  assert.equal(state.cloudAudioBusy, false)
  assert.equal(audio.src, '')
})

function audioChunksForHtml(html) {
  const { zipSync, strToU8 } = require('fflate')
  const context = { module: { exports: {} }, require, __hooks: serviceRoot + 'pb_hooks' }
  vm.runInNewContext(
    readFileSync(new URL('../pb_hooks/pages/_private/epub-reading-metrics.js', import.meta.url), 'utf8'),
    context
  )
  const epub = zipSync({
    'META-INF/container.xml': strToU8('<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>'),
    'book.opf': strToU8(
      '<package><manifest><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="chapter"/></spine></package>'
    ),
    'chapter.xhtml': strToU8('<html><body>' + html + '</body></html>'),
  })
  return context.module.exports.buildAudioBookFromBytes(epub)[0].chunks
}

function audioSectionsForFiles(files) {
  const { zipSync, strToU8 } = require('fflate')
  const context = { module: { exports: {} }, require, __hooks: serviceRoot + 'pb_hooks' }
  vm.runInNewContext(
    readFileSync(new URL('../pb_hooks/pages/_private/epub-reading-metrics.js', import.meta.url), 'utf8'),
    context
  )
  const names = Object.keys(files)
  const entries = {
    'META-INF/container.xml': strToU8('<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>'),
    'book.opf': strToU8(
      '<package><manifest>'
        + names
          .map((name, index) => '<item id="i' + index + '" href="' + name + '" media-type="application/xhtml+xml"/>')
          .join('')
        + '</manifest><spine>'
        + names.map((_name, index) => '<itemref idref="i' + index + '"/>').join('')
        + '</spine></package>'
    ),
  }
  names.forEach((name) => {
    entries[name] = strToU8(files[name])
  })
  return JSON.parse(JSON.stringify(context.module.exports.buildAudioBookFromBytes(zipSync(entries))))
}

test('Footnote number links are not narrated, while unit exponents, glosses and ordinary links are', () => {
  const [text] = audioChunksForHtml(
    '<p>바로 자리 문제다.<sup><a href="notes.xhtml#n1">1</a></sup> 다음 문장이다.<a href="notes.xhtml#n2"><sup>[2]</sup></a>'
      + ' 별표 주석도 있다.<a href="#n3">*</a> 면적은 약 140 km<sup>2</sup>이고 마이오카인<sup>myokine</sup>이 나온다.'
      + ' <a href="#figure">그림 3</a>을 보라.</p>'
  )
  assert.equal(
    text,
    '바로 자리 문제다. 다음 문장이다. 별표 주석도 있다. 면적은 약 140 km2이고 마이오카인myokine이 나온다. 그림 3을 보라.'
  )
})

test('Copyright pages are skipped by file name, EPUB semantics, or ISBN with publishing terms', () => {
  const sections = audioSectionsForFiles({
    'chapter.xhtml': '<html><body><p>본문입니다. ISBN이라는 단어가 나와도 본문은 남습니다.</p></body></html>',
    'copyright.xhtml': '<html><body><p>판권 페이지</p></body></html>',
    'semantic.xhtml':
      '<html xmlns:epub="http://www.idpf.org/2007/ops"><body epub:type="backmatter copyright-page"><p>저작권</p></body></html>',
    'last.xhtml':
      '<html><body><p>책 제목</p><p>1판 1쇄 발행 2016년</p><p>발행인 홍길동</p><p>ISBN 979-11-87119-84-5</p></body></html>',
  })
  assert.deepEqual(
    sections.map((section) => section.sectionIndex),
    [0]
  )
  assert.match(sections[0].chunks[0], /ISBN이라는 단어/)
})

test('Explicit copyright blocks are skipped without dropping body text in the same XHTML', () => {
  const sections = audioSectionsForFiles({
    'chapter.xhtml':
      '<html xmlns:epub="http://www.idpf.org/2007/ops"><body><p>첫 문단입니다.</p>'
      + '<section epub:type="frontmatter copyright-page"><div><p>All rights reserved.</p></div></section>'
      + '<aside epub:type="colophon"><p>발행 정보</p></aside><div epub:type="imprint"><p>인쇄 정보</p></div>'
      + '<section epub:type="custom:copyright-page"><p>마지막 문단입니다.</p></section></body></html>',
  })
  assert.deepEqual(sections, [{ sectionIndex: 0, chunks: ['첫 문단입니다.\n\n마지막 문단입니다.'] }])
})

test('Cover links, tables of contents, notes, references, and English rights pages are not narrated', () => {
  const skipped = {
    'cover.xhtml': '<html><body><p><a href="#">처음으로</a></p></body></html>',
    'start.xhtml': '<html><body><p>책의 시작</p></body></html>',
    'toc.xhtml': '<html><body><p>차<br/>례</p><p></p><p>1장 시작</p><p>2장 끝</p></body></html>',
    'en_copy.xhtml': '<html><body><p>ORIGINAL TITLE</p><p>ⓒAuthor 2016</p></body></html>',
    'kcr.xhtml': '<html><body><p>THE TITLE</p><p>Copyright ⓒ 2025 by Author All rights reserved.</p></body></html>',
    'rights.xhtml': '<html><body><p>판권</p><p>제목 1판 1쇄 발행 2019년</p></body></html>',
    'notes.xhtml': '<html><body><p>주</p><p>머리말 1 이 용어는 대화에서 나왔다.</p></body></html>',
    'ref.xhtml': '<html><body><p>참고 문헌</p><p>저자, 책 제목, 2020</p></body></html>',
    'pictures.xhtml': '<html><body><p>PICTURE ACKNOWLEDGEMENTS</p><p>[1] Agency</p></body></html>',
    'decorated.xhtml': '<html><body><p>/ 참고문헌 /</p><p>• Allais, M. 1979.</p></body></html>',
    'sources.xhtml': '<html><body><p>출처</p><p>• Abouchakra, Rabih. Future Prospects. 2016.</p></body></html>',
    'bookinfo.xhtml':
      '<html><body><p>이 전자책은 대한민국 저작권법의 보호를 받는 저작물입니다. 허락 없이 가공할 수 없습니다.</p></body></html>',
    'start2.xhtml':
      '<html><body><p>ORIGINAL TITLE</p><p>Copyright © 2022 by Author</p><p>Korean edition published by arrangement with Agency.</p></body></html>',
    'endnotes.xhtml':
      '<html><body><p><img src="note-title.png"/></p><p>프롤로그</p>'
      + [1, 2, 3, 4, 5, 6]
        .map((n) => '<p><a href="chapter.xhtml#ref' + n + '" id="note' + n + '">' + n + '.</a> 참고한 책 ' + n + '</p>')
        .join('')
      + '</body></html>',
  }
  const kept = {
    'author.xhtml': '<html><body><p>지은이 소개</p><p>작가는 1988년에 태어났다.</p></body></html>',
    'chapter.xhtml':
      '<html><body><p>차례대로 줄을 섰다. 주석을 달 필요는 없었다.</p>'
      + [1, 2, 3, 4, 5, 6]
        .map(
          (n) => '<p>문장 ' + n + '에는 주석 번호<a href="endnotes.xhtml#note' + n + '">' + n + '</a>가 붙어 있다.</p>'
        )
        .join('')
      + '</body></html>',
    'thanks.xhtml': '<html><body><p>감사의 글</p><p>도와준 모든 분께 감사드립니다.</p></body></html>',
    'rumor.xhtml': '<html><body><p>출처를 알 수 없는 소문이 돌았다.</p><p>마을 사람들은 불안해했다.</p></body></html>',
  }
  const sections = audioSectionsForFiles({ ...skipped, ...kept })
  const names = Object.keys({ ...skipped, ...kept })
  assert.deepEqual(
    sections.map((section) => names[section.sectionIndex]),
    Object.keys(kept)
  )
})

test('Long text without spaces is cut at the chunk limit instead of failing the whole book', () => {
  const text = 'あ'.repeat(7000)
  const [section] = audioSectionsForFiles({ 'jp.xhtml': '<html><body><p>' + text + '</p></body></html>' })
  assert.deepEqual(
    section.chunks.map((chunk) => chunk.length),
    [3000, 3000, 1000]
  )
})

test('A page that ends with endnotes keeps the narrative before the first note without the notes heading', () => {
  const summary =
    '요약 문단입니다. 이 논문은 불확실한 상황에서 판단을 내릴 때 개입하는 세 가지 어림짐작을 다룹니다. '.repeat(3)
  const [section] = audioSectionsForFiles({
    'appendix.xhtml':
      '<html><body><p>'
      + summary
      + '</p><p>/ 주 /</p>'
      + [1, 2, 3, 4, 5, 6]
        .map((n) => '<p><a href="paper.xhtml#ref' + n + '">' + n + '.</a> 참고 논문 ' + n + '</p>')
        .join('')
      + '</body></html>',
  })
  assert.equal(section.chunks.join(''), summary.trim())
})

test('Endnote trimming preserves short narrative, title with narrative, and ambiguous single paragraphs', () => {
  const notes = [1, 2, 3, 4, 5, 6]
    .map((n) => '<p><a href="paper.xhtml#ref' + n + '">' + n + '.</a> 참고 논문 ' + n + '</p>')
    .join('')
  const cases = [
    [
      '제목 없는 짧은 본문',
      '<p>이 논문은 불확실한 상황에서 내리는 판단을 다룬다.</p>',
      '이 논문은 불확실한 상황에서 내리는 판단을 다룬다.',
    ],
    ['제목과 짧은 본문', '<h1>요약</h1><p>판단에는 편향이 있다.</p>', '요약\n\n판단에는 편향이 있다.'],
    ['문단 제목과 본문', '<p>프롤로그</p><p>비가 왔다.</p>', '프롤로그\n\n비가 왔다.'],
    ['아주 짧은 문장', '<p>끝.</p>', '끝.'],
    ['문장부호 없는 본문', '<p>그는 돌아오지 않았다</p>', '그는 돌아오지 않았다'],
    ['제목 여부가 모호한 문단', '<p>작은 시작</p>', '작은 시작'],
    [
      '정상 위첨자와 주석 번호',
      '<p>면적은 2 km<sup>2</sup>다.<sup><a href="paper.xhtml#n1">1</a></sup></p>',
      '면적은 2 km2다.',
    ],
  ]
  for (const [label, html, expected] of cases) {
    assert.ok(expected.replace(/\s+/g, '').length < 100, label)
    const sections = audioSectionsForFiles({
      'appendix.xhtml': '<html><body>' + html + '<p>/ 주 /</p>' + notes + '</body></html>',
    })
    assert.equal(sections.length, 1, label)
    assert.equal(sections[0].chunks.join(''), expected, label)
  }
})

test('Endnote trimming excludes only explicit headings or unmistakable section titles left before notes', () => {
  const notes = [1, 2, 3, 4, 5, 6]
    .map((n) => '<p><a href="paper.xhtml#ref' + n + '">' + n + '.</a> 참고 논문 ' + n + '</p>')
    .join('')
  const cases = [
    '<h1>요약</h1>',
    '<h2><span>부록 논문</span></h2><h3>요약</h3>',
    '<p>프롤로그</p>',
    '<p><img src="note-title.png"/></p><p>프롤로그</p>',
    '<p><img src="note-title.png"/></p>',
    '',
  ]
  for (const html of cases) {
    // 파일명 제외 규칙에 기대지 않고 미주 앞의 제목만으로 판별해야 합니다.
    assert.deepEqual(
      audioSectionsForFiles({
        'appendix.xhtml': '<html><body>' + html + '<p>/ 주 /</p>' + notes + '</body></html>',
      }),
      [],
      html
    )
  }
})

test('Short chapters without trailing notes keep their text and ordinary superscripts', () => {
  const sections = audioSectionsForFiles({
    'short.xhtml': '<html><body><p>끝.</p></body></html>',
    'title.xhtml': '<html><body><h1>프롤로그</h1></body></html>',
    'paragraph.xhtml': '<html><body><p>작은 시작</p></body></html>',
    'units.xhtml': '<html><body><p>2 km<sup>2</sup>, 용어<sup>gloss</sup>.</p></body></html>',
  })
  assert.deepEqual(
    sections.map((section) => section.sectionIndex),
    [0, 1, 2, 3]
  )
  assert.deepEqual(
    sections.map((section) => section.chunks.join('')),
    ['끝.', '프롤로그', '작은 시작', '2 km2, 용어gloss.']
  )
})

test('Narration joins letter-spaced Latin titles and drops decorative bullets only', () => {
  const [section] = audioSectionsForFiles({
    'chapter.xhtml':
      '<html><body><p>Pㆍrㆍoㆍlㆍoㆍgㆍuㆍe</p><p>Tㆍhㆍaㆍnㆍkㆍs tㆍo</p><p>□ 내게 친절할 것</p><p>■ 가볍게 살 것</p>'
      + '<p>글ㆍ그림 김수현, 정신적ㆍ신체적 건강, A·B 테스트, 가격은 □ 안에 적기</p></body></html>',
  })
  const text = section.chunks.join(' ').replace(/\s+/g, ' ')
  assert.equal(
    text,
    'Prologue Thanks to 내게 친절할 것 가볍게 살 것 글ㆍ그림 김수현, 정신적ㆍ신체적 건강, AB 테스트, 가격은 □ 안에 적기'
  )
})

test('Narration replaces standalone centered scene markers with blank paragraphs', () => {
  const start = '<p>첫 장면.</p>'
  const middle = '<p>둘째 장면.</p>'
  const end = '<p class="center">∞는 무한대를 뜻합니다.</p><p>*단, 설명은 남깁니다.</p><p>2 * 3</p><p>∞</p><p>*</p>'
  const chunks = audioChunksForHtml(start + '<p class="center">∞</p>' + middle + "<p class='center'> * </p>" + end)
  assert.equal(chunks.join(''), audioChunksForHtml(start + '<p>&nbsp;</p>' + middle + '<p>&nbsp;</p>' + end).join(''))
  assert.match(chunks.join(''), /∞는 무한대를 뜻합니다\.\n+\*단, 설명은 남깁니다\.\n+2 \* 3\n+∞$/)
})

test('Narration drops paragraphs made only of decorative scene symbols but keeps other symbol lines', () => {
  const markers = ['★☆★', '☆★', '* * *', '**********', '＊', '◆ ◇', '● ○ ●']
  const kept = ['……', '=', '#', '•', '★ 별점 다섯 개', '2 * 3']
  const chunks = audioChunksForHtml(
    '<p>첫 장면.</p>' + markers.map((marker) => '<p>' + marker + '</p>').join('') + '<p>둘째 장면.</p>'
      + kept.map((line) => '<p>' + line + '</p>').join('')
  )
  assert.match(chunks.join(''), /^첫 장면\.\n{2,}둘째 장면\.\n+……\n+=\n+#\n+•\n+★ 별점 다섯 개\n+2 \* 3$/)
})

test('Narration keeps horizontal rules as boundaries without generating dashes', () => {
  const chunks = audioChunksForHtml('<p>첫 장면.</p><hr class="divider" /><p>둘째 장면 — 본문.</p>')
  assert.match(chunks.join(''), /^첫 장면\.\n{2,}둘째 장면 — 본문\.$/)
})

test('Narration omits navigation and hidden text without introducing list or quotation markers', () => {
  const chunks = audioChunksForHtml(
    '<nav>목차</nav><p hidden>숨긴 글</p><p aria-hidden="true">장식</p>'
      + '<h1>Booklog</h1><blockquote><p>인용문</p></blockquote><ul><li>첫 항목</li><li>둘째 항목</li></ul><p>부드\u00ad럽게&nbsp;읽기</p>'
  )
  const text = chunks.join(' ').replace(/\s+/g, ' ')
  assert.equal(text, 'Booklog 인용문 첫 항목 둘째 항목 부드럽게 읽기')
})

test('A shorter complete sentence is preserved instead of splitting the following sentence', () => {
  const firstSentence = '가'.repeat(300) + '.'
  const secondSentence = '낭독 단어 '.repeat(600).trim() + '.'
  const chunks = audioChunksForHtml('<p>' + firstSentence + ' ' + secondSentence + '</p>')
  assert.equal(chunks[0], firstSentence)
  assert.equal(chunks.join(' ').replace(/\s+/g, ' '), firstSentence + ' ' + secondSentence)
})

test('Manual playback after autoplay was blocked starts prefetch exactly once', async () => {
  const { logic, state, audio, requests } = createPlayerHarness(() => audioResponse(2))
  audio.play = () => Promise.reject(new DOMException('User gesture required', 'NotAllowedError'))
  logic.start(state, 0)
  await flushPlayback()
  assert.deepEqual(requests, [0])
  assert.match(state.cloudAudioMessage, /재생 버튼/)
  audio.onloadedmetadata()
  audio.onplay()
  await flushPlayback()
  audio.onpause()
  audio.onplay()
  await flushPlayback()
  assert.deepEqual(requests, [0, 1])
  assert.match(state.cloudAudioDetail, /1 \/ 2 구간/)
  logic.stop()
})

test('A stopped session does not download audio after a slow cache lookup finishes', async () => {
  let finishLookup
  const { logic, state, requests, server } = createPlayerHarness(() => audioResponse(), {
    matchCache: () =>
      new Promise((resolve) => {
        finishLookup = resolve
      }),
  })
  logic.start(state, 0)
  await flushPlayback()
  logic.stop()
  finishLookup(null)
  await flushPlayback()
  assert.deepEqual(requests, [0])
  assert.equal(server.downloads, 0)
  assert.equal(state.cloudAudioBusy, false)
})

test('Stopping before metadata loads preserves the saved listening position', async () => {
  const { logic, state, audio, server } = createPlayerHarness(() => audioResponse())
  logic.start(state, 0)
  await flushPlayback()
  audio.currentTime = 23
  logic.stop()
  audio.play = () => Promise.resolve()
  logic.start(state, 0)
  await flushPlayback()
  audio.ontimeupdate()
  logic.stop()
  await flushPlayback()
  assert.equal(server.progress.seconds, 23)
})

test('A late response from a stopped chapter never changes the new playback session', async () => {
  let finishOldChapter
  const { logic, state, requests } = createPlayerHarness((_index, _signal, section) => {
    if (section === 0)
      return new Promise((resolve) => {
        finishOldChapter = resolve
      })
    return audioResponse()
  })
  logic.start(state, 0)
  await flushPlayback()
  logic.start(state, 1)
  await flushPlayback()
  const playingDetail = state.cloudAudioDetail
  finishOldChapter(audioResponse(2))
  await flushPlayback()
  assert.equal(state.cloudAudioDetail, playingDetail)
  assert.equal(state.cloudAudioActive, true)
  assert.equal(requests.length, 2)
  logic.stop()
})

test('A fresh player restores the server chapter and playback time without browser storage', async () => {
  const first = createPlayerHarness(() => audioResponse())
  first.logic.start(first.state, 3, true)
  await flushPlayback()
  first.audio.currentTime = 17
  first.logic.stop()
  await flushPlayback()
  const second = createPlayerHarness(() => audioResponse(), { server: first.server })
  second.logic.start(second.state, 0)
  await flushPlayback()
  assert.equal(second.server.progress.sectionIndex, 3)
  assert.equal(second.audio.currentTime, 17)
  second.logic.stop()
})

test('A completed chapter remains completed until the user explicitly restarts it', async () => {
  const { logic, state, audio, server, requests } = createPlayerHarness(() => audioResponse())
  logic.start(state, 0)
  await flushPlayback()
  audio.currentTime = 60
  audio.onended()
  await flushPlayback()
  assert.equal(server.progress.isCompleted, true)
  logic.stop()
  logic.start(state, 0)
  await flushPlayback()
  assert.equal(requests.length, 1)
  assert.match(state.cloudAudioMessage, /모두 들었습니다/)
  logic.start(state, 0, true)
  await flushPlayback()
  assert.equal(server.progress.isCompleted, false)
  logic.stop()
})

const chapterResponse = (count, nextSectionIndex) =>
  new Response(JSON.stringify({ ok: true, chunkCount: count, nextSectionIndex }))

test('Finishing a chapter continues with the next chapter that has audio', async () => {
  const { logic, state, audio, requests, server } = createPlayerHarness((index, _signal, section) =>
    section === 1 ? chapterResponse(1, 4) : chapterResponse(2, -1)
  )
  logic.start(state, 1)
  await flushPlayback()
  audio.currentTime = 60
  audio.onended()
  await flushPlayback()
  assert.equal(state.cloudAudioActive, true)
  assert.match(state.cloudAudioDetail, /1 \/ 2 구간/)
  assert.deepEqual(requests, [0, 0, 1])
  assert.ok(server.saves.includes('1:0:true:false'))
  assert.ok(server.saves.includes('4:0:false:true'), 'first save of the next chapter overrides an old completion')
  audio.currentTime = 60
  audio.onended()
  await flushPlayback()
  audio.currentTime = 60
  audio.onended()
  await flushPlayback()
  assert.equal(state.cloudAudioActive, false)
  assert.match(state.cloudAudioMessage, /마지막 챕터까지 들었습니다/)
  assert.equal(state.cloudAudioSession, false, 'the start screen offers other starting points')
  logic.stop()
})

test('Resuming after a completed chapter starts the next chapter from the beginning', async () => {
  const server = {
    progress: { sectionIndex: 4, chunkIndex: 0, seconds: 0, isCompleted: false, startsNextSection: true },
    downloads: 0,
    chunkCount: 1,
    failSaves: false,
  }
  const { logic, state, server: result } = createPlayerHarness(() => chapterResponse(1, -1), { server })
  logic.start(state, 0)
  await flushPlayback()
  assert.equal(state.cloudAudioActive, true)
  assert.ok(result.saves.includes('4:0:false:true'))
  logic.stop()
})

test('Starting from the reading position plays the chunk that contains the visible sentence', async () => {
  const server = {
    progress: { sectionIndex: 9, chunkIndex: 3, seconds: 40, isCompleted: false },
    downloads: 0,
    chunkCount: 1,
    failSaves: false,
  }
  const {
    logic,
    state,
    requests,
    audio,
    server: result,
  } = createPlayerHarness(() => chapterResponse(4, -1), {
    server,
    positionChunk: 2,
    positionSeconds: 25,
  })
  logic.start(state, 5, true, '읽던 문장')
  await flushPlayback()
  assert.deepEqual(result.positionQueries, ['5:읽던 문장'])
  assert.equal(requests[0], 2)
  assert.equal(audio.currentTime, 25, 'playback starts at the visible sentence inside the chunk')
  assert.match(state.cloudAudioDetail, /3 \/ 4 구간/)
  assert.ok(result.saves.includes('5:2:false:true'), 'a previously completed chapter is reopened')
  logic.stop()
})

test('An unmatched reading position falls back to the chapter beginning with a notice', async () => {
  const { logic, state, requests } = createPlayerHarness(() => chapterResponse(2, -1))
  logic.start(state, 1, true, '찾을 수 없는 문장')
  await flushPlayback()
  assert.equal(requests[0], 0)
  assert.match(state.cloudAudioMessage, /챕터 처음부터 재생합니다/)
  logic.stop()
})

const splitParts = [
  { audioUrl: '/xapi/books/audio-file?chunkId=part-0', fallbackText: '', durationSeconds: 40 },
  { audioUrl: '', fallbackText: '차단된 문장입니다.', durationSeconds: 10 },
  { audioUrl: '/xapi/books/audio-file?chunkId=part-1', fallbackText: '', durationSeconds: 50 },
]

test('A split chunk plays its parts in order and saves one position across the parts', async () => {
  const speech = fakeSpeech()
  const { logic, state, audio, server } = createPlayerHarness(
    (index) =>
      new Response(
        JSON.stringify({ ok: true, chunkCount: 2, nextSectionIndex: -1, ...(index === 0 ? { parts: splitParts } : {}) })
      ),
    { speech }
  )
  logic.start(state, 0)
  await flushPlayback()
  assert.match(state.cloudAudioDetail, /1 \/ 2 구간 · 조각 1 \/ 3/)
  assert.equal(state.cloudAudioMessage, '')
  assert.equal(server.downloads, 3, 'both audio parts and the prefetched next chunk')
  audio.currentTime = 40
  audio.onended()
  await flushPlayback()
  assert.deepEqual(
    speech.spoken.map((item) => item.text),
    ['차단된 문장입니다.']
  )
  assert.match(state.cloudAudioDetail, /1 \/ 2 구간 · 조각 3 \/ 3/)
  audio.currentTime = 10
  logic.stop()
  await flushPlayback()
  assert.deepEqual(
    [server.progress.chunkIndex, server.progress.seconds],
    [0, 60],
    'the device voice part counts as its estimated length'
  )
})

test('Resuming inside a split chunk starts the part that contains the saved time', async () => {
  const parts = [splitParts[0], splitParts[2]]
  const { logic, state, audio } = createPlayerHarness(
    () => new Response(JSON.stringify({ ok: true, chunkCount: 2, nextSectionIndex: -1, parts })),
    { server: { progress: { sectionIndex: 0, chunkIndex: 0, seconds: 52 }, downloads: 0, chunkCount: 2 } }
  )
  logic.start(state, 0)
  await flushPlayback()
  assert.match(state.cloudAudioDetail, /조각 2 \/ 2/)
  assert.equal(audio.currentTime, 12)
  logic.stop()
})

test('The chapter progress bar spans every chunk and seeking moves to the chunk that holds the time', async () => {
  const { logic, state, audio, requests } = createPlayerHarness(() => chapterResponse(3, -1))
  logic.start(state, 0)
  await flushPlayback()
  assert.equal(state.cloudAudioDuration, 180)
  audio.currentTime = 20
  audio.ontimeupdate()
  assert.equal(state.cloudAudioPosition, 20)
  logic.seekTo(130)
  await flushPlayback()
  assert.ok(requests.includes(2), 'the chunk containing 130s is loaded')
  assert.equal(audio.currentTime, 10)
  assert.equal(state.cloudAudioPosition, 130)
  logic.seekBy(-15)
  await flushPlayback()
  assert.ok(requests.includes(1))
  assert.equal(audio.currentTime, 55)
  assert.equal(state.cloudAudioPosition, 115)
  const loads = requests.length
  logic.seekBy(3)
  assert.equal(requests.length, loads, 'seeking inside the playing chunk does not reload it')
  assert.equal(audio.currentTime, 58)
  assert.equal(logic.toggle(), true)
  assert.equal(state.cloudAudioActive, false)
  logic.toggle()
  assert.equal(state.cloudAudioActive, true)
  logic.stop()
  assert.equal(state.cloudAudioDuration, 0)
  assert.equal(logic.toggle(), false, 'without a session the caller starts playback')
})

test('Chapter buttons jump to the start of the previous or next chapter that has audio', async () => {
  const handlers = {}
  const mediaSession = { setActionHandler: (action, handler) => (handlers[action] = handler), setPositionState() {} }
  const chapters = { 2: [-1, 5], 5: [2, 9], 9: [5, -1] }
  const { logic, state, audio, server } = createPlayerHarness(
    (index, _signal, section) =>
      new Response(
        JSON.stringify({
          ok: true,
          chunkCount: 2,
          previousSectionIndex: chapters[section][0],
          nextSectionIndex: chapters[section][1],
        })
      ),
    { mediaSession }
  )
  logic.start(state, 5)
  await flushPlayback()
  assert.deepEqual([state.cloudAudioHasPrevious, state.cloudAudioHasNext], [true, true])
  audio.currentTime = 30
  logic.moveChapter(1)
  await flushPlayback()
  assert.match(state.cloudAudioDetail, /1 \/ 2 구간/)
  assert.equal(state.cloudAudioPosition, 0)
  assert.deepEqual([state.cloudAudioHasPrevious, state.cloudAudioHasNext], [true, false])
  assert.ok(server.saves.includes('9:0:false:true'), 'the new chapter is saved as a restart')
  logic.moveChapter(1)
  await flushPlayback()
  assert.equal(server.progress.sectionIndex, 9, 'there is no chapter after the last one')
  handlers.previoustrack()
  await flushPlayback()
  handlers.previoustrack()
  await flushPlayback()
  assert.equal(server.progress.sectionIndex, 2)
  assert.deepEqual([state.cloudAudioHasPrevious, state.cloudAudioHasNext], [false, true])
  logic.stop()
  assert.deepEqual([state.cloudAudioHasPrevious, state.cloudAudioHasNext], [false, false])
})

test('A dragged progress bar is not overwritten by playback updates until it is released', async () => {
  const { logic, state, audio } = createPlayerHarness(() => chapterResponse(2, -1))
  logic.start(state, 0)
  await flushPlayback()
  state.cloudAudioSeeking = true
  state.cloudAudioPosition = 90
  audio.currentTime = 5
  audio.ontimeupdate()
  assert.equal(state.cloudAudioPosition, 90)
  logic.stop()
})

test('Before playback the resume button shows where listening continues', async () => {
  const fresh = createPlayerHarness(() => chapterResponse(1, -1))
  fresh.logic.preview(fresh.state)
  await flushPlayback()
  assert.match(fresh.state.cloudAudioResumeLabel, /처음 듣는 책/)
  const saved = createPlayerHarness(() => chapterResponse(3, -1), {
    server: {
      progress: { sectionIndex: 0, chunkIndex: 1, seconds: 15, chapterSeconds: 75 },
      downloads: 0,
      chunkCount: 3,
    },
  })
  saved.logic.preview(saved.state)
  await flushPlayback()
  assert.equal(saved.state.cloudAudioResumeLabel, '1:15부터')
  saved.logic.start(saved.state, 0)
  await flushPlayback()
  assert.equal(saved.state.cloudAudioSession, true)
  saved.logic.stop()
  assert.equal(saved.state.cloudAudioSession, false)
})

test('Starting on a page without narration plays the next chapter and shows its chapter number', async () => {
  const sections = []
  const { logic, state, server } = createPlayerHarness((index, _signal, section) => {
    sections.push(section)
    if (section === 2) {
      return new Response(JSON.stringify({ ok: false, reason: 'no-text', nextSectionIndex: 5, message: '없음' }), {
        status: 404,
      })
    }
    return new Response(
      JSON.stringify({ ok: true, chunkCount: 2, nextSectionIndex: -1, chapterNumber: 3, chapterTotal: 16 })
    )
  })
  logic.start(state, 2, true)
  await flushPlayback()
  assert.deepEqual(sections.slice(0, 2), [2, 5])
  assert.equal(state.cloudAudioActive, true)
  assert.equal(state.cloudAudioChapterOrder, '3 / 16')
  assert.ok(
    server.saves.some((save) => save.startsWith('5:0:false:true')),
    'the moved chapter starts over'
  )
  logic.stop()
  assert.equal(state.cloudAudioChapterOrder, '')
})

test('A chapter that is not generated yet shows why playback stopped', async () => {
  const message = '이 챕터는 아직 AI 음성을 만들지 않았습니다. 지금 3 / 16번째 챕터를 만들고 있습니다.'
  const { logic, state } = createPlayerHarness(
    () => new Response(JSON.stringify({ ok: false, reason: 'not-ready', message }), { status: 404 })
  )
  logic.start(state, 8, true)
  await flushPlayback()
  assert.equal(state.cloudAudioMessage, message)
  assert.equal(state.cloudAudioSession, false, 'the start screen comes back with the reason')
  assert.equal(state.cloudAudioActive, false)
  logic.stop()
})

test('A part that is still being generated is read with the device voice and says so', async () => {
  const speech = fakeSpeech()
  const { logic, state } = createPlayerHarness(
    () =>
      new Response(
        JSON.stringify({
          ok: true,
          chunkCount: 1,
          nextSectionIndex: -1,
          parts: [{ audioUrl: '', fallbackText: '아직 만드는 중인 문장입니다.', pending: true, durationSeconds: 5 }],
        })
      ),
    { speech }
  )
  logic.start(state, 0)
  await flushPlayback()
  assert.deepEqual(
    speech.spoken.map((item) => item.text),
    ['아직 만드는 중인 문장입니다.']
  )
  logic.stop()
})

test('Device voice resumes at the sentence nearest the saved time and saves its estimated progress', async () => {
  const sentences = ['첫째 문장입니다.', '둘째 문장입니다.', '셋째 문장입니다.', '넷째 문장입니다.']
  const speech = fakeSpeech()
  speech.speak = (utterance) => speech.spoken.push({ text: utterance.text, utterance })
  const server = { progress: { sectionIndex: 0, chunkIndex: 0, seconds: 25 }, downloads: 0, chunkCount: 1 }
  const { logic, state } = createPlayerHarness(
    () =>
      new Response(
        JSON.stringify({
          ok: true,
          chunkCount: 1,
          nextSectionIndex: -1,
          parts: [{ audioUrl: '', fallbackText: sentences.join('\n'), pending: true, durationSeconds: 40 }],
        })
      ),
    { speech, server }
  )
  logic.start(state, 0)
  await flushPlayback()
  assert.equal(speech.spoken[0].text, '셋째 문장입니다.', 'the third sentence starts at 20s, just before 25s')
  assert.equal(state.cloudAudioPosition, 20)
  speech.spoken[0].utterance.onend()
  assert.equal(speech.spoken[1].text, '넷째 문장입니다.')
  assert.equal(state.cloudAudioPosition, 30)
  logic.stop()
  await flushPlayback()
  assert.equal(server.progress.seconds, 30, 'the estimated device-voice progress is saved')
})

test('Seeking forward in device voice moves past a sentence longer than the seek step', async () => {
  const speech = fakeSpeech()
  speech.speak = (utterance) => speech.spoken.push({ text: utterance.text, utterance })
  const { logic, state } = createPlayerHarness(
    () =>
      new Response(
        JSON.stringify({
          ok: true,
          chunkCount: 1,
          nextSectionIndex: -1,
          timeline: [40],
          parts: [
            { audioUrl: '', fallbackText: '첫째 문장입니다.\n둘째 문장입니다.', pending: true, durationSeconds: 40 },
          ],
        })
      ),
    { speech }
  )
  logic.start(state, 0)
  await flushPlayback()
  assert.equal(speech.spoken[0].text, '첫째 문장입니다.')
  logic.seekBy(15)
  await flushPlayback()
  assert.equal(speech.spoken.at(-1).text, '둘째 문장입니다.', 'a 20s sentence is not restarted by a 15s seek')
  assert.equal(state.cloudAudioPosition, 20)
  logic.stop()
})

test('Starting from the reading position in device voice begins at the visible sentence, not the line before', async () => {
  const speech = fakeSpeech()
  speech.speak = (utterance) => speech.spoken.push({ text: utterance.text, utterance })
  const lines = ['앞 문단은 화면 위쪽 이전 페이지에 있습니다.', '화면 첫 문장입니다. 이어지는 문장입니다.']
  const { logic, state } = createPlayerHarness(
    () =>
      new Response(
        JSON.stringify({
          ok: true,
          chunkCount: 1,
          nextSectionIndex: -1,
          parts: [{ audioUrl: '', fallbackText: lines.join('\n'), pending: true, durationSeconds: 40 }],
        })
      ),
    { speech, positionChunk: 0, positionSeconds: 15 }
  )
  logic.start(state, 0, true, '이어지는 문장입니다. 다음 문단')
  await flushPlayback()
  assert.equal(
    speech.spoken[0].text,
    '이어지는 문장입니다.',
    'the sentence is found in the text instead of the estimated time'
  )
  logic.stop()
})

test('A dropped connection between chunks is retried before playback gives up', async () => {
  let failures = 2
  const { logic, state, requests } = createPlayerHarness(() => {
    if (requests.length === 2 && failures > 0) {
      failures -= 1
      throw new TypeError('Failed to fetch')
    }
    return chapterResponse(2, -1)
  })
  logic.start(state, 0)
  await flushPlayback()
  const original = globalThis.setTimeout
  logic.seekTo(70)
  await new Promise((resolve) => original(resolve, 6500))
  await flushPlayback()
  assert.equal(state.cloudAudioSession, true, 'playback continues after the connection returns')
  assert.match(state.cloudAudioDetail, /2 \/ 2 구간/)
  logic.stop()
})

test('Starting from an excluded page explains that the next narrated chapter plays', async () => {
  const { logic, state } = createPlayerHarness((index, _signal, section) =>
    section === 3
      ? new Response(JSON.stringify({ ok: false, reason: 'no-text', nextSectionIndex: 5 }), { status: 404 })
      : chapterResponse(1, -1)
  )
  logic.start(state, 3, true, '판권 페이지의 문장입니다')
  await flushPlayback()
  assert.match(state.cloudAudioMessage, /다음 본문 챕터부터 재생합니다/)
  logic.stop()
})

test('The AI voice listening position counts letters without spaces so blank lines do not run ahead', async () => {
  const first = '가'.repeat(50) + '.'
  const second = '나'.repeat(50) + '.'
  const text = first + '\n'.repeat(60) + second
  const { logic, state, audio } = createPlayerHarness(
    () =>
      new Response(
        JSON.stringify({
          ok: true,
          chunkCount: 1,
          nextSectionIndex: -1,
          parts: [{ audioUrl: '/xapi/books/audio-file?chunkId=p', fallbackText: '', text, durationSeconds: 100 }],
        })
      )
  )
  logic.start(state, 0)
  await flushPlayback()
  audio.currentTime = 45
  assert.equal(logic.currentAnchor().text, first, 'at 45% of the voice the first sentence is still being read')
  audio.currentTime = 55
  assert.equal(logic.currentAnchor().text, second)
  logic.stop()
})

test('The listening position in device voice is the sentence actually being spoken', async () => {
  const speech = fakeSpeech()
  speech.speak = (utterance) => speech.spoken.push({ text: utterance.text, utterance })
  const lines = [
    '짧은 첫 문단입니다.',
    '두 번째 문단은 조금 더 길게 써서 글자 수를 늘려 봅니다. 문장이 두 개입니다.',
    '세 번째.',
    '네 번째 문단도 길게 씁니다. 여기에도 문장이 여러 개 있습니다. 하나 더 있습니다.',
    '마지막 다섯 번째 문단입니다.',
  ]
  const { logic, state } = createPlayerHarness(
    () =>
      new Response(
        JSON.stringify({
          ok: true,
          chunkCount: 1,
          nextSectionIndex: -1,
          parts: [{ audioUrl: '', fallbackText: lines.join('\n'), pending: true, durationSeconds: 60 }],
        })
      ),
    { speech }
  )
  logic.start(state, 0)
  await flushPlayback()
  lines.forEach((line, index) => {
    assert.equal(logic.currentAnchor().text, line, 'the follow highlight matches the spoken paragraph')
    speech.spoken[index].utterance.onend()
  })
  logic.stop()
})

test('The sleep timer cycles through its options and stops playback when the time is up', async () => {
  let now = Date.now()
  class ClockDate extends Date {
    static now() {
      return now
    }
  }
  const { logic, state, audio, server } = createPlayerHarness(() => chapterResponse(2, -1), { Date: ClockDate })
  logic.start(state, 0)
  await flushPlayback()
  logic.cycleSleepTimer()
  assert.deepEqual([state.cloudAudioSleep, state.cloudAudioSleepLabel], ['15', '15분'])
  now += 6 * 60000
  audio.ontimeupdate()
  assert.equal(state.cloudAudioSleepLabel, '9분', 'the remaining minutes follow playback')
  audio.currentTime = 30
  now += 9 * 60000
  audio.ontimeupdate()
  await flushPlayback()
  assert.equal(state.cloudAudioSession, false)
  assert.match(state.cloudAudioMessage, /잠자기 타이머로 재생을 멈췄습니다/)
  assert.equal(server.progress.seconds, 30, 'the stopped position is saved for resuming')
  assert.equal(state.cloudAudioSleep, '')

  logic.start(state, 0)
  await flushPlayback()
  const labels = [1, 2, 3, 4, 5].map(() => {
    logic.cycleSleepTimer()
    return state.cloudAudioSleepLabel
  })
  assert.deepEqual(labels, ['15분', '30분', '60분', '챕터 끝', ''], 'the timer turns off after the last option')
  logic.stop()
})

test('The chapter-end sleep timer stops after the chapter and resumes with the next one', async () => {
  const { logic, state, audio, server } = createPlayerHarness((index, _signal, section) =>
    section === 1 ? chapterResponse(1, 4) : chapterResponse(1, -1)
  )
  logic.start(state, 1)
  await flushPlayback()
  ;[1, 2, 3, 4].forEach(() => logic.cycleSleepTimer())
  assert.deepEqual([state.cloudAudioSleep, state.cloudAudioSleepLabel], ['chapter', '챕터 끝'])
  audio.currentTime = 60
  audio.onended()
  await flushPlayback()
  assert.equal(state.cloudAudioSession, false)
  assert.match(state.cloudAudioMessage, /다음 챕터부터 들을 수 있습니다/)
  assert.ok(server.saves.includes('1:0:true:false'), 'the chapter is saved as finished')
})

test('A body file over the size limit fails planning instead of silently dropping a chapter', () => {
  assert.throws(
    () =>
      audioSectionsForFiles({ 'huge.xhtml': '<html><body><p>' + '가'.repeat(6 * 1024 * 1024) + '</p></body></html>' }),
    (error) => /16MB를 넘어/.test(error.userMessage)
  )
})

test('The listening position is the start of the sentence being read in the current part', async () => {
  const text = '첫 문장입니다. 둘째 문장은 여기서 시작합니다. 셋째 문장입니다.'
  const { logic, state, audio } = createPlayerHarness(
    () =>
      new Response(
        JSON.stringify({
          ok: true,
          chunkCount: 1,
          nextSectionIndex: -1,
          parts: [{ audioUrl: '/xapi/books/audio-file?chunkId=p', fallbackText: '', text, durationSeconds: 60 }],
        })
      )
  )
  assert.equal(logic.currentAnchor(), null)
  logic.start(state, 4)
  await flushPlayback()
  assert.deepEqual(JSON.parse(JSON.stringify(logic.currentAnchor())), { sectionIndex: 4, text })
  audio.currentTime = 30
  assert.deepEqual(JSON.parse(JSON.stringify(logic.currentAnchor())), {
    sectionIndex: 4,
    text: '둘째 문장은 여기서 시작합니다. 셋째 문장입니다.',
  })
  logic.stop()
})

test('Resuming does not report the first sentence of the part before the saved position is applied', async () => {
  const text = '첫 문장입니다. 둘째 문장은 여기서 시작합니다. 셋째 문장입니다.'
  const server = {
    progress: { sectionIndex: 0, chunkIndex: 0, seconds: 30, isCompleted: false },
    downloads: 0,
    chunkCount: 1,
  }
  const { logic, state, audio } = createPlayerHarness(
    () =>
      new Response(
        JSON.stringify({
          ok: true,
          chunkCount: 1,
          nextSectionIndex: -1,
          parts: [{ audioUrl: '/xapi/books/audio-file?chunkId=p', fallbackText: '', text, durationSeconds: 60 }],
        })
      ),
    { server }
  )
  audio.play = function () {
    this.paused = false
    this.onplay?.()
    return Promise.resolve()
  }
  logic.start(state, 0)
  await flushPlayback()
  assert.equal(logic.currentAnchor(), null, 'iOS keeps currentTime at 0 until the metadata arrives')
  audio.onloadedmetadata()
  assert.equal(audio.currentTime, 30)
  assert.equal(logic.currentAnchor().text, '둘째 문장은 여기서 시작합니다. 셋째 문장입니다.')
  logic.stop()
})

test('Playback times are shown as minutes or hours', () => {
  const { logic } = createPlayerHarness(() => chapterResponse(1, -1))
  assert.deepEqual([0, 65.9, 3600, 3725].map(logic.formatTime), ['0:00', '1:05', '1:00:00', '1:02:05'])
})

test('Reading-position matching ignores whitespace and tolerates anchors that cross chunk boundaries', () => {
  const context = {
    module: { exports: {} },
    require: () => ({}),
    __hooks: '',
    $security: { sha256: () => '' },
  }
  vm.runInNewContext(
    readFileSync(new URL('../pb_hooks/pages/_private/book-audio-data.js', import.meta.url), 'utf8'),
    context
  )
  const chunks = [
    '첫 구간의 문장입니다.',
    '둘째 구간은\n\n여기서 시작하는 긴 문단입니다.',
    '셋째 구간 문단입니다.',
  ].map((text, index) => ({ get: (name) => (name === 'input_text' ? text : index) }))
  const app = { findRecordsByFilter: () => chunks }
  const find = (anchor) =>
    JSON.parse(JSON.stringify(context.module.exports.findChunkPositionByText(app, 'file', 'hash', 0, anchor)))
  assert.deepEqual(find('여기서  시작하는 긴'), { chunkIndex: 1, ratio: 5 / 19 })
  assert.deepEqual(find('둘째 구간은 여기서 시작하는 긴 문단입니다. 셋째 구간 문단입니다.'), {
    chunkIndex: 1,
    ratio: 0,
  })
  assert.equal(find('어디에도 없는 문장입니다만 충분히 깁니다').chunkIndex, -1)
  assert.equal(find('   ').chunkIndex, -1)
})

function fakeSpeech() {
  const speech = {
    spoken: [],
    cancelled: 0,
    getVoices: () => [{ name: '한국어', lang: 'ko-KR' }],
    speak(utterance) {
      speech.spoken.push({ text: utterance.text, lang: utterance.lang, voice: utterance.voice && utterance.voice.name })
      setImmediate(() => utterance.onend && utterance.onend())
    },
    cancel() {
      speech.cancelled += 1
    },
    pause() {},
    resume() {},
  }
  return speech
}

test('A chunk that failed every retry is read with the device voice and playback continues', async () => {
  const speech = fakeSpeech()
  const fallbackText = '첫 문장입니다. 둘째 문장입니다.\n셋째 줄입니다.'
  const { logic, state, audio, requests, server } = createPlayerHarness(
    (index) =>
      index === 1
        ? new Response(JSON.stringify({ ok: true, chunkCount: 3, nextSectionIndex: -1, fallbackText }))
        : chapterResponse(3, -1),
    { speech }
  )
  logic.start(state, 0)
  await flushPlayback()
  audio.currentTime = 60
  audio.onended()
  await flushPlayback()
  assert.deepEqual(
    speech.spoken.map((item) => item.text),
    ['첫 문장입니다. 둘째 문장입니다.', '셋째 줄입니다.']
  )
  assert.equal(speech.spoken[0].lang, 'ko-KR')
  assert.equal(speech.spoken[0].voice, '한국어')
  assert.deepEqual(requests, [0, 1, 2])
  assert.ok(
    server.saves.some((save) => save.startsWith('0:1:false')),
    'the fallback chunk position is saved'
  )
  assert.equal(state.cloudAudioActive, true)
  assert.match(state.cloudAudioDetail, /3 \/ 3 구간/)
  assert.equal(state.cloudAudioMessage, '', 'normal AI playback shows no notice')
  logic.stop()
})

test('Stopping during a device voice fallback cancels speech and never resumes it', async () => {
  const speech = fakeSpeech()
  speech.speak = (utterance) => speech.spoken.push({ text: utterance.text })
  const { logic, state } = createPlayerHarness(
    () => new Response(JSON.stringify({ ok: true, chunkCount: 1, nextSectionIndex: -1, fallbackText: '대체 문장' })),
    { speech }
  )
  logic.start(state, 0)
  await flushPlayback()
  assert.match(state.cloudAudioMessage, /기기 음성으로 읽는 중/)
  const cancelledBefore = speech.cancelled
  logic.stop()
  assert.equal(speech.cancelled, cancelledBefore + 1)
  assert.equal(state.cloudAudioActive, false)
})

test('Lock screen controls show the chapter and control the same player', async () => {
  const handlers = {}
  const mediaSession = {
    metadata: null,
    playbackState: 'none',
    setActionHandler(action, handler) {
      handlers[action] = handler
    },
    setPositionState(position) {
      this.position = position
    },
  }
  const { logic, state, audio } = createPlayerHarness(() => chapterResponse(1, -1), { mediaSession })
  logic.start(state, 0)
  await flushPlayback()
  assert.equal(mediaSession.metadata.artist, '테스트 책')
  assert.equal(mediaSession.playbackState, 'playing')
  assert.equal(mediaSession.position.duration, 60)
  audio.currentTime = 30
  handlers.seekbackward({})
  assert.equal(audio.currentTime, 15)
  handlers.seekforward({ seekOffset: 30 })
  assert.equal(audio.currentTime, 45)
  handlers.pause()
  assert.equal(mediaSession.playbackState, 'paused')
  logic.stop()
  assert.equal(handlers.play, null)
  assert.equal(mediaSession.playbackState, 'none')
})

test('A saved position the server rejects as invalid is dropped and never blocks playback', async () => {
  const storage = new Map([
    [
      'booklog-audio-pending:user:hash',
      JSON.stringify({
        stale: {
          key: 'stale',
          sectionIndex: 0,
          revision: '1',
          fields: {
            configHash: 'settings',
            chunkId: 'chunk-0-0',
            seconds: '60',
            isCompleted: 'true',
            restart: 'false',
          },
        },
      }),
    ],
  ])
  const server = { progress: null, downloads: 0, chunkCount: 2, rejectSaves: true }
  const { logic, state } = createPlayerHarness(() => chapterResponse(2, -1), { storage, server })
  logic.start(state, 0)
  await flushPlayback()
  assert.equal(server.rejected >= 1, true)
  assert.equal(state.cloudAudioActive, true, 'playback starts despite the rejected save')
  assert.equal(JSON.parse(storage.get('booklog-audio-pending:user:hash')).stale, undefined)
  logic.stop()
})

test('Failed completion saves are retained locally and flushed before the next resume', async () => {
  const { logic, state, audio, server, values } = createPlayerHarness(() => audioResponse())
  logic.start(state, 0)
  await flushPlayback()
  server.failSaves = true
  audio.currentTime = 60
  audio.onended()
  await flushPlayback()
  assert.equal(server.progress.isCompleted, false)
  server.failSaves = false
  logic.stop()
  const restored = createPlayerHarness(() => audioResponse(), { server, storage: values })
  restored.logic.start(restored.state, 0)
  await flushPlayback()
  assert.equal(server.progress.isCompleted, true)
  assert.match(restored.state.cloudAudioMessage, /모두 들었습니다/)
  restored.logic.stop()
})
