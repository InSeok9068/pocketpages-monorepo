'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { after, test } = require('node:test')
const { PocketPagesLanguageServiceManager } = require('../packages/language-service/language-service')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-ejs-function-'))
after(() => fs.rmSync(root, { recursive: true, force: true }))
const app = path.join(root, 'apps', 'demo')
const page = path.join(app, 'pb_hooks', 'pages', 'index.ejs')
for (const [filePath, text] of [
  [page, ''],
  [path.join(app, 'types.d.ts'), 'declare namespace types { interface Book { title: string } }\n'],
  // 실제 PocketBase 선언처럼 Collection은 core에만 둔다.
  [
    path.join(app, 'pb_data', 'types.d.ts'),
    `declare namespace core {
  interface Collection { id: string; name: string; fields: string[] }
  interface Record { id: string; get(key: string): any; set(key: string, value: any): void; collection(): Collection; tableName(): string }
  interface App { findRecordById(collection: any, id: string): Record }
}
declare namespace pocketbase { interface PocketBase extends core.App {} }
interface PocketBase extends pocketbase.PocketBase {}
declare var $app: PocketBase\n`,
  ],
  [path.join(app, 'pocketpages-globals.d.ts'), 'declare function resolve(name: string): any\n'],
  [path.join(app, 'pb_schema.json'), JSON.stringify([{ id: 'b1', name: 'books', fields: [{ name: 'title', type: 'text' }] }])],
  [
    path.join(app, 'pb_hooks', 'pages', '_private', 'lib.js'),
    '/**\n * @param {core.Record} record 책\n * @param {string} label 이름\n */\nfunction save(record, label) { return label }\nmodule.exports = { save }\n',
  ],
]) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, text)
}

/** 진단을 `코드 표시된 글자` 형태로 돌려준다. */
function check(body) {
  const text = `<script server>\n${body}\n</script>\n<p>끝</p>`
  const service = new PocketPagesLanguageServiceManager().getServiceForFile(page)
  return service.getDiagnostics(page, text).map((entry) => `${entry.code} ${text.slice(entry.start, entry.end)}`)
}

test('EJS 함수의 @param과 @returns 타입을 정확한 위치에서 검사한다', () => {
  for (const [body, expected] of [
    ['/** @param {types.Book} book 책 */\nfunction run(book) { return book.titel }', '2551 titel'],
    ['/** @param {string} text 값 */\nconst run = (text) => text.nope()', '2339 nope'],
    ['/** @param {string} text 값 */\nfunction run(text) { return text }\nrun(123)', '2345 123'],
    ["/** @returns {number} 값 */\nfunction run() { return 'x' }", '2322 return'],
    ['/** @returns {types.Book} 책 */\nfunction run() { return null }\nrun().titel', '2551 titel'],
    ['/** @param {types.Nope} book 책 */\nfunction run(book) { return book }', '2694 Nope'],
    ['/** @param {{ size: number }} options 옵션 */\nfunction run({ size }) { return size.nope }', '2339 nope'],
  ]) {
    assert.deepEqual(check(body), [expected], body)
  }
})

test('tsc가 허용하는 JSDoc 표기는 경고하지 않는다', () => {
  for (const body of [
    '/**\n * @param {string} a 값\n * @param {string} [b] 값\n */\nfunction run(a, b) { return a + b }\nrun("x")',
    '/**\n * @param {string} a 값\n * @param {string=} b 값\n */\nfunction run(a, b) { return a + b }\nrun("x")',
    '/**\n * @param {string} [a] 값\n * @param {string} b 값\n */\nfunction run(a, b) { return a + b }\nrun("x", "y")',
    '/** @param {number} [size] 크기 */\nfunction run(size = 1) { return size }\nrun()',
    '/** @param {object} query 쿼리 */\nfunction run(query) { return query.page }\nrun({ page: 1 })',
    '/**\n * @param {object} query 쿼리\n * @param {string} query.page 쪽\n */\nfunction run(query) { return query.page }',
    '/** @param {Record} record 책 */\nfunction run(record) { return record.get("title") }',
    '/** @param {Record<string, number>} counts 개수 */\nfunction run(counts) { return counts.a.toFixed() }',
    '/** @param {string} text 값 */\nconst run = text => text\nrun("x")',
  ]) {
    assert.deepEqual(check(body), [], body)
  }
})

test('조회한 레코드를 core.Record 인자에 넘겨도 경고하지 않는다', () => {
  const record = "$app.findRecordById('books', '1')"
  assert.deepEqual(check(`resolve('lib').save(${record}, 'x')`), [])
  assert.deepEqual(check(`resolve('lib').save(${record}, 1)`), ['2345 1'])
  assert.deepEqual(check(`/** @param {core.Record | null} record 책 */\nfunction run(record) { return record }\nrun(${record})`), [])
})
