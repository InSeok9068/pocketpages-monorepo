import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

// 실행: node --test scripts/lint-pocketpages.test.mjs
const lintScript = fileURLToPath(new URL('./lint-pocketpages.js', import.meta.url))

const baseFiles = {
  'package.json': JSON.stringify({ name: 'fixture', dependencies: { pocketpages: '0.22.5', 'pocketpages-plugin-ejs': '0.2.0' } }),
  'pb_schema.json': JSON.stringify([
    {
      id: 'c_books',
      name: 'books',
      type: 'base',
      fields: [
        { id: 'f_id', name: 'id', type: 'text' },
        { id: 'f_title', name: 'title', type: 'text' },
        { id: 'f_owner', name: 'owner', type: 'text' },
        { id: 'f_created', name: 'created', type: 'autodate' },
      ],
    },
  ]),
  'pb_hooks/pages/+config.js': "module.exports = { plugins: ['pocketpages-plugin-ejs'] }\n",
  'pb_hooks/pages/_private/card.ejs': '<div><%= title %></div>\n',
}

/** 임시 서비스를 만들어 lint를 실행하고 규칙별 위반 위치를 돌려준다. */
function lintFixture(t, files, nodeArgs = []) {
  const serviceDir = mkdtempSync(path.join(tmpdir(), 'pocketpages-lint-'))
  t.after(() => rmSync(serviceDir, { recursive: true, force: true }))

  for (const [relativePath, content] of Object.entries({ ...baseFiles, ...files })) {
    const filePath = path.join(serviceDir, relativePath)
    mkdirSync(path.dirname(filePath), { recursive: true })
    writeFileSync(filePath, content)
  }

  const result = spawnSync(process.execPath, [...nodeArgs, lintScript, serviceDir], {
    encoding: 'utf8',
    env: { ...process.env, POCKETPAGES_LINT_DISABLE_CACHE: '1' },
  })
  assert.equal(result.error, undefined)

  const findings = new Map()
  let current = null
  for (const line of result.stdout.split(/\r?\n/)) {
    const header = /^\[(FAIL|WARN)\]\[[^\]]+\] (.+)$/.exec(line)
    if (header) {
      current = `${header[1]} ${header[2]}`
      findings.set(current, [])
      continue
    }

    const entry = /^ {2}.*?pb_hooks\/(?:pages\/)?([^:\s]+)(?::(\d+))?(?:[:\s]|$)/.exec(line)
    if (current && entry) {
      findings.get(current).push(entry[2] ? `${entry[1]}:${entry[2]}` : entry[1])
    } else if (!line.startsWith('  ')) {
      current = null
    }
  }

  return { status: result.status, stdout: result.stdout, findings }
}

/** 메시지 앞부분으로 규칙을 찾아 위반 위치 목록을 돌려준다. */
function locations(findings, messagePrefix) {
  const keys = [...findings.keys()].filter((key) => key.includes(messagePrefix))
  assert.ok(keys.length <= 1, `규칙 메시지가 여러 개와 일치함: ${messagePrefix}`)
  return keys.length ? findings.get(keys[0]) : []
}

/** 규칙별 위반 위치가 예상과 같은지 한꺼번에 확인한다. */
function assertLocations(findings, expected) {
  assert.deepEqual(Object.fromEntries(Object.keys(expected).map((message) => [message, locations(findings, message)])), expected)
}

test('위반 샘플은 규칙별로 정확한 위치에서 보고된다', (t) => {
  const { status, findings, stdout } = lintFixture(t, {
    'pb_hooks/pages/(site)/index.ejs': [
      '<script server>',
      "const book = $app.findRecordById('books', 'x')",
      'const t1 = book.title',
      "const rows = $app.findRecordsByFilter('bookz', 'title != \"\"', '', 10, 0)",
      "const v = book.get('titel')",
      "const list = $app.findRecordsByFilter('books', 'titel = {:t}', '-ownr', 10, 0, { t: 'a' })",
      'if (!book) {',
      "  redirect('/missing-page', { flash: 'hi' })",
      '}',
      '</script>',
      '<%- t1 %>',
      '<a href="/missing-page">x</a>',
      "<%- include('card', { request }) %>",
      "<%- include('/_private/card.ejs', { title: t1 }) %>",
      '',
    ].join('\n'),
    'pb_hooks/pages/(site)/+middleware.js': [
      'module.exports = function (api, next) {',
      '  if (api.request.auth) {',
      '    return',
      '  }',
      '}',
      '',
    ].join('\n'),
    'pb_hooks/pages/_private/book-service.js': [
      "const fs = require('fs')",
      "const fmt = new Intl.NumberFormat('ko-KR')",
      'async function later() { return 1 }',
      'function save(record) {',
      '  $app.runInTransaction((txApp) => {',
      '    $app.save(record)',
      '  })',
      '}',
      'module.exports = {',
      '  later: later,',
      '  save,',
      '}',
      '',
    ].join('\n'),
    'pb_hooks/pages/_private/roles/bad-role.js': [
      'module.exports = {',
      '  check(user, api) {',
      "    const r = $app.findRecordById('books', user.get('id'))",
      "    response.json(200, r)",
      '    return api.request && params.x && r',
      '  },',
      '}',
      '',
    ].join('\n'),
    'pb_hooks/pages/xapi/list.ejs': ['<script server>', 'response.json(200, { ok: true })', '</script>', ''].join('\n'),
    'pb_hooks/pages/api/+get.js': ['module.exports = function (api) {', "  api.redirect('/')", '  return', '}', ''].join('\n'),
  })

  assert.equal(status, 1, stdout)
  assert.deepEqual(locations(findings, 'Invalid include() path'), ['(site)/index.ejs:14'])
  assert.deepEqual(locations(findings, 'Invalid direct Record field access'), ['(site)/index.ejs:3'])
  assert.deepEqual(locations(findings, 'Invalid runInTransaction usage'), ['_private/book-service.js:6'])
  assert.deepEqual(locations(findings, 'Invalid JSVM async flow'), ['_private/book-service.js:3'])
  assert.deepEqual(locations(findings, 'Invalid JSVM require()'), ['_private/book-service.js:1'])
  assert.deepEqual(locations(findings, 'Invalid JSVM locale API usage'), ['_private/book-service.js:2'])
  assert.deepEqual(locations(findings, 'Invalid include() locals'), ['(site)/index.ejs:13'])
  assert.deepEqual(locations(findings, 'Invalid role DB lookup'), ['_private/roles/bad-role.js:3'])
  assert.deepEqual(locations(findings, 'Invalid role side effect'), ['_private/roles/bad-role.js:4'])
  assert.deepEqual(locations(findings, 'Invalid role request-context access'), ['_private/roles/bad-role.js:5'])
  assert.deepEqual(locations(findings, 'Invalid xapi JSON response'), ['xapi/list.ejs:2'])
  assert.deepEqual(locations(findings, 'Invalid api redirect'), ['api/+get.js:2'])
  assert.deepEqual(locations(findings, 'Invalid redirect flash option'), ['(site)/index.ejs:8'])
  assert.deepEqual(locations(findings, 'Invalid redirect() control flow'), ['(site)/index.ejs:8'])
  assert.deepEqual(locations(findings, 'Invalid route path'), ['(site)/index.ejs:8', '(site)/index.ejs:12'])
  assert.deepEqual(locations(findings, 'Invalid PocketBase collection name'), ['(site)/index.ejs:4'])
  assert.deepEqual(locations(findings, 'Invalid PocketBase record field name'), ['(site)/index.ejs:5'])
  assert.deepEqual(locations(findings, 'Invalid PocketBase filter field name'), ['(site)/index.ejs:6'])
  assert.deepEqual(locations(findings, 'Invalid PocketBase sort field name'), ['(site)/index.ejs:6'])
  assert.deepEqual(locations(findings, 'Invalid middleware control flow'), ['(site)/+middleware.js'])
  assert.deepEqual(locations(findings, 'Invalid raw EJS output'), ['(site)/index.ejs:11'])
  assert.deepEqual(locations(findings, 'Discouraged module.exports object style'), ['_private/book-service.js:10'])
})

test('toISOString() 값을 filter나 SQL에 바인딩하면 보고된다', (t) => {
  const { status, findings, stdout } = lintFixture(t, {
    'pb_hooks/pages/_private/date-data.js': [
      'function countSince(app, since) {',
      '  const today = new Date().toISOString().slice(0, 10)',
      '  const nowIso = new Date().toISOString()',
      "  app.db().newQuery('SELECT COUNT(*) AS n FROM books WHERE created >= {:today}').bind({ today: today })",
      "  app.findRecordsByFilter('books', 'created >= {:now}', '', 1, 0, { now: nowIso })",
      "  app.findFirstRecordByFilter('books', 'created >= \"' + since.toISOString() + '\"')",
      "  app.findRecordsByFilter('books', `created >= \"${nowIso}\"`, '', 1, 0)",
      "  return $dbx.exp('created < {:end}', { end: new Date().toISOString() })",
      '}',
      'module.exports = { countSince }',
      '',
    ].join('\n'),
    'pb_hooks/pages/(site)/index.ejs': [
      '<script server>',
      'const nowIso = new Date().toISOString()',
      "const rows = $app.findRecordsByFilter('books', 'created >= {:now}', '', 1, 0, { now: nowIso })",
      '</script>',
      '<div><%= rows.length %></div>',
      '',
    ].join('\n'),
  })

  assert.equal(status, 1, stdout)
  assert.deepEqual(locations(findings, 'Invalid PocketBase date binding').sort(), [
    '(site)/index.ejs:3',
    '_private/date-data.js:4',
    '_private/date-data.js:5',
    '_private/date-data.js:6',
    '_private/date-data.js:7',
    '_private/date-data.js:8',
  ])
})

test('주석·문자열·허용된 사용은 보고되지 않는다', (t) => {
  const { status, findings, stdout } = lintFixture(t, {
    'pb_hooks/pages/(site)/index.ejs': [
      '<script server>',
      '// fetch, setTimeout, await 는 주석일 뿐',
      "const label = 'please await the Promise'",
      "const book = $app.findFirstRecordByFilter('books', 'title != \"\"')",
      "const title = book.get('title')",
      '</script>',
      '<div><%= title %> <%= label %></div>',
      "<%- include('card', { title }) %>",
      '<a href="/">home</a>',
      '',
    ].join('\n'),
    'pb_hooks/pages/_private/roles/can-edit.js': [
      '// request, params, query, resolve() 없이 판단',
      'module.exports = {',
      '  canEdit(user, book, input) {',
      "    const note = 'redirect( response.json( $app.findRecordById('",
      '    /* $app.save(record) */',
      "    return user.get('id') === book.get('owner') && input.query !== '' && note !== '' && 'params' !== ''",
      '  },',
      '}',
      '',
    ].join('\n'),
    'pb_hooks/pages/_private/date-data.js': [
      "const { dateutil } = require('@pocketpages/utils')",
      'function stamp(record, app) {',
      '  const nowIso = new Date().toISOString()',
      "  record.set('title', nowIso)",
      "  app.findRecordsByFilter('books', 'created >= {:start}', '', 1, 0, { start: dateutil.dbStartOfDay(nowIso) })",
      "  return app.db().newQuery('SELECT 1 WHERE {:at} != \"\"').bind({ at: dateutil.toDbDateTime(new Date()) })",
      '}',
      'module.exports = { stamp }',
      '',
    ].join('\n'),
  })

  assert.deepEqual([...findings.keys()], [], stdout)
  assert.equal(status, 0, stdout)
})

test('lint는 스키마를 조회할 때마다 다시 읽지 않는다', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pocketpages-lint-reads-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const preload = path.join(dir, 'count-reads.cjs')
  writeFileSync(
    preload,
    `const fs = require('fs')
const read = fs.readFileSync
let count = 0
fs.readFileSync = function (file, ...args) {
  if (String(file).endsWith('pb_schema.json')) count += 1
  return read.call(this, file, ...args)
}
process.on('exit', () => console.log('schema reads: ' + count))
`
  )
  const countReads = (queryCount) => {
    const queries = Array.from({ length: queryCount }, (_, index) => `const b${index} = $app.findFirstRecordByFilter('books', 'title = "x"')\nb${index}.get('missing')\n`)
    const { stdout, findings } = lintFixture(t, { 'pb_hooks/pages/index.ejs': `<script server>\n${queries.join('')}</script>\n` }, ['--require', preload])
    assert.equal(locations(findings, 'FAIL Invalid PocketBase record field name').length, queryCount)
    return Number(/schema reads: (\d+)/.exec(stdout)[1])
  }
  assert.equal(countReads(20), countReads(1))
})

test('타입 별칭으로 주입한 앱의 트랜잭션에서 바깥 앱 사용을 찾는다', (t) => {
  const { findings } = lintFixture(t, {
    'types.d.ts': 'declare namespace types { type DemoApp = core.App }',
    'pb_hooks/pages/_private/store.js': [
      '/** @param {types.DemoApp} app */',
      'function run(app) {',
      '  const db = app',
      '  db.runInTransaction(tx => {',
      '    app.save({})',
      '    tx.save({})',
      '  })',
      '}',
    ].join('\n'),
  })
  assert.deepEqual(locations(findings, 'Invalid runInTransaction usage'), ['_private/store.js:5'])
})

test('pages 파일의 경로·출력·params 규칙 위반을 찾는다', (t) => {
  const { status, findings, stdout } = lintFixture(t, {
    'pb_hooks/pages/index.ejs': [
      '<script server>',
      "const good = resolve('book-service')",
      "const prefixed = resolve('/_private/book-service')",
      "const missing = resolve('no-such-service')",
      'const page = params.page',
      'const flash = params.__flash',
      "const token = env('TOKEN')",
      'const secret = process.env.SECRET',
      '/** @typedef {{ id: string }} LocalBook */',
      "const target = '/?__flash=done'",
      "const sender = createRealtimeSender('books')",
      'const run = (params) => params.id',
      '</script>',
      "<%- include('card', { title: page }) %>",
      "<%- include('no-such-card', { title: page }) %>",
      '<link href="<%= asset(\'/assets/app.css\') %>">',
      '<link href="<%= asset(\'/assets/none.css\') %>">',
      '<input data-bind:item-text>',
      '<input data-bind:itemText>',
      '',
    ].join('\n'),
    'pb_hooks/pages/assets/app.css': '',
    'pb_hooks/pages/_private/book-service.js': 'module.exports = {}\n',
  })

  assert.equal(status, 1, stdout)
  assertLocations(findings, {
    'Invalid resolve() path': ['index.ejs:3'],
    'Invalid resolve() target': ['index.ejs:4'],
    'Discouraged params query access': ['index.ejs:5'],
    'Invalid process.env usage': ['index.ejs:8'],
    'Discouraged local @typedef usage': ['index.ejs:9'],
    'Invalid flash handling': ['index.ejs:10'],
    'Discouraged Datastar backend realtime utility': ['index.ejs:11'],
    'Discouraged JS params binding': ['index.ejs:12'],
    'Invalid include() target': ['index.ejs:15'],
    'Invalid asset() target': ['index.ejs:17'],
    'Invalid Datastar attribute key': ['index.ejs:19'],
  })
})

test('pages의 파일 배치와 응답 규칙 위반을 찾는다', (t) => {
  const { status, findings, stdout } = lintFixture(t, {
    'pb_hooks/pages/+layout.ejs': '<html><body><%- slot %></body></html>\n',
    'pb_hooks/pages/+load.js': 'module.exports = function () { return {} }\n',
    'pb_hooks/pages/+middleware.js': ['module.exports = function (api, next) {', "  resolve('x')", '  next()', '}', ''].join('\n'),
    'pb_hooks/pages/books/+middleware.js': ['module.exports = function ({ resolve }, next) {', "  resolve('x')", '  next()', '}', ''].join('\n'),
    'pb_hooks/pages/books/+load.js': 'module.exports = function () { return {} }\n',
    'pb_hooks/pages/books/+config.js': 'module.exports = {}\n',
    'pb_hooks/pages/books/+page.js': 'module.exports = {}\n',
    'pb_hooks/pages/books/job.pb.js': "cronAdd('job', '* * * * *', () => {})\n",
    'pb_hooks/pages/books/helper.js': ['const label = 1', "const lib = require('./lib')", ''].join('\n'),
    'pb_hooks/pages/api/+layout.ejs': '<%- slot %>\n',
    'pb_hooks/pages/api/books.ejs': ['<script server>', 'response.json(200, {})', "response.html(200, '')", '</script>', ''].join('\n'),
    'pb_hooks/pages/xapi/books.ejs': ['<p>partial</p>', '<body></body>', ''].join('\n'),
    'pb_hooks/pages/_private/+get.js': 'module.exports = {}\n',
  })

  assert.equal(status, 1, stdout)
  assertLocations(findings, {
    'Invalid middleware resolve() usage': ['+middleware.js'],
    'Invalid nested +load.js layout': ['books/+load.js'],
    'Invalid +config.js placement': ['books/+config.js'],
    'Invalid +special file name': ['books/+page.js'],
    'Invalid pages file name': ['books/job.pb.js'],
    'Invalid PocketBase hook registration in pages code': ['books/job.pb.js:1'],
    'Invalid pages static .js usage': ['books/helper.js:2'],
    'Invalid layout placement': ['api/+layout.ejs'],
    'Invalid api response shape': ['api/books.ejs:3'],
    'Invalid xapi response shape': ['xapi/books.ejs:2'],
    'Invalid _private file placement': ['_private/+get.js'],
  })
})

test('_private 모듈과 partial의 규칙 위반을 찾는다', (t) => {
  const { status, findings, stdout } = lintFixture(t, {
    'pb_hooks/pages/_private/book-service.js': [
      "const { globalApi } = require('pocketpages')",
      'const { dbg } = globalApi',
      "dbg('ok')",
      "warn('전역을 바로 사용')",
      "const card = resolve('card')",
      "const response = fetch('/api')",
      'const local = (window) => window.id',
      'module.exports = { card, response, local }',
      '',
    ].join('\n'),
    'pb_hooks/pages/_private/esm.js': ["import value from './book-service'", 'module.exports = { value }', ''].join('\n'),
    'pb_hooks/pages/_private/function-export.js': 'module.exports = function () {}\n',
    'pb_hooks/pages/_private/factory-export.js': ['const create = () => ({})', 'module.exports = create()', ''].join('\n'),
    'pb_hooks/pages/_private/scattered.js': ['const first = 1', 'module.exports.first = first', ''].join('\n'),
    'pb_hooks/pages/_private/list.ejs': [
      "<% const books = $app.findRecordsByFilter('books', '') %>",
      '<script server>',
      '</script>',
      '<script>const label = 1</script>',
      '',
    ].join('\n'),
  })

  assert.equal(status, 1, stdout)
  assertLocations(findings, {
    'Invalid _private globalApi usage': ['_private/book-service.js:4'],
    'Invalid _private resolve() usage': ['_private/book-service.js:5'],
    'Invalid JSVM browser API usage': ['_private/book-service.js:6'],
    'Invalid JSVM module syntax': ['_private/esm.js:1'],
    'avoid function/factory exports': ['_private/function-export.js:1', '_private/factory-export.js:2'],
    'instead of scattered module.exports.foo': ['_private/scattered.js:2'],
    'Invalid _private EJS DB access': ['_private/list.ejs:1'],
    'Invalid _private <script server> usage': ['_private/list.ejs:2'],
  })
})

test('pages 밖 hook에서 PocketPages 기능과 바깥 변수 사용을 찾는다', (t) => {
  const { status, findings, stdout } = lintFixture(t, {
    'pb_hooks/job.pb.js': [
      "const label = 'job'",
      "cronAdd('ok', '* * * * *', () => {",
      "  const label = 'inside'",
      '  console.log(label)',
      '})',
      "cronAdd('bad', '* * * * *', () => {",
      '  console.log(label)',
      "  info('실행')",
      "  resolve('book-service')",
      '  datastar.patchElements()',
      '})',
      '',
    ].join('\n'),
  })

  assert.equal(status, 1, stdout)
  assertLocations(findings, {
    'Invalid isolated hook handler capture': ['job.pb.js:7'],
    'Invalid PocketPages global usage outside pb_hooks/pages': ['job.pb.js:8'],
    'Invalid PocketPages route helper usage outside pb_hooks/pages': ['job.pb.js:9'],
    'Invalid Datastar request helper usage outside pb_hooks/pages': ['job.pb.js:10'],
  })
})

test('플러그인 설정이 빠지거나 순서가 틀리면 찾는다', (t) => {
  const login = { 'pb_hooks/pages/login.ejs': ['<script server>', 'signOut()', '</script>', ''].join('\n') }
  const config = (...plugins) => ({ 'pb_hooks/pages/+config.js': `module.exports = { plugins: ${JSON.stringify(plugins)} }\n` })
  const packageJson = {
    'package.json': JSON.stringify({ dependencies: { 'pocketpages-plugin-auth': '1.0.0', 'pocketpages-plugin-js-sdk': '1.0.0' } }),
  }
  const auth = 'pocketpages-plugin-auth'
  const sdk = 'pocketpages-plugin-js-sdk'
  const setup = 'Invalid auth helper setup'
  const order = 'Invalid auth plugin order'
  const dependency = 'Invalid plugin dependency setup'

  const cases = [
    [login, { [setup]: ['login.ejs:2'], [order]: [], [dependency]: [] }],
    [{ ...login, ...packageJson, ...config(auth) }, { [setup]: [], [order]: ['+config.js'], [dependency]: [] }],
    [{ ...login, ...packageJson, ...config(auth, sdk) }, { [setup]: [], [order]: ['+config.js'], [dependency]: [] }],
    [{ ...login, ...packageJson, ...config(sdk, auth) }, { [setup]: [], [order]: [], [dependency]: [] }],
    [config('pocketpages-plugin-ejs', 'pocketpages-plugin-datastar'), { [setup]: [], [order]: [], [dependency]: ['+config.js'] }],
  ]
  for (const [files, expected] of cases) {
    assertLocations(lintFixture(t, files).findings, expected)
  }
})

test('한 엔트리에서 role을 10개 넘게 조립할 때만 경고하고 실패로 처리하지 않는다', (t) => {
  const entry = (count) => ['<script server>', ...Array.from({ length: count }, () => "resolve('roles/can-edit')"), '</script>', ''].join('\n')
  const { status, findings, stdout } = lintFixture(t, {
    'pb_hooks/pages/_private/roles/can-edit.js': 'module.exports = {}\n',
    'pb_hooks/pages/ten.ejs': entry(10),
    'pb_hooks/pages/eleven.ejs': entry(11),
  })

  assert.equal(status, 0, stdout)
  assert.deepEqual([...findings.keys()].length, 1, stdout)
  assertLocations(findings, { 'Heavy role composition in one entry': ['eleven.ejs'] })
})
