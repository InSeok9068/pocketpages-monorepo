import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import vm from 'node:vm'

function setup(post, useClock = false) {
  const events = {}
  const listen = (name, fn) => {
    events[name] = fn
  }
  const store = {}
  const Alpine = { store: (name, value) => (value ? Object.assign(store, value) : store) }
  const posts = []
  const main = { id: 'diary-main', isConnected: true }
  const destinations = []
  const document = { addEventListener: listen, getElementById: () => main, querySelector: () => null, hidden: false }
  const window = {
    addEventListener: listen,
    async dearioPost(url, body) {
      posts.push(body.content)
      return post ? post(body) : { version: 'new' }
    },
  }
  const source = readFileSync(new URL('../pb_hooks/pages/assets/js/editor.js', import.meta.url), 'utf8')
  vm.runInNewContext(source, {
    window,
    Alpine,
    AbortSignal,
    clearTimeout,
    document,
    location: { assign: (url) => destinations.push(url) },
    showInfo() {},
    performance: useClock ? { now: Date.now } : globalThis.performance,
    setTimeout: useClock ? setTimeout : (fn) => setTimeout(fn, 0),
    FormData: class {
      constructor(form) {
        this.content = form.content
        this.version = form.elements.version.value
      }
    },
    showError() {},
  })
  events['alpine:init']()
  const form = { id: 'diary', action: '/api/diary/save', content: '끊긴 글', elements: { version: { value: 'old' } } }
  const target = { form, matches: () => true }
  return { document, events, store, posts, form, target, editor: window.dearioEditor, main, destinations }
}

test('연속 입력은 5초에 저장하고 다음 입력은 멈춘 뒤 500ms에 저장한다', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const { events, target, form, posts, editor } = setup(undefined, true)
  events.input({ target })
  for (let i = 1; i <= 12; i++) {
    t.mock.timers.tick(400)
    form.content = `입력 ${i}`
    events.input({ target })
  }
  t.mock.timers.tick(199)
  assert.deepEqual(posts, [])
  t.mock.timers.tick(1)
  assert.deepEqual(posts, ['입력 12'])
  await editor.flush()
  form.content = '마지막 입력'
  events.input({ target })
  t.mock.timers.tick(499)
  assert.equal(posts.length, 1)
  t.mock.timers.tick(1)
  assert.deepEqual(posts, ['입력 12', '마지막 입력'])
})

test('5초가 지나도 조합 중에는 기다리고 조합 종료 직후 저장한다', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const { events, target, form, posts } = setup(undefined, true)
  events.compositionstart({ target })
  form.content = 'ㅎ'
  events.input({ target })
  t.mock.timers.tick(5100)
  assert.deepEqual(posts, [])
  form.content = '한'
  events.compositionend({ target })
  t.mock.timers.tick(1)
  assert.deepEqual(posts, ['한'])
})

test('저장 버전이 빠진 응답은 저장 완료로 처리하지 않는다', async () => {
  const { events, store, form, target, editor } = setup(() => ({ ok: true }))
  events.input({ target })
  assert.equal(await editor.flush(), false)
  assert.equal(editor.hasChanges(), true)
  assert.equal(store.status, 'error')
  assert.equal(form.elements.version.value, 'old')
})

test('연결이 끊겨 저장하지 못한 글은 다시 연결되면 저장한다', async () => {
  let online = false
  const { events, store, posts, form, target } = setup(() => {
    if (!online) throw new TypeError('offline')
    return { version: 'new' }
  })
  events.input({ target })
  await delay(20)
  assert.equal(store.status, 'error')

  online = true
  await events.online()
  assert.equal(store.status, 'saved')
  assert.deepEqual(posts, ['끊긴 글', '끊긴 글'])
  assert.equal(form.elements.version.value, 'new')

  await events.online()
  assert.equal(posts.length, 2, '저장할 글이 없으면 요청하지 않는다')
})

test('조합 시작 후 첫 입력 전에도 날짜 이동과 화면 교체를 막는다', async () => {
  const { events, target, editor, main, destinations } = setup()
  events.compositionstart({ target })
  await editor.navigate('/')
  assert.deepEqual(destinations, [])
  let blocked = false
  events['htmx:beforeSwap']({
    detail: { target: main },
    preventDefault() {
      blocked = true
    },
  })
  assert.equal(blocked, true)
  events.compositionend({ target })
  await editor.navigate('/')
  assert.deepEqual(destinations, ['/'])
})

test('조합 중에는 자동 저장을 미루고 마지막 input 없이도 완성된 글을 저장한다', async () => {
  const { events, target, form, posts, editor } = setup()
  events.input({ target })
  events.compositionstart({ target })
  form.content = 'ㅎ'
  events.input({ target, isComposing: true })
  await delay(20)
  assert.deepEqual(posts, [])
  assert.equal(await editor.flush(), false)
  form.content = '한'
  events.compositionend({ target })
  await delay(20)
  assert.deepEqual(posts, ['한'])
  assert.equal(editor.hasChanges(), false)
})

test('이전 저장 응답이 조합 중 도착하면 최신 버전으로 완성된 글만 다시 보낸다', async () => {
  let finish
  const versions = []
  const { events, target, form, posts, editor, store } = setup((body) => {
    versions.push(body.version)
    if (versions.length === 1)
      return new Promise((resolve) => {
        finish = resolve
      })
    return { version: 'v3' }
  })
  events.input({ target })
  const saving = editor.flush()
  events.compositionstart({ target })
  form.content = '하'
  events.input({ target, isComposing: true })
  finish({ version: 'v2' })
  assert.equal(await saving, false)
  assert.equal(form.content, '하')
  assert.equal(store.status, 'dirty')
  assert.deepEqual(posts, ['끊긴 글'])
  events.compositionend({ target })
  form.content = '한'
  events.input({ target })
  await delay(20)
  assert.deepEqual(posts, ['끊긴 글', '한'])
  assert.deepEqual(versions, ['old', 'v2'])
})

test('조합 중 화면이 숨겨지면 현재 글을 저장하고 조합 종료 후 다시 저장한다', async () => {
  const { document, events, target, form, posts, editor } = setup()
  events.compositionstart({ target })
  form.content = '하'
  events.input({ target, isComposing: true })
  document.hidden = true
  events.visibilitychange()
  await delay(20)
  assert.deepEqual(posts, ['하'])
  assert.equal(editor.hasChanges(), true)
  form.content = '한'
  events.compositionend({ target })
  assert.deepEqual(posts, ['하', '한'])
  await editor.flush()
  assert.equal(editor.hasChanges(), false)
})
