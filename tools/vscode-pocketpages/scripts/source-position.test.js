'use strict'

const assert = require('node:assert/strict')
const { fork } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { URI } = require('vscode-uri')
const { PocketPagesLanguageCore } = require('../packages/language-core/language-core')

function createProject(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-position-'))
  const app = path.join(root, 'apps', 'demo')
  const pages = path.join(app, 'pb_hooks', 'pages')
  const write = (filePath, text) => {
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(filePath, text)
  }
  write(path.join(app, 'pb_schema.json'), '[]')
  write(path.join(app, 'pb_data', 'types.d.ts'), '')
  write(path.join(app, 'types.d.ts'), 'declare namespace types {\n  type Card = { title: string }\n}')
  write(path.join(app, 'pocketpages-globals.d.ts'), 'declare function resolve(name: string): any\ndeclare function include(name: string, locals?: any): string')
  for (const [name, text] of Object.entries(files)) write(path.join(pages, name), text)
  const core = new PocketPagesLanguageCore()
  const uri = (name) => URI.file(path.join(pages, name)).toString()
  t.after(() => {
    for (const name of Object.keys(files)) core.closeDocument(uri(name))
    core.manager.pruneIdleServices({ idleServiceTtlMs: 0 })
    fs.rmSync(root, { recursive: true, force: true })
  })
  function open(name) {
    const text = files[name]
    core.openDocument({ uri: uri(name), languageId: name.endsWith('.ejs') ? 'ejs' : 'javascript', version: 1, text })
    core.prepareDocument(uri(name))
    return { ...core.getDocumentContextByUri(uri(name)), text }
  }
  return {
    pages,
    uri,
    diagnose(name) {
      const { service, filePath, text } = open(name)
      return service.getDiagnostics(filePath, text).map((entry) => `${entry.code} ${text.slice(entry.start, entry.end)}`)
    },
    references(name, word) {
      const { service, filePath, text } = open(name)
      const result = service.getTypeScriptReferenceTargets(filePath, text, text.indexOf(word) + 1, { includeDeclaration: true })
      return result.locations.map((entry) => text.slice(entry.start, entry.end))
    },
    rename(name, word, newName) {
      const { service, filePath, text } = open(name)
      const result = service.getRenameEdits(filePath, text, text.indexOf(word) + 1, newName)
      if (!result.canRename) return { refused: result.localizedErrorMessage }
      const changed = {}
      for (const edit of [...result.edits].sort((left, right) => right.start - left.start)) {
        const target = path.relative(pages, edit.filePath).replace(/\\/g, '/')
        const current = changed[target] ?? files[target]
        changed[target] = current.slice(0, edit.start) + edit.newText + current.slice(edit.end)
      }
      return changed
    },
  }
}

test('JSDoc 타입이 붙은 변수 뒤의 오류도 정확한 위치에 표시한다', (t) => {
  const lines = ['<script server>', '/** @type {string[]} */', 'const list = []', '/** @type {Record<string, number>} */', 'const map = {}', 'const count = 1', 'count.toUpperCase()', 'missingName(list, map)', '</script>', '<p><%= nope %></p>']
  const project = createProject(t, { 'lf.ejs': lines.join('\n'), 'crlf.ejs': lines.join('\r\n') })
  for (const name of ['lf.ejs', 'crlf.ejs']) {
    assert.deepEqual(project.diagnose(name).sort(), ['2304 missingName', '2304 nope', '2339 toUpperCase'])
  }
})

test('잘못된 JSDoc 타입은 주석 안의 타입 이름에 표시한다', (t) => {
  const project = createProject(t, {
    'index.ejs': '<script server>\n/** @type {types.Missing} */\nconst first = {}\n/** @type {Unknown[]} */\nlet second = []\n</script>',
  })
  assert.deepEqual(project.diagnose('index.ejs'), ['2694 Missing', '2304 Unknown'])
})

test('JSDoc이 참조하는 변수의 참조와 이름 변경은 원본 글자만 가리킨다', (t) => {
  const text = [
    'const config = { a: 1 }',
    '/** @param {typeof config} input */',
    'function run(input) {',
    '  /** @type {typeof config} */',
    '  const other = input',
    '  return other',
    '}',
    'module.exports = { run }',
  ].join('\n')
  const project = createProject(t, { '_private/data.js': text })
  const references = project.references('_private/data.js', 'config')
  assert.equal(references.length, 3)
  assert.ok(references.every((entry) => entry === 'config'), JSON.stringify(references))
  assert.deepEqual(project.rename('_private/data.js', 'config', 'settings'), { '_private/data.js': text.replaceAll('config', 'settings') })
})

test('일부 파일만 바뀔 수 있는 이름 변경은 거부하고 완전한 변경은 허용한다', (t) => {
  const files = {
    'index.ejs': "<script server>\nconst board = resolve('data').readBoard()\nconst local = 1\n</script>\n<%- include('card.ejs', { cardTitle: board.boardName }) %><%= local %>",
    'other.ejs': "<script server>\nconst second = resolve('data').readBoard()\n/** @type {types.Card} */\nconst card = { title: second.boardName }\n</script>\n<%= card.title %>",
    '_private/card.ejs': '<p><%= cardTitle %></p>',
    '_private/data.js': "function readBoard() {\n  const state = { onlyHere: 1 }\n  state.onlyHere += 1\n  return { boardName: 'x' }\n}\nmodule.exports = { readBoard }\n",
  }
  const project = createProject(t, files)
  assert.match(project.rename('_private/card.ejs', 'cardTitle', 'next').refused, /index\.ejs/)
  assert.match(project.rename('index.ejs', 'cardTitle', 'next').refused, /card\.ejs/)
  assert.match(project.rename('_private/data.js', 'boardName', 'next').refused, /1 more file/)
  assert.match(project.rename('other.ejs', 'boardName', 'next').refused, /data\.js/)
  assert.match(project.rename('other.ejs', 'Card', 'Next').refused, /types\.d\.ts/)

  assert.deepEqual(project.rename('index.ejs', 'local', 'next'), { 'index.ejs': files['index.ejs'].replaceAll('local', 'next') })
  assert.deepEqual(project.rename('_private/data.js', 'onlyHere', 'next'), { '_private/data.js': files['_private/data.js'].replaceAll('onlyHere', 'next') })
  assert.deepEqual(
    project.rename('_private/data.js', 'readBoard', 'loadBoard'),
    Object.fromEntries(['_private/data.js', 'index.ejs', 'other.ejs'].map((name) => [name, files[name].replaceAll('readBoard', 'loadBoard')]))
  )
})

test('서버는 바꿀 수 없는 이름에는 null, 공유 이름에는 이유를 돌려준다', { timeout: 30000 }, async (t) => {
  const text = '<script server>\nconst list = [1]\nlist.concat([2])\n</script>\n<%= cardTitle %>'
  const project = createProject(t, { 'index.ejs': "<%- include('card.ejs', { cardTitle: 1 }) %>", '_private/card.ejs': text })
  const server = fork(path.join(__dirname, '../packages/language-server/server.js'), ['--node-ipc'], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  t.after(() => server.kill())
  const pending = new Map()
  server.on('message', (message) => {
    if (message.method) {
      if (message.id !== undefined) server.send({ jsonrpc: '2.0', id: message.id, result: null })
      return
    }
    pending.get(message.id)(message)
  })
  let nextId = 0
  const request = (method, params) =>
    new Promise((resolve) => {
      nextId += 1
      pending.set(nextId, resolve)
      server.send({ jsonrpc: '2.0', id: nextId, method, params })
    })
  const uri = project.uri('_private/card.ejs')
  await request('initialize', { processId: process.pid, rootUri: null, capabilities: {} })
  server.send({ jsonrpc: '2.0', method: 'initialized', params: {} })
  server.send({ jsonrpc: '2.0', method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'ejs', version: 1, text } } })
  const prepare = (line, character) => request('textDocument/prepareRename', { textDocument: { uri }, position: { line, character } })

  const builtin = await prepare(2, 6)
  assert.equal(builtin.error, undefined)
  assert.equal(builtin.result, null)
  assert.match((await prepare(4, 5)).error.message, /^"cardTitle" is also used in index\.ejs/)
  assert.equal((await prepare(1, 7)).result.placeholder, 'list')
})
