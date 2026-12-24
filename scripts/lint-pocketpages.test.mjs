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

    const entry = /^ {2}.*?pb_hooks\/pages\/([^:]+?)(?::(\d+))?(?::|$)/.exec(line)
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
