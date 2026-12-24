'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { after, test } = require('node:test')
const { PocketPagesLanguageServiceManager } = require('../packages/language-service/language-service')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-app-parameter-'))
after(() => fs.rmSync(root, { recursive: true, force: true }))
const app = path.join(root, 'apps', 'demo')
const file = path.join(app, 'pb_hooks', 'pages', '_private', 'book-data.js')
const typesPath = path.join(app, 'types.d.ts')
const aliases = `declare namespace types {
  type DemoApp = LaterApp | null
  type LaterApp = PocketBase | core.App
  type Finder = { findRecordById(collection: string, id: string): any }
  type AppOrFinder = PocketBase | Finder
}
`
for (const [filePath, text] of [
  [file, ''],
  [typesPath, aliases],
  [path.join(app, 'pb_hooks', 'pages', '+config.js'), 'module.exports = {}\n'],
  [
    path.join(app, 'pb_data', 'types.d.ts'),
    `declare namespace core { interface App { findRecordById(collection: string, id: string): any; runInTransaction(run: (txApp: core.App) => void): void } }
interface PocketBase extends core.App {}
declare var $app: PocketBase\n`,
  ],
  [path.join(app, 'pb_schema.json'), JSON.stringify([{ id: 'b1', name: 'books', fields: [{ name: 'title', type: 'text' }] }])],
]) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, text)
}

const createService = () => new PocketPagesLanguageServiceManager().getServiceForFile(file)
const getTypos = (text, service = createService(), filePath = file) =>
  service
    .getDiagnostics(filePath, text)
    .filter((entry) => ['pp-schema-collection', 'pp-schema-field'].includes(entry.code))
    .map((entry) => text.slice(entry.start, entry.end))
const run = (type, body) => `/**\n * 책을 찾습니다.\n * @param {${type}} app DB 앱\n */\nfunction run(app) {\n${body}\n}\nmodule.exports = { run }\n`
const typos = "app.findRecordById('boks', '1')\nconst item = app.findRecordById('books', '1')\nitem.get('titel')"

test('JSDoc으로 앱 타입을 받은 인자의 컬렉션·필드 오타를 찾는다', () => {
  for (const type of ['PocketBase', 'core.App', 'PocketBase | core.App', 'typeof $app', 'types.LaterApp', 'types.DemoApp']) {
    assert.deepEqual(getTypos(run(type, typos)).sort(), ['boks', 'titel'], type)
  }
  assert.deepEqual(getTypos(run('types.DemoApp', "app.findRecordById('books', '1').get('title')")), [])
})

test('받은 앱으로 연 트랜잭션 안에서도 오타를 찾는다', () => {
  const body = `app.runInTransaction(function (txApp) {\n${typos.replaceAll('app.', 'txApp.')}\n})`
  assert.deepEqual(getTypos(run('types.DemoApp', body)).sort(), ['boks', 'titel'])
  assert.deepEqual(getTypos(run('types.Finder', body)), [])
})

test('EJS 함수가 별칭으로 받은 앱에서도 오타를 찾는다', () => {
  const page = path.join(app, 'pb_hooks', 'pages', 'index.ejs')
  const inPage = (type) => `<script server>\n${run(type, typos).replace(/module.*/, '')}\n</script>`
  assert.deepEqual(getTypos(inPage('types.DemoApp'), createService(), page).sort(), ['boks', 'titel'])
  assert.deepEqual(getTypos(inPage('types.Finder'), createService(), page), [])
})

test('앱이 아닌 타입이나 이름만 같은 안쪽 변수는 검사하지 않는다', () => {
  for (const type of ['any', 'types.Finder', 'types.AppOrFinder', 'other.DemoApp']) {
    assert.deepEqual(getTypos(run(type, typos)), [], type)
  }
  assert.deepEqual(getTypos(run('types.DemoApp', `return [].map(function (app) {\n${typos}\n})`)), [])
})

test('types.d.ts의 타입 별칭이 바뀌면 같은 서비스에서도 반영한다', (t) => {
  t.after(() => fs.writeFileSync(typesPath, aliases))
  const service = createService()
  const text = run('types.NewApp', typos)
  assert.deepEqual(getTypos(text, service), [])
  fs.writeFileSync(typesPath, aliases.replace('LaterApp =', 'NewApp = PocketBase\n  type LaterApp ='))
  assert.deepEqual(getTypos(`${text}\n`, service).sort(), ['boks', 'titel'])
})
