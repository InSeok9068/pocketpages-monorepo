'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { after, test } = require('node:test')
const { PocketPagesLanguageServiceManager } = require('../packages/language-service/language-service')
const { buildProjectIndexReport } = require('../packages/language-service/project-index-report')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-schema-field-'))
after(() => fs.rmSync(root, { recursive: true, force: true }))
const app = path.join(root, 'apps', 'demo')
const page = path.join(app, 'pb_hooks', 'pages', 'index.ejs')
const field = (name, type = 'text', extra = {}) => ({ name, type, ...extra })
fs.mkdirSync(path.dirname(page), { recursive: true })
fs.writeFileSync(path.join(path.dirname(page), '+config.js'), 'module.exports = {}\n')
fs.writeFileSync(page, '')
fs.writeFileSync(
  path.join(app, 'pb_schema.json'),
  JSON.stringify([
    { id: 'b1', name: 'books', fields: [field('title'), field('meta', 'json'), field('author', 'relation', { collectionId: 'u1' })] },
    { id: 'u1', name: 'users', fields: [field('email'), field('team', 'relation', { collectionId: 't1' })] },
    { id: 't1', name: 'teams', fields: [field('label')] },
  ])
)

const server = (body) => `<script server>\n${body}\n</script>`

/** 필드 오타 진단을 `컬렉션.필드` 형태로 돌려준다. 표시 위치가 그 필드 글자인지도 확인한다. */
function getTypos(text) {
  const service = new PocketPagesLanguageServiceManager().getServiceForFile(page)
  return service
    .getDiagnostics(page, text)
    .filter((entry) => entry.code === 'pp-schema-field')
    .map((entry) => {
      const [, name, collection] = /Unknown field "(.+?)" for collection "(.+?)"/.exec(entry.message)
      assert.equal(text.slice(entry.start, entry.end), name)
      return `${collection}.${name}`
    })
}

const books = "$app.findRecordsByFilter('books', '')"

test('반복문과 switch 안에서도 레코드의 필드 오타를 찾는다', () => {
  for (const body of [
    `for (const item of ${books}) { item.get('titel') }`,
    `for (const item of ${books}) item.get('titel')`,
    `const list = ${books}\nfor (const item of list) if (item.get('titel')) dbg(1)`,
    `const list = ${books}\nfor (let i = 0; i < list.length; i += 1) { const item = list[i]; item.get('titel') }`,
    `const list = ${books}\nfor (let i = 0, item = list[0]; i < 1; i += 1) item.get('titel')`,
    `const list = ${books}\nfor (let item = list[0]; item.get('titel');) break`,
    `const list = ${books}\nfor (let item = list[0]; ; item.get('titel')) break`,
    `const list = ${books}\nfor (let item = list[0], title = item.get('titel'); ;) break`,
    `while (true) { const item = $app.findRecordById('books', '1'); item.get('titel') }`,
    `do { const item = $app.findRecordById('books', '1'); item.get('titel') } while (false)`,
    `switch (1) { case 1: { const item = $app.findRecordById('books', '1'); item.get('titel') } }`,
    `outer: for (const item of ${books}) { item.get('titel') }`,
  ]) {
    assert.deepEqual(getTypos(server(body)), ['books.titel'], body)
  }
  assert.deepEqual(getTypos(`<% for (const item of ${books}) { %><%= item.get('titel') %><% } %>`), ['books.titel'])
})

test('반복 변수가 바깥의 같은 이름과 섞이지 않는다', () => {
  for (const body of [
    `const item = $app.findRecordById('users', '1')\nfor (const item of ${books}) item.get('title')\nitem.get('email')`,
    `const item = $app.findRecordById('users', '1')\nfor (const item of [1]) item.get('title')`,
    `const item = $app.findRecordById('users', '1')\nfor (const item in {}) item.get('title')`,
    `const item = $app.findRecordById('users', '1')\nconst list = ${books}\nfor (let item = list[0]; item.get('title'); item.get('title')) break\nitem.get('email')`,
    `let item = null\nswitch (1) { case 1: item = $app.findRecordById('books', '1'); break; case 2: item.get('email') }`,
  ]) {
    assert.deepEqual(getTypos(server(body)), [], body)
  }
})

test('필터와 정렬에서 관계를 거친 필드 오타를 찾는다', () => {
  const find = (collection, filter, sort = '') =>
    server(`$app.findRecordsByFilter('${collection}', '${filter}', '${sort}', 1, 0)`)
  for (const [text, expected] of [
    [find('books', 'author.emial = 1'), ['users.emial']],
    [find('books', 'title = 1 && (author.team.lable ~ 1)'), ['teams.lable']],
    [find('books', 'autor.email = 1'), ['books.autor']],
    [find('users', 'books_via_author.titel ?= 1'), ['books.titel']],
    [find('users', 'books_via_autor.title ?= 1'), ['users.books_via_autor']],
    [find('books', '', '-author.emial,title'), ['users.emial']],
    [find('books', 'author.email = 1 && author.team.label:lower = 2', '-author.team.label,@random'), []],
    [find('users', 'books_via_author.title ?= 1 && books_via_author.author.team.label ?= 1'), []],
    [find('books', 'meta.any.key = 1 && @request.auth.nope = 1 && @collection.users.nope = 1'), []],
    [find('books', 'title = "author.emial = 1"'), []],
  ]) {
    assert.deepEqual(getTypos(text), expected, text)
  }
})

test('관계 필드의 자동 수정은 틀린 부분만 바꾼다', () => {
  const text = server("$app.findRecordsByFilter('books', 'author.emial = 1')")
  const service = new PocketPagesLanguageServiceManager().getServiceForFile(page)
  const [action] = service.getCodeActions(page, text, { start: 0, end: text.length })
  const [edit] = action.edits
  assert.equal(text.slice(0, edit.start) + edit.newText + text.slice(edit.end), text.replace('emial', 'email'))
})

test('index는 관계 경로를 지나가는 컬렉션별 필드로 기록한다', (t) => {
  fs.writeFileSync(page, server("$app.findRecordsByFilter('books', 'author.team.lable = 1', 'author.email')"))
  t.after(() => fs.writeFileSync(page, ''))
  const { fields } = buildProjectIndexReport({ appRoot: app }).schemaUsage
  assert.deepEqual(
    fields.map((entry) => `${entry.inferredCollectionName}.${entry.fieldName} ${entry.existsInSchema}`).sort(),
    ['books.author true', 'books.author true', 'teams.lable false', 'users.email true', 'users.team true']
  )
})
