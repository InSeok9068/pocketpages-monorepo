'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { after, test } = require('node:test')
const { PocketPagesLanguageServiceManager } = require('../packages/language-service/language-service')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-app-method-'))
after(() => fs.rmSync(root, { recursive: true, force: true }))
const app = path.join(root, 'apps', 'demo')
const pages = path.join(app, 'pb_hooks', 'pages')
const script = path.join(pages, '_private', 'book-data.js')
const page = path.join(pages, 'index.ejs')
const hook = path.join(app, 'pb_hooks', 'books.pb.js')
const typesPath = path.join(app, 'pb_data', 'types.d.ts')
// 실제 PocketBase 선언처럼 App은 아무 이름이나 허용한다.
const pbTypes = `type excludeHooks<Type> = { [Property in keyof Type as Exclude<Property, \`on\${string}\`>]: Type[Property] }
interface PocketBase extends excludeHooks<pocketbase.PocketBase> {}
declare var $app: PocketBase
declare namespace core {
  interface Collection { id: string; name: string }
  interface Record { id: string; get(key: string): any; set(key: string, value: any): void; collection(): Collection; tableName(): string }
  interface App {
    [key: string]: any
    save(model: any): void
    onServe(): any
    findRecordById(collection: any, id: string): Record
    runInTransaction(run: (txApp: App) => void): void
  }
}
declare namespace pocketbase {
  type _base = core.App
  interface PocketBase extends _base {}
  interface PocketBase { start(): void }
}
`
const field = (name) => ({ name, type: 'text' })
for (const [filePath, text] of [
  [script, ''],
  [page, ''],
  [hook, ''],
  [typesPath, pbTypes],
  [
    path.join(app, 'types.d.ts'),
    `declare namespace types {
  type DemoApp = PocketBase | null
  type BookRecord = core.Record
  interface ReadableRecord { get(name: string): any }
  interface WritableRecord extends ReadableRecord { set(name: string, value: any): void }
  interface Settings { get(name: string): any }
}\n`,
  ],
  [path.join(app, 'pocketpages-globals.d.ts'), 'declare function resolve(name: string): any\n'],
  [
    path.join(app, 'pb_schema.json'),
    JSON.stringify([
      { id: 'b1', name: 'books', fields: [field('title')] },
      { id: 'u1', name: 'users', fields: [field('email')] },
    ]),
  ],
]) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, text)
}

const createService = () => new PocketPagesLanguageServiceManager().getServiceForFile(script)
const sharedService = createService()
/** 새 경고만 표시된 글자로 돌려준다. */
const getTypos = (filePath, text, service = sharedService) =>
  service
    .getDiagnostics(filePath, text)
    .filter((entry) => ['pp-app-method', 'pp-schema-field'].includes(entry.code))
    .map((entry) => text.slice(entry.start, entry.end))
const typed = (type, body) =>
  `/**\n * 값을 처리합니다.\n * @param {${type}} value 값\n */\nfunction run(value) {\n${body}\n}\nmodule.exports = { run }\n`
const inPage = (body) => `<script server>\n${body}\n</script>\n<p>끝</p>`

test('앱에 없는 메서드 이름을 JS, EJS, hook에서 찾는다', () => {
  assert.deepEqual(getTypos(script, '$app.savee({})\n$app.save({})'), ['savee'])
  assert.deepEqual(getTypos(page, inPage('$app.savee({})\n$app.save({})')), ['savee'])
  assert.deepEqual(getTypos(page, '<p><%= $app.savee({}) %></p>'), ['savee'])
  assert.deepEqual(getTypos(hook, '$app.savee({})'), ['savee'])

  const [diagnostic] = createService().getDiagnostics(script, '$app.savee({})')
  assert.equal(diagnostic.code, 'pp-app-method')
  assert.equal(diagnostic.fixes[0].edits[0].newText, 'save')
})

test('인자로 받은 앱과 트랜잭션 앱의 메서드 이름도 찾는다', () => {
  const body = 'value.savee({})\nvalue.runInTransaction(function (txApp) { txApp.savee({}); txApp.save({}) })'
  assert.deepEqual(getTypos(script, typed('types.DemoApp', body)), ['savee', 'savee'])
  assert.deepEqual(getTypos(page, inPage(typed('types.DemoApp', body).replace(/module.*/, ''))), ['savee', 'savee'])
  assert.deepEqual(getTypos(script, typed('types.Settings', body)), [])
  assert.deepEqual(
    getTypos(script, typed('types.DemoApp', '[].forEach(function (value) { value.savee() })')),
    [],
    '이름만 같은 안쪽 변수'
  )
})

test('선언된 메서드와 존재 여부 확인은 경고하지 않는다', () => {
  assert.deepEqual(getTypos(script, '$app.start()\n$app.onServe()\n$app.toString()\n$app.extra?.()\nif ($app.extra) {}'), [])
})

test('레코드 인자에서 어떤 컬렉션에도 없는 필드를 찾는다', () => {
  const body = "value.get('titel')\nvalue.get('title')\nvalue.get('email')\nvalue.get('id')\nvalue.get('expand')"
  for (const type of ['core.Record', 'Record', 'core.Record | null', 'types.BookRecord', 'types.ReadableRecord']) {
    assert.deepEqual(getTypos(script, typed(type, body)), ['titel'], type)
    assert.deepEqual(getTypos(page, inPage(typed(type, body).replace(/module.*/, ''))), ['titel'], `EJS ${type}`)
  }
  assert.deepEqual(getTypos(script, typed('types.WritableRecord', "value.set('titel', 1)\nvalue.set('title', 1)")), ['titel'])

  const text = typed('core.Record', "value.get('titel')")
  assert.equal(createService().getDiagnostics(script, text)[0].fixes[0].edits[0].newText, 'title')
})

test('레코드가 아닌 인자의 get은 검사하지 않는다', () => {
  for (const type of ['any', 'types.Settings', 'Record<string, any>', 'Map<string, any>', 'core.Record | types.Settings']) {
    assert.deepEqual(getTypos(script, typed(type, "value.get('titel')")), [], type)
  }
  assert.deepEqual(getTypos(script, typed('core.Record', "[].map(function (value) { return value.get('titel') })")), [])
})

test('앱 선언이 바뀌면 같은 서비스에서도 반영한다', (t) => {
  t.after(() => fs.writeFileSync(typesPath, pbTypes))
  const service = createService()
  assert.deepEqual(getTypos(script, '$app.backup()', service), ['backup'])
  fs.writeFileSync(typesPath, pbTypes.replace('save(model', 'backup(): void\n    save(model'))
  service.invalidateManagedFile(typesPath)
  assert.deepEqual(getTypos(script, '$app.backup()\n', service), [])
})

test('앱과 트랜잭션 앱의 const 별칭에서 메서드와 스키마를 검사한다', () => {
  const body = `const db = value
const store = db
store.savee({})
store.findRecordById('boooks', '1')
const book = db.findRecordById('books', '1')
book.get('titel')
db.runInTransaction(function (tx) {
  const writer = tx
  writer.savee(book)
  writer.save(book)
})`
  const js = typed('types.DemoApp', body)
  for (const [file, text] of [[script, js], [page, inPage(js.replace(/module.*/, ''))], [hook, js]]) {
    const diagnostics = sharedService.getDiagnostics(file, text)
    const errors = diagnostics.filter((d) => ['pp-app-method', 'pp-schema-collection', 'pp-schema-field', 'pp-transaction-app'].includes(d.code))
    assert.deepEqual(errors.map((d) => text.slice(d.start, d.end)).sort(), ['boooks', 'savee', 'savee', 'titel'], file)
  }
  assert.deepEqual(getTypos(script, 'const db = $app\ndb.savee()\nfunction run(db) { db.custom() }'), ['savee'])
})

test('주입된 앱과 별칭의 트랜잭션에서 바깥 앱만 경고한다', () => {
  const js = typed('types.DemoApp', `const db = value
db.runInTransaction(function (tx) {
  const writer = tx
  writer.save({})
  value.save({})
  db.save({})
  function other(db) { db.save({}) }
  function shadow({ db }) { db.save({}) }
  for (const db of []) { db.save({}) }
  try {} catch (db) { db.save({}) }
  { const db = writer; db.save({}) }
  writer.runInTransaction(inner => { tx.save({}); inner.save({}) })
  { const tx = {}; db.save({}) }
})`)
  for (const [file, text] of [[script, js], [page, inPage(js.replace(/module.*/, ''))], [hook, js]]) {
    const diagnostics = sharedService.getDiagnostics(file, text).filter((d) => d.code === 'pp-transaction-app')
    assert.deepEqual(diagnostics.map((d) => [text.slice(d.start, d.end), d.fixes?.[0].edits[0].newText]),
      [['value', 'tx'], ['db', 'tx'], ['tx', 'inner'], ['db', undefined]], file)
  }
  const other = typed('types.Settings', 'value.runInTransaction(tx => { value.save({}) })')
  assert.ok(!sharedService.getDiagnostics(script, other).some((d) => d.code === 'pp-transaction-app'))
})
