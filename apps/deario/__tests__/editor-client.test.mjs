import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import vm from "node:vm"

test("연결이 끊겨 저장하지 못한 글은 다시 연결되면 저장한다", async () => {
  const events = {}
  const listen = (name, fn) => { events[name] = fn }
  const store = {}
  const Alpine = { store: (name, value) => value ? Object.assign(store, value) : store }
  const posts = []
  let online = false
  const window = {
    addEventListener: listen,
    async dearioPost(url, body) {
      posts.push(body.content)
      if (!online) throw new TypeError("offline")
      return { version: "new" }
    },
  }
  const source = readFileSync(new URL("../pb_hooks/pages/assets/editor.js", import.meta.url), "utf8")
  vm.runInNewContext(source, {
    window, Alpine, AbortSignal, clearTimeout,
    document: { addEventListener: listen },
    setTimeout: (fn) => setTimeout(fn, 0),
    FormData: class { constructor(form) { this.content = form.content } },
    showError() {},
  })
  events["alpine:init"]()
  const form = { id: "diary", action: "/api/diary/save", content: "끊긴 글", elements: { version: { value: "old" } } }
  events.input({ target: { form, matches: () => true } })
  await delay(20)
  assert.equal(store.status, "error")

  online = true
  await events.online()
  assert.equal(store.status, "saved")
  assert.deepEqual(posts, ["끊긴 글", "끊긴 글"])
  assert.equal(form.elements.version.value, "new")

  await events.online()
  assert.equal(posts.length, 2, "저장할 글이 없으면 요청하지 않는다")
})
