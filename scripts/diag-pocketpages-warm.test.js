'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { runServiceDiagnostics } = require('./diag-pocketpages-core')
const { PocketPagesLanguageServiceManager } = require('../tools/vscode-pocketpages/packages/language-service/language-service')

// 떠 있는 데몬(warm)의 결과가 새로 시작한 진단(cold)과 항상 같은지 비교합니다.
function createWarmService(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-diag-warm-'))
  const app = path.join(root, 'apps', 'demo')
  const pages = path.join(app, 'pb_hooks', 'pages')
  const warm = new PocketPagesLanguageServiceManager()
  t.after(() => {
    warm.disposeServiceForAppRoot(app)
    fs.rmSync(root, { recursive: true, force: true })
  })
  function write(filePath, text) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(filePath, text)
  }
  write(path.join(app, 'pb_schema.json'), '[]')
  write(path.join(app, 'pb_data', 'types.d.ts'), '')
  write(path.join(app, 'types.d.ts'), 'declare const num: number\ndeclare const str: string')
  write(path.join(app, 'pocketpages-globals.d.ts'), 'declare function resolve(name: string): any\ndeclare function include(name: string, locals?: any): string')
  for (const [name, text] of Object.entries(files)) write(path.join(pages, name), text)

  function run(manager) {
    return runServiceDiagnostics(app, manager).issues.map((issue) => `${path.basename(issue.filePath)}:${issue.line}:${issue.column} ${issue.code} ${issue.message}`)
  }
  return {
    pages,
    check(changes = {}) {
      const events = []
      for (const [name, text] of Object.entries(changes)) {
        const filePath = path.join(pages, name)
        const existed = fs.existsSync(filePath)
        if (text === null) fs.unlinkSync(filePath)
        else write(filePath, text)
        events.push({ filePath, type: text === null ? 'delete' : existed ? 'change' : 'create' })
      }
      warm.handleWatchedFileChanges(events)
      const actual = run(warm)
      const cold = new PocketPagesLanguageServiceManager()
      const expected = run(cold)
      cold.disposeServiceForAppRoot(app)
      assert.deepEqual(actual, expected)
      return actual.join('\n')
    },
  }
}

const call = (name, value) => `<%- include(${JSON.stringify(name)}, { value: ${value} }) %>`
const UPPER = '<%= value.toUpperCase() %>'

test('호출자가 넘기는 타입이 바뀌면 partial을 다시 진단한다', (t) => {
  const { check } = createWarmService(t, { 'index.ejs': call('card.ejs', 'str'), '_private/card.ejs': UPPER })
  assert.equal(check(), '')
  assert.match(check({ 'index.ejs': call('card.ejs', 'num') }), /card\.ejs:1:11 2339/)
  assert.equal(check({ 'index.ejs': call('card.ejs', 'str') }), '')
})

test('partial의 server script도 호출자 타입 변경을 반영한다', (t) => {
  const { check } = createWarmService(t, { 'index.ejs': call('card.ejs', 'str'), '_private/card.ejs': '<script server>value.toUpperCase()</script>' })
  assert.equal(check(), '')
  assert.match(check({ 'index.ejs': call('card.ejs', 'num') }), /card\.ejs/)
})

test('여러 단계 include에서도 가장 안쪽 partial까지 반영한다', (t) => {
  // 이름 순서상 안쪽 partial이 바깥쪽보다 먼저 준비되는 경우와 나중인 경우를 모두 확인합니다.
  for (const [outer, inner] of [['a-outer.ejs', 'z-inner.ejs'], ['z-outer.ejs', 'a-inner.ejs']]) {
    const { check } = createWarmService(t, {
      'index.ejs': call(outer, 'str'),
      [`_private/${outer}`]: call(inner, 'value'),
      [`_private/${inner}`]: UPPER,
    })
    assert.equal(check(), '')
    assert.match(check({ 'index.ejs': call(outer, 'num') }), /inner\.ejs:1:11 2339/, inner)
    assert.equal(check({ 'index.ejs': call(outer, 'str') }), '')
  }
})

test('호출자가 사용하는 모듈의 반환 타입이 바뀌면 안쪽 partial까지 반영한다', (t) => {
  const service = (value) => `module.exports = { read() { return ${value} } }`
  const { check } = createWarmService(t, {
    'index.ejs': `<script server>const item = resolve('store').read()</script>${call('outer.ejs', 'item')}`,
    '_private/store.js': service('"x"'),
    '_private/outer.ejs': call('inner.ejs', 'value'),
    '_private/inner.ejs': UPPER,
  })
  assert.equal(check(), '')
  assert.match(check({ '_private/store.js': service('1') }), /inner\.ejs:1:11 2339/)
  assert.equal(check({ '_private/store.js': service('"y"') }), '')
})

test('호출자와 모듈의 추가·삭제를 반영한다', (t) => {
  const { check } = createWarmService(t, {
    'index.ejs': call('card.ejs', 'str'),
    'use.ejs': "<script server>resolve('late').read().trim()</script>",
    '_private/card.ejs': UPPER,
  })
  check()
  assert.match(check({ 'second.ejs': call('card.ejs', 'num') }), /card\.ejs:1:11 2339/)
  assert.doesNotMatch(check({ 'second.ejs': null }), /card\.ejs/)
  assert.match(check({ '_private/late.js': 'module.exports = { read() { return 1 } }' }), /use\.ejs.*2339/)
  check({ '_private/late.js': null })
})

test('편집기에서 바깥 호출자를 수정하면 열린 안쪽 partial 진단이 바뀐다', (t) => {
  const { PocketPagesLanguageCore } = require('../tools/vscode-pocketpages/packages/language-core/language-core')
  const { pathToFileURL } = require('node:url')
  const { pages } = createWarmService(t, {
    'index.ejs': call('outer.ejs', 'str'),
    '_private/outer.ejs': call('inner.ejs', 'value'),
    '_private/inner.ejs': UPPER,
  })
  const core = new PocketPagesLanguageCore()
  const open = (name, text, version = 1) => ({ uri: pathToFileURL(path.join(pages, name)).href, languageId: 'ejs', version, text })
  const index = open('index.ejs', call('outer.ejs', 'str'))
  const inner = open('_private/inner.ejs', UPPER)
  t.after(() => {
    core.closeDocument(index.uri)
    core.closeDocument(inner.uri)
    core.manager.pruneIdleServices({ idleServiceTtlMs: 0 })
  })
  core.openDocument(index)
  core.openDocument(inner)
  function codes() {
    core.prepareDocument(inner.uri)
    const { service, filePath } = core.getDocumentContextByUri(inner.uri)
    return service.getDiagnostics(filePath, UPPER, { requirePreparedVirtualState: true }).map((diagnostic) => diagnostic.code)
  }
  assert.deepEqual(codes(), [])
  core.updateDocument(open('index.ejs', call('outer.ejs', 'num'), 2), { prepareVirtualCode: false })
  assert.deepEqual(codes(), [2339])
  core.updateDocument(open('index.ejs', call('outer.ejs', 'str'), 3), { prepareVirtualCode: false })
  assert.deepEqual(codes(), [])
})

test('재귀·순환 include에서 변수가 없다는 거짓 오류를 내지 않는다', (t) => {
  const { check } = createWarmService(t, {
    'index.ejs': call('tree.ejs', 'str'),
    'other.ejs': call('ping.ejs', 'str'),
    '_private/tree.ejs': `${UPPER}${call('tree.ejs', 'value')}`,
    '_private/ping.ejs': `${UPPER}${call('pong.ejs', 'value')}`,
    '_private/pong.ejs': call('ping.ejs', 'value'),
  })
  assert.equal(check(), '')
  for (const value of ['num', 'str', 'num', 'str']) {
    assert.doesNotMatch(check({ 'index.ejs': call('tree.ejs', value), 'other.ejs': call('ping.ejs', value) }), /2304/)
  }
  // 호출자를 추가·삭제해도 같은 상태로 돌아와야 합니다.
  check({ 'third.ejs': call('tree.ejs', 'num') + call('pong.ejs', 'num') })
  check({ 'third.ejs': null })
})
