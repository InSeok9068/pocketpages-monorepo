'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { URI } = require('vscode-uri')
const { PocketPagesLanguageCore } = require('../packages/language-core/language-core')

const lib = 'pages/_private/lib.js'
const page = 'pages/index.ejs'
const source = 'function load() { return 42 }\nmodule.exports = { load }\n'
const server = (body) => `<script server>\n${body}\n</script>`

/** 임시 앱에서 이름을 바꾸고, 바뀐 파일의 내용이나 거부 이유를 돌려준다. */
function rename(t, files, name, offset, newName) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-rename-'))
  const app = path.join(root, 'apps', 'demo')
  const hooks = path.join(app, 'pb_hooks')
  const write = (filePath, text) => {
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(filePath, text)
  }
  write(path.join(app, 'pb_schema.json'), '[]')
  write(path.join(app, 'pb_data', 'types.d.ts'), '')
  write(path.join(app, 'types.d.ts'), 'declare namespace types {}')
  write(path.join(app, 'pocketpages-globals.d.ts'), 'declare function resolve(name: string): any\ndeclare const __hooks: string')
  for (const [file, text] of Object.entries(files)) write(path.join(hooks, file), text)

  const core = new PocketPagesLanguageCore()
  const uri = URI.file(path.join(hooks, name)).toString()
  t.after(() => {
    core.closeDocument(uri)
    core.manager.pruneIdleServices({ idleServiceTtlMs: 0 })
    fs.rmSync(root, { recursive: true, force: true })
  })
  core.openDocument({ uri, languageId: name.endsWith('.ejs') ? 'ejs' : 'javascript', version: 1, text: files[name] })
  core.prepareDocument(uri)
  const { service, filePath } = core.getDocumentContextByUri(uri)
  const result = service.getRenameEdits(filePath, files[name], offset, newName)
  if (!result.canRename) return { refused: result.localizedErrorMessage }
  const changed = {}
  for (const edit of [...result.edits].sort((left, right) => right.start - left.start)) {
    const target = path.relative(hooks, edit.filePath).replace(/\\/g, '/')
    const current = changed[target] ?? files[target]
    changed[target] = current.slice(0, edit.start) + edit.newText + current.slice(edit.end)
  }
  return changed
}

function run(files) {
  const module = { exports: {} }
  new Function('module', 'exports', files[lib])(module, module.exports)
  const body = files[page].replace('<script server>', '').replace('</script>', '')
  return new Function('resolve', body)(() => module.exports)
}

test('모듈 안의 다른 객체 키는 유지하고 export 키만 바꾼다', (t) => {
  const files = {
    [lib]: 'function load() { return 42 }\nconst data = { load }\nconst total = data.load() + load()\nmodule.exports = { load, total }\n',
    [page]: server("const { load, total } = resolve('lib')\nreturn [load(), total]"),
  }
  const expected = {
    [lib]: 'function fetchData() { return 42 }\nconst data = { load: fetchData }\nconst total = data.load() + fetchData()\nmodule.exports = { fetchData, total }\n',
    [page]: files[page].replaceAll('load', 'fetchData'),
  }
  assert.deepEqual(run(files), [42, 84])
  for (const [file, offset] of [[lib, files[lib].indexOf('load')], [lib, files[lib].lastIndexOf('load')], [page, files[page].lastIndexOf('load')]]) {
    const changed = rename(t, files, file, offset, 'fetchData')
    assert.deepEqual(changed, expected)
    assert.deepEqual(run(changed), [42, 84])
  }
})

test('export 형태가 달라도 키와 호출부가 함께 바뀐다', (t) => {
  const caller = server("return resolve('lib').load()")
  for (const [before, after] of [
    ['function load() { return 42 }\nmodule.exports = { load: load }', 'function fetchData() { return 42 }\nmodule.exports = { fetchData: fetchData }'],
    ["function load() { return 42 }\nmodule.exports = { 'load': load }", "function fetchData() { return 42 }\nmodule.exports = { 'fetchData': fetchData }"],
    ['function load() { return 42 }\nexports.load = load', 'function fetchData() { return 42 }\nexports.fetchData = fetchData'],
    ['module.exports.load = function () { return 42 }\nmodule.exports.load()', 'module.exports.fetchData = function () { return 42 }\nmodule.exports.fetchData()'],
    ['module.exports = { load() { return 42 } }', 'module.exports = { fetchData() { return 42 } }'],
  ]) {
    const changed = rename(t, { [lib]: before, [page]: caller }, lib, before.lastIndexOf('load'), 'fetchData')
    assert.deepEqual(changed, { [lib]: after, [page]: caller.replace('load', 'fetchData') })
    assert.equal(run(changed), 42)
  }
})

test('다른 이름으로 export한 지역 함수는 지역 이름만, 키는 호출부와 함께 바뀐다', (t) => {
  const text = 'function inner() { return 42 }\nmodule.exports = { load: inner }\n'
  const files = { [lib]: text, [page]: server("return resolve('lib').load()") }
  assert.deepEqual(rename(t, files, lib, text.indexOf('inner'), 'next'), { [lib]: text.replaceAll('inner', 'next') })
  assert.deepEqual(rename(t, files, lib, text.indexOf('load'), 'next'), {
    [lib]: text.replace('load', 'next'),
    [page]: files[page].replace('load', 'next'),
  })
})

test('pages 밖의 job이 쓰는 모듈 함수도 함께 바뀐다', (t) => {
  const job = "const lib = require(__hooks + '/pages/_private/lib.js')\nlib.load()\n"
  assert.deepEqual(rename(t, { [lib]: source, 'jobs/sync-job.js': job }, lib, source.indexOf('load'), 'fetchData'), {
    [lib]: source.replaceAll('load', 'fetchData'),
    'jobs/sync-job.js': job.replace('load', 'fetchData'),
  })
})

test('새 이름이 다른 변수와 충돌하면 거부한다', (t) => {
  for (const body of [
    "const { load } = resolve('lib')\nfunction run(fetchData) { return load() }",
    "const { load } = resolve('lib')\nconst fetchData = 1\nload()",
    "const { load } = resolve('lib')\n{ const fetchData = 1; load() }",
  ]) {
    assert.match(rename(t, { [lib]: source, [page]: server(body) }, lib, source.indexOf('load'), 'fetchData').refused, /conflict.*index\.ejs/)
  }
  for (const text of [
    server('const load = 1\nfunction run(next) { return load }'),
    server('const load = 1\nconst next = 2'),
    server('const load = 1\nfunction run() { const load = 2; return next }\nconst next = 3').replace('const load = 1\n', ''),
    `${server('const load = 1')}<% [1].forEach(function (next) { %><%= load %><% }) %>`,
  ]) {
    assert.match(rename(t, { [page]: text }, page, text.indexOf('load'), 'next').refused, /conflict/)
  }
  const both = 'function load() {}\nmodule.exports = { load, fetchData: 1 }'
  assert.match(rename(t, { [lib]: both }, lib, both.indexOf('load'), 'fetchData').refused, /already exports/)
})

test('같은 이름이 있어도 의미가 그대로면 바꾼다', (t) => {
  const text = server('const load = 1\nfunction run(next) { return next }\nconst data = { next: load }\nrun(data.next)')
  assert.deepEqual(rename(t, { [page]: text }, page, text.indexOf('load'), 'next'), { [page]: text.replaceAll('load', 'next') })
})

test('모듈을 간접적으로 써서 일부만 바뀔 수 있으면 거부한다', (t) => {
  for (const body of [
    "const lib = resolve('lib')\nlib['load']()",
    "const lib = resolve('lib')\nconst alias = lib\nalias.load()",
    "const lib = resolve('lib')\nconst { load } = lib\nload()",
    "const lib = resolve('lib')\nfunction use(input) { input.load() }\nuse(lib)",
    "const lib = resolve('lib')\nlet load\n;({ load } = lib)",
    "const { ...rest } = resolve('lib')\nrest.load()",
    "resolve('lib')['load']()",
    "const lib = resolve('lib')\nconst key = 'lo' + 'ad'\nlib[key]()",
  ]) {
    const { refused } = rename(t, { [lib]: source, [page]: server(body) }, lib, source.indexOf('load'), 'fetchData')
    assert.match(refused || '', /Renaming could miss/, body)
  }
  const passed = {
    [lib]: source,
    [page]: "<script server>\nconst lib = resolve('lib')\n</script>\n<%- include('card.ejs', { lib }) %>",
    'pages/_private/card.ejs': '<%= lib.load() %>',
  }
  assert.match(rename(t, passed, lib, source.indexOf('load'), 'fetchData').refused, /index\.ejs.*card\.ejs/)
  // 간접 사용이 있어도 추적하지 못한 멤버 접근이 없으면 바꿀 수 있다.
  const safe = server("const lib = resolve('lib')\nconsole.log(lib)\nlib.load()")
  assert.equal(rename(t, { [lib]: source, [page]: safe }, lib, source.indexOf('load'), 'fetchData')[page], safe.replace('.load', '.fetchData'))
})

test('모듈이 this로 자기 함수를 부르면 함께 바꾸고, 확실하지 않으면 거부한다', (t) => {
  const caller = server("return resolve('lib').run()")
  for (const text of [
    'module.exports = {\n  load() { return 42 },\n  run() { return this.load() },\n}',
    'module.exports = {\n  load: function () { return 42 },\n  run: function () { return [1].map(() => this.load())[0] },\n}',
    "exports.load = function () { return 42 }\nexports.run = function () { return this['load']() }",
  ]) {
    const files = { [lib]: text, [page]: caller }
    // 정의와 this로 읽는 곳 어디에서 시작해도 결과가 같다.
    for (const offset of [text.indexOf('load'), text.lastIndexOf('load')]) {
      const changed = rename(t, files, lib, offset, 'fetchData')
      assert.deepEqual(changed, { [lib]: text.replaceAll('load', 'fetchData') })
      assert.equal(run({ ...files, ...changed }), 42)
    }
  }
  for (const text of [
    'function load() { return 42 }\nfunction run() { return this.load() }\nmodule.exports = { load, run }',
    'module.exports = { load() { return 42 }, run() { const { load } = this; return load() } }',
    'module.exports = { load() { return 42 }, run() { const self = this; return self.load() } }',
    'module.exports = { load() { return 42 }, run(key) { return this[key]() } }',
    'module.exports = { load() { return 42 }, run() { return self.load() } }\nconst self = module.exports',
  ]) {
    assert.match(rename(t, { [lib]: text, [page]: caller }, lib, text.indexOf('load'), 'fetchData').refused, /lib\.js may read "load"/, text)
  }
  // 다른 객체나 class의 this는 관계가 없다.
  const other = 'module.exports = { load() { return new A().run() } }\nclass A { load() { return 42 } run() { return this.load() } }\nconst b = { load() {}, run() { this.load() } }'
  const changed = rename(t, { [lib]: other, [page]: server("return resolve('lib').load()") }, lib, other.indexOf('load'), 'fetchData')
  assert.equal(changed[lib], other.replace('load', 'fetchData'))
  assert.equal(run(changed), 42)
})

test('다시 대입되는 모듈 변수도 실행 순서와 상관없이 추적한다', (t) => {
  const rest = '\nreturn lib.load()'
  for (const body of [
    `let lib = resolve('lib')\nfunction clear() { lib = null }${rest}`,
    `let lib = resolve('lib')\nif (false) { lib = null }${rest}`,
    `let lib = null\ntry { lib = resolve('lib') } catch (error) { lib = undefined }${rest}`,
    "let lib\nfunction run() { return lib.load() }\nfunction init() { lib = resolve('lib') }\ninit()\nreturn run()",
    "function run() { let lib = null; if (true) { lib = resolve('lib') } return lib.load() }\nreturn run()",
  ]) {
    const files = { [lib]: source, [page]: server(body) }
    const changed = rename(t, files, lib, source.indexOf('load'), 'fetchData')
    assert.deepEqual(changed, { [lib]: source.replaceAll('load', 'fetchData'), [page]: files[page].replace('.load', '.fetchData') }, body)
    assert.equal(run(changed), 42)
  }
  for (const body of [
    `let lib = resolve('lib')\nfunction set(value) { lib = value }${rest}`,
    `let lib = resolve('lib')\nif (true) { lib = resolve('other') }${rest}`,
    "let lib = {}\nfunction run() { return lib.load() }\nlib = resolve('lib')\nreturn run()",
  ]) {
    assert.match(rename(t, { [lib]: source, [page]: server(body) }, lib, source.indexOf('load'), 'fetchData').refused, /Renaming could miss/, body)
  }
})

test('context에서 꺼낸 resolve만 추적하고, 다른 함수일 수 있는 resolve는 거부한다', (t) => {
  for (const body of [
    "function run({ params, resolve }) { return resolve('lib').load() }\nreturn run({ resolve })",
    "const api = { resolve }\nfunction run() { const { resolve } = api; return resolve('lib').load() }\nreturn run()",
    "const api = { resolve }\nfunction run() { const resolve = api.resolve; return resolve('lib').load() }\nreturn run()",
  ]) {
    const files = { [lib]: source, [page]: server(body) }
    const changed = rename(t, files, lib, source.indexOf('load'), 'fetchData')
    assert.equal(changed[page], files[page].replace('.load', '.fetchData'), body)
    assert.equal(run(changed), 42)
  }
  const mixed = server("function run(resolve) { return resolve('lib').load() }\nresolve('lib').load()")
  assert.match(rename(t, { [lib]: source, [page]: mixed }, lib, source.indexOf('load'), 'fetchData').refused, /Renaming could miss/)
})

test('예약어로는 바꿀 수 없다', (t) => {
  const text = server('const load = 1\nload')
  for (const newName of ['class', 'await', 'let', 'arguments', 'undefined', 'a-b', '']) {
    assert.match(rename(t, { [lib]: source }, lib, source.indexOf('load'), newName).refused, /reserved name|Invalid identifier/)
    assert.match(rename(t, { [page]: text }, page, text.indexOf('load'), newName).refused, /reserved name|Invalid identifier/)
  }
  // `type`, `of`처럼 변수 이름으로 쓸 수 있는 단어는 허용한다.
  assert.deepEqual(rename(t, { [page]: text }, page, text.indexOf('load'), 'type'), { [page]: text.replaceAll('load', 'type') })
})

test('PocketBase와 PocketPages가 제공하는 이름은 바꾸지 않는다', (t) => {
  const globals = `declare function resolve(name: string): any
type SignUpOptions = { sendVerificationEmail?: boolean }
declare function signUp(email: string, options?: SignUpOptions | null): void
declare function signUpAny(options: SignUpOptions | { other: string }): void`
  const body = `const lib = require('./lib')
const item = new Record()
const sendLater = true
signUp('a', { sendVerificationEmail: false })
signUpAny({ sendVerificationEmail: sendLater })
const options = { retryCount: 1 }
lib.load(options.retryCount)`
  for (const file of [page, 'pages/_private/sign-up.js']) {
    const text = file === page ? server(body) : body
    const files = { [lib]: source, '../pocketpages-globals.d.ts': globals, [file]: text }
    const at = (name, from = 0) => rename(t, files, file, text.indexOf(name, from), 'renamed')
    assert.match(at('require').refused, /not declared in this file/, file)
    assert.ok(at('Record').refused, file)
    assert.match(at('signUp').refused, /pocketpages-globals\.d\.ts/, file)
    assert.match(at('sendVerificationEmail').refused, /pocketpages-globals\.d\.ts/, file)
    assert.match(at('sendVerificationEmail', text.indexOf('signUpAny')).refused, /pocketpages-globals\.d\.ts/, file)
    // 직접 만든 이름은 그대로 바꿀 수 있다.
    assert.deepEqual(at('sendLater'), { [file]: text.replaceAll('sendLater', 'renamed') })
    assert.deepEqual(at('retryCount'), { [file]: text.replaceAll('retryCount', 'renamed') })
  }
})
