'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { PocketPagesLanguageServiceManager } = require('../packages/language-service/language-service')

const normalize = (filePath) => filePath.replace(/\\/g, '/').replace(/^[A-Z]:/, (drive) => drive.toLowerCase())

/** 임시 앱을 만든다. 파일 경로는 pb_hooks 기준이다. */
function createApp(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-refactor-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const app = path.join(root, 'apps', 'demo')
  const hooks = path.join(app, 'pb_hooks')
  const write = (filePath, text) => {
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(filePath, text)
  }
  write(path.join(app, 'pb_schema.json'), '[]')
  write(path.join(hooks, 'pages', '+config.js'), 'module.exports = {}\n')
  for (const [file, text] of Object.entries(files)) write(path.join(hooks, file), text)
  const getService = () => new PocketPagesLanguageServiceManager().getServiceForFile(path.join(hooks, 'pages', 'index.ejs'))
  return { hooks, getService }
}

/** 파일이나 폴더를 옮기고 수정까지 적용한 뒤, 내용이 바뀐 파일만 돌려준다. */
function move(t, files, from, to, { afterMove = false } = {}) {
  const { hooks, getService } = createApp(t, files)
  const oldPath = path.join(hooks, from)
  const newPath = path.join(hooks, to)
  const moveOnDisk = () => {
    fs.mkdirSync(path.dirname(newPath), { recursive: true })
    fs.renameSync(oldPath, newPath)
  }
  if (afterMove) moveOnDisk()
  const edits = getService().getFileRenameEdits(oldPath, newPath)
  if (!afterMove) moveOnDisk()

  const changed = {}
  for (const edit of [...edits].sort((left, right) => right.start - left.start)) {
    const name = normalize(path.relative(normalize(hooks), normalize(edit.filePath)))
    const current = changed[name] ?? fs.readFileSync(path.join(hooks, name), 'utf8')
    changed[name] = current.slice(0, edit.start) + edit.newText + current.slice(edit.end)
  }
  return changed
}

test('pages 밖 폴더의 이름을 바꾸면 require 경로가 따라간다', (t) => {
  const files = {
    'jobs.pb.js': "require(`${__hooks}/jobs/send.js`)\nrequire(__hooks + '/jobs/send.js')\n",
    'jobs/send.js': "require('./log')\nrequire('../lib/util')\n",
    'jobs/log.js': 'module.exports = {}\n',
    'lib/util.js': "require('../jobs/log')\n",
    'pages/_private/view.js': "require('../../jobs/log.js')\n",
  }
  for (const afterMove of [false, true]) {
    assert.deepEqual(move(t, files, 'jobs', 'tasks', { afterMove }), {
      'jobs.pb.js': "require(`${__hooks}/tasks/send.js`)\nrequire(__hooks + '/tasks/send.js')\n",
      'lib/util.js': "require('../tasks/log')\n",
      'pages/_private/view.js': "require('../../tasks/log.js')\n",
    })
  }
})

test('옮긴 파일 자신의 상대 require도 고친다', (t) => {
  const files = {
    'pages/_private/data.js': "require('./view')\nrequire('./lib')\nrequire(__hooks + '/lib/util.js')\nrequire('node:fs')\n",
    'pages/_private/view.js': "require('./data')\n",
    'pages/_private/lib/index.js': 'module.exports = {}\n',
    'lib/util.js': 'module.exports = {}\n',
  }
  for (const afterMove of [false, true]) {
    assert.deepEqual(move(t, files, 'pages/_private/data.js', 'pages/_private/book/data.js', { afterMove }), {
      'pages/_private/book/data.js': "require('../view')\nrequire('../lib/index')\nrequire(__hooks + '/lib/util.js')\nrequire('node:fs')\n",
      'pages/_private/view.js': "require('./book/data')\n",
    })
  }
  assert.deepEqual(move(t, files, 'pages/_private/view.js', 'pages/_private/list.js'), {
    'pages/_private/data.js': files['pages/_private/data.js'].replace('./view', './list'),
  })
})

test('더 넓은 동적 라우트가 있어도 정적 라우트 링크는 새 이름을 따라간다', (t) => {
  const files = {
    'pages/works/create.ejs': 'a',
    'pages/works/[workId].ejs': 'b',
    'pages/index.ejs': '<a href="/works/create">c</a><a href="/works/3">d</a>',
  }
  assert.deepEqual(move(t, files, 'pages/works/create.ejs', 'pages/works/new.ejs'), {
    'pages/index.ejs': '<a href="/works/new">c</a><a href="/works/3">d</a>',
  })
})

/** «»로 표시한 부분을 partial로 추출한 결과를 돌려준다. */
function extract(t, marked, name = 'part', files = {}) {
  const text = marked.replace(/[«»]/g, '')
  const { hooks, getService } = createApp(t, { ...files, 'pages/shop/index.ejs': text })
  const range = { start: marked.indexOf('«'), end: marked.indexOf('»') - 1 }
  return getService().getExtractPartialEdits(path.join(hooks, 'pages/shop/index.ejs'), text, range, name)
}

test('partial 추출은 바깥 값만 정확히 넘긴다', (t) => {
  for (const [marked, locals] of [
    ['<% items.forEach(function (item) { %>«<li><%= item.name %></li>»<% }) %>', ['item']],
    ['<script server>const title = 1</script>«<h1><%= encodeURIComponent(title) %></h1>»', ['title']],
    ['<% const item = 1 %>«<% [2].forEach(function (item) { %><%= item %><% }) %><%= item %>»', ['item']],
    ['<% const o = { b: 5 } %>«<% const { b: q } = o %><%= q + o.b %>»', ['o']],
    ['<% const a = 1 %>«<%= JSON.stringify({ a, z: 2 }) %>»', ['a']],
    ['«<% if (typeof flag !== "undefined" && flag) { %>on<% } %>»', []],
    ['«<% for (const v of [1, 2]) { if (v === 1) continue; %><%= v %><% } %>»', []],
    ['<p>«plain»</p>', []],
  ]) {
    const result = extract(t, marked)
    assert.equal(result.ok, true, marked)
    assert.deepEqual(result.locals, locals, marked)
  }
})

test('옮기면 동작이 달라지는 선택은 추출을 거부한다', (t) => {
  for (const [marked, message] of [
    ['«<% if (user) { %>a»<% } %>', /complete block/],
    ['<% if (user) { %>«a<% } else { %>b»<% } %>', /complete block/],
    ['<%= «name» %>', /whole EJS tags/],
    ['«x<%= na»me %>', /whole EJS tags/],
    ['«<% const total = 3 %><%= total %>»<%= total %>', /outside it: total/],
    ['<% let count = 0 %>«<% count += 1 %>»<%= count %>', /outside it: count/],
    ['<% let count = 0 %>«<% count++ %>»', /outside it: count/],
    ['<% for (const v of [1, 2]) { %>«<% if (v === 1) continue %>»<% } %>', /return, break, or continue/],
    ['«<% if (done) return %>»a', /return, break, or continue/],
  ]) {
    const result = extract(t, marked)
    assert.equal(result.ok, false, marked)
    assert.match(result.message, message, marked)
  }
  for (const name of ["it's", 'a"b', 'a`b', 'a>b', '../card']) {
    assert.match(extract(t, '«a»', name).message, /relative EJS partial name/, name)
  }
  assert.equal(extract(t, '«a»', 'cards/책 카드').requestPath, 'cards/책 카드.ejs')
  const shadowed = extract(t, '«a»', 'card', { 'pages/_private/card.ejs': 'root' })
  assert.match(shadowed.message, /already has a partial/)
})

test('프로토콜을 생략한 외부 주소는 라우트로 검사하지 않는다', (t) => {
  const text = '<a href="//cdn.example.com/x">a</a><a href="/missing">b</a>'
  const { hooks, getService } = createApp(t, { 'pages/index.ejs': text })
  const diagnostics = getService().getDiagnostics(path.join(hooks, 'pages/index.ejs'), text)
  assert.deepEqual(
    diagnostics.filter((entry) => entry.code === 'pp-unresolved-route-path').map((entry) => text.slice(entry.start, entry.end)),
    ['/missing']
  )
})

test('VS Code 확장은 pages 밖의 스크립트와 폴더 이름 변경도 서버에 요청한다', () => {
  const source = fs.readFileSync(path.join(__dirname, '../packages/vscode-pocketpages/index.js'), 'utf8')
  const body = /function isManagedRenameTargetPath\(filePath\) \{([\s\S]*?)\n\}/.exec(source)[1]
  const isManaged = new Function('filePath', 'path', 'normalizeDocumentPath', 'getCachedAppRoot', body)
  const check = (filePath) => isManaged(`/apps/demo/${filePath}`, path, normalize, () => '/apps/demo')
  for (const file of ['pb_hooks/jobs', 'pb_hooks/jobs/send.js', 'pb_hooks/pages/a.ejs']) assert.equal(check(file), true, file)
  for (const file of ['pb_hooks/jobs/readme.md', 'pb_data/data.db', 'src/jobs']) assert.equal(check(file), false, file)
})
