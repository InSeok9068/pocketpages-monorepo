import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { afterEach, test } from 'node:test'

const require = createRequire(import.meta.url)
const { generateFeedback, transcribeAudio } = require('../pb_hooks/pages/_private/diary-ai-service.js')
let requests = []

function reply(statusCode, parts) {
  process.env.GEMINI_API_KEY = 'test-key'
  globalThis.sleep = () => {}
  globalThis.$http = {
    send(options) {
      requests.push({ url: options.url, body: JSON.parse(options.body) })
      const json = { candidates: [{ content: { parts } }] }
      return { statusCode, json, body: JSON.stringify(json), raw: JSON.stringify(json), headers: {} }
    },
  }
}

afterEach(() => {
  requests = []
  delete globalThis.sleep
  delete globalThis.$http
  delete process.env.GEMINI_API_KEY
})

test('일기 본문과 요청한 방식으로 피드백을 만든다', () => {
  reply(200, [{ text: '고생했어요' }])
  assert.deepEqual(generateFeedback('2', '비가 왔다'), { text: '고생했어요', imageSrc: '' })
  assert.match(requests[0].url, /models\/gemini-3\.5-flash-lite:generateContent$/)
  const prompt = requests[0].body.contents[0].parts[0].text
  assert.match(prompt, /비가 왔다/)
  assert.match(prompt, /부드럽게 위로해줘/)
})

test('칭찬과 위로에는 조언을 넣지 않고 조언을 선택한 경우에만 한 가지를 제안한다', () => {
  reply(200, [{ text: '답장' }])
  for (const type of ['1', '2', '3']) generateFeedback(type, '오늘은 친구에게 먼저 사과했다.')
  const [praise, comfort, advice] = requests.map((request) => request.body.contents[0].parts[0].text)
  assert.match(praise, /왜 칭찬할 만한지/)
  assert.match(praise, /조언이나 개선점은 덧붙이지 마/)
  assert.match(comfort, /조언이나 해결책은 제시하지 마/)
  assert.doesNotMatch(praise + comfort, /조언을 하나만/)
  assert.match(advice, /조언을 하나만/)
})

test('그림일기는 최종 이미지만 받는다', () => {
  const image = (data, extra) => ({ inlineData: { mimeType: 'image/png', data }, ...extra })
  reply(200, [{ text: '설명' }, image('ZHJhZnQ=', { thought: true }), image('ZmluYWw=')])
  assert.deepEqual(generateFeedback('4', '산책'), { text: '', imageSrc: 'data:image/png;base64,ZmluYWw=' })
  assert.match(requests[0].url, /gemini-nano-banana-3:generateContent$/)
  assert.deepEqual(requests[0].body.generationConfig.responseModalities, ['TEXT', 'IMAGE'])

  reply(200, [{ inlineData: { mimeType: 'image/svg+xml', data: 'ZmluYWw=' } }])
  assert.throws(() => generateFeedback('4', '산책'), /이미지가 없습니다/)
})

test('음성은 원본 형식 그대로 보내고 실패는 오류로 알린다', () => {
  reply(200, [{ text: '안녕하세요' }])
  assert.equal(transcribeAudio('audio/webm', 'AAAA'), '안녕하세요')
  assert.deepEqual(requests[0].body.contents[0].parts[1], { inlineData: { mimeType: 'audio/webm', data: 'AAAA' } })
  reply(400, [])
  assert.throws(() => transcribeAudio('audio/webm', 'AAAA'), /음성 변환 요청 실패/)
})
