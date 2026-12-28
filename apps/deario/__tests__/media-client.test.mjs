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
  const source = readFileSync(new URL(`../pb_hooks/pages/assets/js/${script}`, import.meta.url), "utf8")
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

function upload({ flush = async () => true, saved = 0, type = "image/png" } = {}) {
  const calls = { requests: 0, errors: [], resets: 0 }
  const events = {}
  const document = {
    addEventListener: (name, fn) => { events[name] = fn },
    querySelectorAll: () => Array(saved),
  }
  const source = readFileSync(new URL("../pb_hooks/pages/assets/js/image-upload.js", import.meta.url), "utf8")
  vm.runInNewContext(source, {
    document, window: { dearioEditor: { flush } }, showError: (message) => calls.errors.push(message),
  })
  const form = {
    id: "diary-image-form",
    elements: { file: { files: [{ type, size: 10 }] } },
    reset: () => calls.resets++,
  }
  const submit = () => events["htmx:confirm"]({
    target: form, preventDefault() {}, detail: { issueRequest: () => calls.requests++ },
  })
  const finish = (successful, reswap = null) => events["htmx:afterRequest"]({
    detail: { elt: form, successful, xhr: { getResponseHeader: (name) => name === "HX-Reswap" ? reswap : null } },
  })
  return { calls, submit, finish }
}

test("본문을 저장한 뒤에만 이미지를 올린다", async () => {
  const saved = upload()
  await saved.submit()
  assert.equal(saved.calls.requests, 1)
  const failed = upload({ flush: async () => false })
  await failed.submit()
  assert.equal(failed.calls.requests, 0)
})

test("형식이 다르거나 이미 3장이면 요청하지 않고 안내한다", async () => {
  for (const [options, message] of [[{ type: "text/plain" }, /5MB 이하/], [{ saved: 3 }, /최대 3장/]]) {
    const { calls, submit } = upload(options)
    await submit()
    assert.equal(calls.requests, 0)
    assert.match(calls.errors[0], message)
  }
})

test("업로드에 성공했을 때만 선택한 파일을 비운다", () => {
  const { calls, finish } = upload()
  finish(false)
  finish(true, "none")
  assert.equal(calls.resets, 0)
  finish(true)
  assert.equal(calls.resets, 1)
})
