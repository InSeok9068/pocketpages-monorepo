import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { setImmediate as settle } from 'node:timers/promises'

const script = new vm.Script(
  fs.readFileSync(new URL('../pb_hooks/pages/assets/js/app-lock.js', import.meta.url), 'utf8')
)
const response = (status, body = null) => ({ status, ok: status === 200, json: async () => body })
const locked = response(200, { ok: true, locked: true })

function storage() {
  const values = new Map()
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    values,
  }
}

function tab({
  localStorage = storage(),
  sessionStorage = storage(),
  pathname = '/',
  state = 'visible',
  unlocked = false,
} = {}) {
  let now = 10000
  const classes = new Set()
  const timers = new Set()
  const requests = []
  const redirects = []
  const replies = []
  const document = new EventTarget()
  const window = new EventTarget()
  const body = {
    dataset: {},
    classList: { add: (name) => classes.add(name), remove: (name) => classes.delete(name) },
  }
  document.currentScript = { dataset: { unlocked: unlocked ? '1' : '0' } }
  document.documentElement = { hidden: false }
  document.visibilityState = state
  class Element {
    closest(selector) {
      return selector.includes(this.selector)
    }
  }
  script.runInNewContext({
    document,
    window,
    Element,
    localStorage,
    sessionStorage,
    AbortSignal,
    Date: { now: () => now },
    location: { pathname, replace: (url) => redirects.push(url) },
    setTimeout(fn) {
      timers.add(fn)
      return fn
    },
    clearTimeout: (fn) => timers.delete(fn),
    fetch: async (url, options) => {
      requests.push({ url, options })
      const reply = replies.shift() ?? locked
      if (reply instanceof Error) throw reply
      return reply
    },
  })
  document.body = body
  document.dispatchEvent(new Event('DOMContentLoaded'))
  return {
    requests,
    redirects,
    replies,
    timers,
    sessionStorage,
    masked: () => classes.has('deario-privacy-mask'),
    advance(ms) {
      now += ms
    },
    visibility(state) {
      document.visibilityState = state
      document.dispatchEvent(new Event('visibilitychange'))
    },
    page(name) {
      window.dispatchEvent(new Event(name))
    },
    click(selector) {
      const event = new Event('click')
      Object.defineProperty(event, 'target', { value: Object.assign(new Element(), { selector }) })
      document.dispatchEvent(event)
    },
    away(ms) {
      this.visibility('hidden')
      this.advance(ms)
      this.visibility('visible')
    },
    retry() {
      assert.equal(timers.size, 1)
      const [fn] = timers
      timers.delete(fn)
      fn()
    },
  }
}

test('해제 쿠키가 남아도 새 창은 가린 채 잠그고 같은 창의 이동은 허용한다', async () => {
  const first = tab()
  const same = tab({ sessionStorage: first.sessionStorage, unlocked: true })
  assert.equal(same.requests.length, 0)
  const fresh = tab({ unlocked: true })
  assert.equal(fresh.masked(), true)
  await settle()
  assert.deepEqual(fresh.redirects, ['/app-lock'])
})

test('창이 포커스를 잃으면 즉시 가리지만 잠금 시간은 화면이 숨겨진 뒤부터 잰다', () => {
  const app = tab()
  app.page('blur')
  assert.equal(app.masked(), true)
  app.advance(6000)
  assert.equal(app.sessionStorage.getItem('deario_app_hidden_at'), null)
  app.away(4999)
  assert.equal(app.masked(), true)
  app.page('focus')
  assert.equal(app.masked(), false)
  assert.equal(app.requests.length, 0)
})

test('포커스가 먼저 돌아와도 숨겨진 화면이나 잠금 확인 중인 화면은 가린다', async () => {
  const app = tab()
  app.page('blur')
  app.visibility('hidden')
  app.advance(5000)
  app.page('focus')
  assert.equal(app.masked(), true)
  app.visibility('visible')
  app.page('focus')
  assert.equal(app.masked(), true)
  await settle()
  assert.equal(app.requests.length, 1)
  assert.deepEqual(app.redirects, ['/app-lock'])
})

test('5초 미만은 즉시 복귀하고 5초부터 잠금 화면으로 이동한다', async () => {
  const app = tab()
  app.away(4999)
  assert.equal(app.masked(), false)
  assert.equal(app.requests.length, 0)
  app.away(5000)
  await settle()
  assert.equal(app.masked(), true)
  assert.deepEqual(app.redirects, ['/app-lock'])
  const [{ url, options }] = app.requests
  assert.equal(url, '/api/app-lock/lock')
  assert.equal(options.method, 'POST')
  assert.equal(options.redirect, 'error')
})

for (const [name, reply] of [
  ['서버 오류', response(500, { locked: true })],
  ['네트워크 오류', new Error('연결 끊김')],
  ['예상하지 못한 본문 응답', response(200)],
  ['잠금 여부가 없는 응답', response(200, { ok: true })],
]) {
  test(`${name} 시 마스크를 유지하고 재시도 성공 후에만 이동한다`, async () => {
    const app = tab()
    app.replies.push(reply)
    app.away(5000)
    await settle()
    assert.equal(app.masked(), true)
    assert.deepEqual(app.redirects, [])
    app.retry()
    await settle()
    assert.equal(app.requests.length, 2)
    assert.deepEqual(app.redirects, ['/app-lock'])
    assert.equal(app.masked(), true)
  })
}

test('잠금 비활성 응답만 마스크를 풀고 세션 만료는 로그인으로 이동한다', async () => {
  const app = tab()
  app.replies.push(response(200, { ok: true, locked: false }), response(401))
  app.away(5000)
  await settle()
  assert.equal(app.masked(), false)
  assert.equal(app.sessionStorage.getItem('deario_app_lock_requested'), null)
  assert.equal(app.sessionStorage.getItem('deario_app_hidden_at'), null)
  app.away(5000)
  await settle()
  assert.equal(app.masked(), true)
  assert.deepEqual(app.redirects, ['/sign-in'])
})

test('복귀 이벤트가 겹쳐도 요청 중과 화면 이동 중에 재요청하지 않는다', async () => {
  const app = tab()
  app.away(5000)
  app.page('pageshow')
  app.away(1)
  await settle()
  app.page('pageshow')
  assert.equal(app.requests.length, 1)
  assert.equal(app.timers.size, 0)
  assert.equal(app.masked(), true)
})

test('다른 탭의 복귀와 뒤늦은 pagehide가 최초 숨김 시각을 덮어쓰지 않는다', async () => {
  const localStorage = storage()
  const a = tab({ localStorage })
  const b = tab({ localStorage })
  a.visibility('hidden')
  assert.equal(a.masked(), true)
  a.advance(4000)
  a.page('pagehide')
  b.away(100)
  a.advance(1000)
  a.page('pageshow')
  assert.equal(a.requests.length, 0)
  a.visibility('visible')
  await settle()
  assert.deepEqual(a.redirects, ['/app-lock'])
  assert.equal(b.requests.length, 0)
  assert.equal(localStorage.values.size, 0)
})

test('처음부터 숨겨진 탭도 5초 뒤 열면 잠근다', async () => {
  const app = tab({ state: 'hidden' })
  app.advance(5000)
  app.visibility('visible')
  await settle()
  assert.deepEqual(app.redirects, ['/app-lock'])
})

test('실패 후 숨겨진 동안에는 재시도를 미루고 복귀할 때 한 번만 요청한다', async () => {
  const app = tab()
  app.replies.push(response(500))
  app.away(5000)
  await settle()
  app.visibility('hidden')
  app.retry()
  assert.equal(app.requests.length, 1)
  assert.equal(app.masked(), true)
  app.visibility('visible')
  app.page('pageshow')
  await settle()
  assert.equal(app.requests.length, 2)
  assert.deepEqual(app.redirects, ['/app-lock'])
})

for (const selector of ['.microphone', "input[type='file']"]) {
  test(`${selector} 클릭 뒤에도 장시간 숨김은 잠근다`, async () => {
    const app = tab()
    app.click(selector)
    app.away(65000)
    await settle()
    assert.deepEqual(app.redirects, ['/app-lock'])
  })
}

test('실패 후 새로고침해도 마스크를 유지하고 잠금 화면에서만 대기 표시를 지운다', async () => {
  const app = tab()
  app.replies.push(response(503))
  app.away(5000)
  await settle()
  const reload = tab(app)
  assert.equal(reload.masked(), true)
  await settle()
  assert.deepEqual(reload.redirects, ['/app-lock'])
  const lockPage = tab({ sessionStorage: app.sessionStorage, pathname: '/app-lock' })
  lockPage.away(5000)
  assert.equal(lockPage.requests.length, 0)
  assert.equal(app.sessionStorage.getItem('deario_app_lock_requested'), null)
  assert.equal(app.sessionStorage.getItem('deario_app_hidden_at'), null)
})
