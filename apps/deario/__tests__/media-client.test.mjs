import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import vm from "node:vm"

const tick = () => delay(5)

class FileReader {
  async readAsDataURL(blob) {
    this.result = `data:${blob.type};base64,${Buffer.from(await blob.arrayBuffer()).toString("base64")}`
    this.onload()
  }
}

function setup(script, mocks) {
  const events = {}
  const input = { files: [{ type: "image/png", size: 10 }], value: "사진.png" }
  const content = { querySelectorAll: () => [] }
  const textarea = { value: "본문", dispatchEvent() {} }
  const main = {
    dataset: { dearioDate: "20261216" },
    isConnected: true,
    contains: () => true,
    querySelector: (selector) => ({
      "#diary-image-file": input,
      "#diary-image-content": content,
      "#diary textarea[name='content']": textarea,
    })[selector],
  }
  const button = {
    dataset: { date: main.dataset.dearioDate },
    closest: () => main,
    classList: { toggle() {} },
    hasAttribute: (key) => key in button,
    setAttribute: (key, value) => { button[key] = value },
    removeAttribute: (key) => { delete button[key] },
  }
  const document = { addEventListener: (name, fn) => { events[name] = fn } }
  const source = readFileSync(new URL(`../pb_hooks/pages/assets/${script}`, import.meta.url), "utf8")
  vm.runInNewContext(source.slice(source.indexOf(";(function")), {
    document, window: document, Blob, FormData, Event,
    showInfo() {}, showError() {}, FileReader, location: { assign() {} }, ...mocks,
  })
  const click = () => events.click({ target: { closest: () => button } })
  return { main, button, input, textarea, click, events, window: document }
}

function voice() {
  const permission = Promise.withResolvers()
  const response = Promise.withResolvers()
  const calls = { requests: 0, released: 0, files: [] }
  const stream = { getTracks: () => [{ stop: () => calls.released++ }] }
  class MediaRecorder {
    static isTypeSupported(type) { return type === "audio/mp4" }
    constructor(_, options) { this.mimeType = options.mimeType + ";codecs=aac" }
    start() { calls.recorder = this }
    stop() {
      this.ondataavailable({ data: new Blob(["음성"]) })
      this.onstop()
    }
  }
  const page = setup("voice.js", {
    MediaRecorder,
    navigator: { mediaDevices: { getUserMedia() { calls.requests++; return permission.promise } } },
  })
  page.window.dearioPost = (url, body) => {
    calls.files.push({ url, ...JSON.parse(body) })
    return response.promise
  }
  return { ...page, calls, permission, response, stream }
}

test("권한 요청과 변환 중 중복 클릭을 무시하고 원래 일기에만 반영한다", async () => {
  const { click, button, calls, permission, stream, response, main, textarea } = voice()
  click()
  click()
  assert.equal(calls.requests, 1)
  assert.equal(button["aria-busy"], "true")
  permission.resolve(stream)
  await tick()
  click()
  click()
  await tick()
  assert.equal(calls.requests, 1)
  assert.equal(calls.released, 1)
  assert.equal(calls.files[0].url, "/api/diary/transcribe")
  assert.equal(calls.files[0].mimeType, "audio/mp4")
  assert.equal(Buffer.from(calls.files[0].data, "base64").toString(), "음성")
  assert.equal(button["aria-busy"], "true")
  main.isConnected = false
  response.resolve({ ok: true, text: "변환 결과" })
  await tick()
  assert.equal(textarea.value, "본문")
  assert.equal(button["aria-busy"], undefined)
})

test("권한 거부 후 재시도할 수 있고 용량 초과 시 마이크를 해제한다", async () => {
  const denied = voice()
  denied.click()
  denied.permission.reject({ name: "NotAllowedError" })
  await tick()
  denied.click()
  await tick()
  assert.equal(denied.calls.requests, 2)
  assert.equal(denied.button["aria-busy"], undefined)
  const { click, calls, permission, stream, button } = voice()
  click()
  permission.resolve(stream)
  await tick()
  calls.recorder.ondataavailable({ data: { size: 5 * 1024 * 1024 } })
  assert.equal(calls.released, 1)
  assert.equal(calls.files.length, 0)
  assert.equal(button["aria-busy"], undefined)
})

test("권한 대기 중 화면을 떠나면 늦게 받은 마이크도 해제한다", async () => {
  const { click, events, calls, permission, stream, button } = voice()
  click()
  events.pagehide()
  permission.resolve(stream)
  await tick()
  assert.equal(calls.released, 1)
  assert.equal(calls.recorder, undefined)
  assert.equal(button["aria-busy"], undefined)
})

test("변환한 글을 기존 본문 다음 줄에 더한다", async () => {
  const { click, permission, stream, response, textarea } = voice()
  click()
  permission.resolve(stream)
  await tick()
  click()
  await tick()
  response.resolve({ ok: true, text: "변환 결과" })
  await tick()
  assert.equal(textarea.value, "본문\n변환 결과")
})

function upload(flush = async () => true) {
  const result = Promise.withResolvers()
  const calls = { posts: 0, swaps: 0 }
  const page = setup("image-upload.js", {
    fetch() { calls.posts++; return result.promise },
    htmx: { swap() { calls.swaps++ } },
  })
  page.window.dearioEditor = { flush }
  const respond = (status, headers = {}) =>
    result.resolve(new Response('<nav id="diary-image-content"></nav>', { status, headers }))
  return { ...page, calls, respond }
}

test("본문 저장 실패 시 이미지 업로드를 시작하지 않는다", async () => {
  const { click, button, input, calls } = upload(async () => false)
  click()
  await tick()
  assert.equal(calls.posts, 0)
  assert.equal(input.value, "사진.png")
  assert.equal(button["aria-busy"], undefined)
})

for (const [name, status, headers] of [
  ["성공", 200, {}],
  ["거절", 200, { "HX-Trigger": '{"deario:error":{"message":"\\uac70\\uc808"}}' }],
  ["서버 오류", 500, {}],
]) {
  test(`이미지 업로드 ${name}: 완료까지 중복 방지, 성공 시에만 선택 해제`, async () => {
    const { click, button, input, calls, respond } = upload()
    click()
    click()
    await tick()
    click()
    assert.equal(calls.posts, 1)
    assert.equal(button["aria-busy"], "true")
    respond(status, headers)
    await tick()
    assert.equal(calls.swaps, name === "성공" ? 1 : 0)
    assert.equal(input.value, name === "성공" ? "" : "사진.png")
    assert.equal(button["aria-busy"], undefined)
    assert.equal(input.disabled, false)
  })
}

test("날짜가 바뀐 뒤 도착한 업로드 응답은 표시하지 않는다", async () => {
  const { click, main, calls, respond } = upload()
  click()
  await tick()
  main.dataset.dearioDate = "20261217"
  respond(200)
  await tick()
  assert.equal(calls.swaps, 0)
})
