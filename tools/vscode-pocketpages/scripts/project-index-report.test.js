'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { buildProjectIndexReport } = require('../packages/language-service/project-index-report')

function fixture(t, files, schema = []) {
  const appRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pocketpages-report-'))
  t.after(() => fs.rmSync(appRoot, { recursive: true, force: true }))
  fs.writeFileSync(path.join(appRoot, 'pb_schema.json'), JSON.stringify(schema))
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(appRoot, 'pb_hooks/pages', name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }
  return buildProjectIndexReport({ appRoot })
}

function impact(report, file) {
  const entry = report.impactByFile.find((item) => item.relativePath === file)
  assert.ok(entry, `Missing impact: ${file}`)
  return entry
}

function routes(report, file) {
  return impact(report, file)
    .affectedRoutes.map((route) => route.routePath)
    .sort()
}

test('scope files have their own impact, with page-local loads and directory boundaries', (t) => {
  const report = fixture(t, {
    '+config.js': 'module.exports = function () { return {} }',
    '+layout.ejs': '<%- slot %>',
    '+middleware.js': 'module.exports = function (api, next) { next() }',
    '+load.js': 'module.exports = function () { return {} }',
    'index.ejs': 'Home',
    '(site)/+layout.ejs': '<%- slot %>',
    '(site)/+middleware.js': 'module.exports = function (api, next) { next() }',
    '(site)/+load.js': "require('../_private/load-data')",
    '(site)/+config.js': 'module.exports = function () { return {} }',
    '(site)/home.ejs': 'Site',
    '(site)/child/index.ejs': 'Child',
    '(sitewide)/other.ejs': 'Other',
    '_private/load-data.js': 'module.exports = {}',
    '_private/+middleware.js': 'module.exports = {}',
    'unused/+middleware.mjs': 'export default {}',
  })
  const unique = ['/', '/child', '/home', '/other']
  assert.deepEqual(routes(report, '+middleware.js'), unique)
  assert.deepEqual(routes(report, '+layout.ejs'), unique)
  assert.deepEqual(routes(report, '+config.js'), unique)
  assert.deepEqual(routes(report, '+load.js'), ['/'])
  assert.deepEqual(routes(report, '(site)/+middleware.js'), ['/child', '/home'])
  assert.deepEqual(routes(report, '(site)/+layout.ejs'), ['/child', '/home'])
  assert.deepEqual(routes(report, '(site)/+load.js'), ['/home'])
  assert.deepEqual(routes(report, '_private/load-data.js'), ['/home'])
  assert.equal(impact(report, '(site)/+layout.ejs').fileKind, 'layout')
  assert.equal(impact(report, '+middleware.js').fileKind, 'middleware')
  for (const file of ['(site)/+config.js', '_private/+middleware.js', 'unused/+middleware.mjs']) {
    assert.equal(
      report.impactByFile.some((entry) => entry.relativePath === file),
      false
    )
  }
})

test('require member references distinguish app and __hooks roots with identical path text', (t) => {
  const report = fixture(t, {
    '_private/caller.js': [
      "require('/pages/_private/lib.js').appOnly()",
      "require(__hooks + '/pages/_private/lib.js').hooksOnly()",
      'require(`${__hooks}/pages/_private/lib.js`).fromTemplate()',
    ].join('\n'),
    '_private/lib.js': 'module.exports = {}',
  })
  const edges = report.resolveGraph.edges.filter((edge) => edge.sourceRelativePath === '_private/caller.js')
  assert.equal(edges.length, 2)
  assert.deepEqual(
    edges.find((edge) => edge.unresolved).referencedMembers.map((m) => m.memberName),
    ['appOnly']
  )
  assert.deepEqual(
    edges.find((edge) => !edge.unresolved).referencedMembers.map((m) => m.memberName),
    ['fromTemplate', 'hooksOnly']
  )
})

test('local require requests include members, side effects, hooks roots, and missing targets', (t) => {
  const report = fixture(t, {
    'index.ejs': "<script server>const parent = resolve('parent'); parent.run()</script>",
    '_private/parent.js': [
      "const leaf = require('./leaf'); leaf.read()",
      "require('./side-effect')",
      "require(__hooks + '/pages/_private/hooks.js')",
      "require('./missing')",
      "require('external-package')",
      "require('./' + dynamicName)",
      "require(__hooks + 'not-a-rooted-path')",
      "// require('./comment')",
    ].join('\n'),
    '_private/leaf.js': 'exports.read = function () {}',
    '_private/side-effect.js': 'module.exports = {}',
    '_private/hooks.js': 'module.exports = {}',
  })
  const edges = report.resolveGraph.edges.filter((edge) => edge.sourceRelativePath === '_private/parent.js')
  assert.equal(edges.length, 4)
  assert.ok(edges.every((edge) => edge.sourceType === 'require'))
  assert.deepEqual(
    edges.find((edge) => edge.requestPath === './leaf').referencedMembers.map((m) => m.memberName),
    ['read']
  )
  assert.equal(edges.find((edge) => edge.requestPath === './missing').unresolved, true)
  assert.equal(
    edges.find((edge) => edge.requestPath === '/pages/_private/hooks.js').targetRelativePath,
    '_private/hooks.js'
  )
  for (const file of ['_private/leaf.js', '_private/side-effect.js', '_private/hooks.js']) {
    assert.deepEqual(routes(report, file), ['/'])
    assert.equal(impact(report, file).directCallers[0].sourceType, 'require')
  }
})

test('dependency propagation terminates on cycles and preserves both entry routes', (t) => {
  const report = fixture(t, {
    'a.ejs': "<script server>resolve('a')</script>",
    'b.ejs': "<script server>resolve('b')</script>",
    '_private/a.js': "require('./b')",
    '_private/b.js': "require('./a'); require('./leaf')",
    '_private/leaf.js': 'module.exports = {}',
  })
  for (const file of ['_private/a.js', '_private/b.js', '_private/leaf.js']) {
    assert.deepEqual(routes(report, file), ['/a', '/b'])
  }
})

test('include chains, cycles and modules inherit layout impact, but URL links do not', (t) => {
  const report = fixture(t, {
    '+layout.ejs': "<%- include('shell') %><%- slot %>",
    'a.ejs': '<a href="/b">B</a>',
    'b.ejs': 'B',
    '_private/shell.ejs': "<%- include('badge') %>",
    '_private/badge.ejs': "<script server>resolve('format')</script><%- include('shell') %>",
    '_private/format.js': "require('./leaf')",
    '_private/leaf.js': 'module.exports = {}',
  })
  for (const file of ['_private/shell.ejs', '_private/badge.ejs', '_private/format.js', '_private/leaf.js']) {
    assert.deepEqual(routes(report, file), ['/a', '/b'])
  }
  assert.deepEqual(routes(report, 'b.ejs'), ['/b'])
})

test('modules outside pb_hooks are direct targets without recursively expanding the scan scope', (t) => {
  const report = fixture(t, {
    'index.ejs': "<script server>require(__hooks + '/../shared/parent.js')</script>",
    '../../shared/parent.js': "require('./leaf')",
    '../../shared/leaf.js': 'module.exports = {}',
  })
  assert.deepEqual(routes(report, '../../shared/parent.js'), ['/'])
  assert.equal(report.resolveGraph.edges.length, 1)
  assert.equal(
    report.impactByFile.some((entry) => entry.relativePath === '../../shared/leaf.js'),
    false
  )
})

test('pages 밖의 job이 쓰는 모듈은 직접·간접 호출부와 영향받는 job에 나온다', (t) => {
  const report = fixture(t, {
    'index.ejs': "<script server>resolve('leaf').read()</script>",
    '_private/leaf.js': 'exports.read = function () {}; exports.other = function () {}',
    '_private/parent.js': "require('./leaf').other()",
    '_private/unused.js': 'module.exports = {}',
    '../jobs.pb.js': "cronAdd('direct', '* * * * *', function () { require(__hooks + '/jobs/direct-job.js').run() })",
    '../jobs/direct-job.js': "const leaf = require(__hooks + '/pages/_private/leaf.js'); leaf.read(); resolve('unused')",
    '../jobs/indirect-job.js': "require('./helper'); require(`${__hooks}/pages/_private/parent.js`)",
    '../jobs/helper.js': 'module.exports = {}',
    '../node_modules/pkg/index.js': "require('../../pages/_private/leaf.js')",
  })
  const hookScripts = (file) => impact(report, file).affectedHookScripts.map((entry) => entry.relativePath)

  const leaf = impact(report, '_private/leaf.js')
  assert.deepEqual(
    leaf.directCallers.map((caller) => caller.relativePath).sort(),
    ['../jobs/direct-job.js', '_private/parent.js', 'index.ejs']
  )
  assert.deepEqual(leaf.directCallers.find((caller) => caller.relativePath === '../jobs/direct-job.js').referencedMemberNames, ['read'])
  assert.deepEqual(hookScripts('_private/leaf.js'), ['../jobs.pb.js', '../jobs/direct-job.js', '../jobs/indirect-job.js'])
  assert.deepEqual(hookScripts('_private/parent.js'), ['../jobs/indirect-job.js'])
  assert.deepEqual(hookScripts('../jobs/helper.js'), ['../jobs/helper.js', '../jobs/indirect-job.js'])
  assert.deepEqual(hookScripts('index.ejs'), [])

  // job은 라우트가 아니며, 라우트 영향은 그대로 유지된다.
  assert.deepEqual(routes(report, '_private/leaf.js'), ['/'])
  assert.equal(impact(report, '../jobs/direct-job.js').fileKind, 'hook-script')
  assert.deepEqual(report.routes.map((route) => route.relativePath), ['index.ejs'])
  // resolve()는 job에서 쓸 수 없으므로 연결로 보지 않는다.
  assert.equal(report.impactByFile.some((entry) => entry.relativePath === '_private/unused.js'), false)
})

test('pages 밖의 job이 쓰는 컬렉션과 필드가 schemaUsage와 impactByFile에 나온다', (t) => {
  const job = [
    'function run(app) {',
    "  const book = app.findFirstRecordByFilter('books', 'title != \"\"')",
    "  book.set('title', book.get('titel'))",
    "  // app.findRecordById('ignored', 'id')",
    "  return app.findRecordById('missing', 'id')",
    '}',
    'module.exports = { run }',
  ].join('\n')
  const report = fixture(
    t,
    { 'index.ejs': 'Home', '../jobs/book-job.js': job },
    [{ name: 'books', type: 'base', fields: [{ name: 'title', type: 'text' }] }]
  )
  const { collections, fields } = report.schemaUsage
  assert.ok([...collections, ...fields].every((entry) => entry.sourceRelativePath === '../jobs/book-job.js'))
  assert.deepEqual(
    collections.map((entry) => [entry.collectionName, entry.existsInSchema, entry.location.line]),
    [['books', true, 2], ['missing', false, 5]]
  )
  assert.deepEqual(
    fields.map((entry) => [entry.fieldName, entry.inferredCollectionName, entry.existsInSchema, entry.accessKind]),
    [['titel', 'books', false, 'record-field'], ['title', 'books', true, 'filter-field'], ['title', 'books', true, 'record-field']]
  )
  const entry = impact(report, '../jobs/book-job.js')
  assert.equal(entry.fileKind, 'hook-script')
  assert.deepEqual(entry.schemaCollections.map((usage) => usage.collectionName), ['books', 'missing'])
})

test('실제 booklog job의 모듈 연결이 빠지지 않는다', () => {
  const appRoot = path.resolve(__dirname, '../../../apps/booklog')
  const report = buildProjectIndexReport({ appRoot })
  const jobsRoot = path.join(appRoot, 'pb_hooks/jobs')
  let count = 0
  for (const name of fs.readdirSync(jobsRoot)) {
    const text = fs.readFileSync(path.join(jobsRoot, name), 'utf8')
    for (const [, target] of text.matchAll(/^[^/\n]*require\(__hooks \+ '\/pages\/([^']+)'\)/gm)) {
      count += 1
      assert.ok(impact(report, target).directCallers.some((caller) => caller.relativePath === `../jobs/${name}`), `${name} -> ${target}`)
    }
  }
  assert.ok(count > 0)
})

test('actual Todo require wiring propagates todo-data callers to work-view', () => {
  const report = buildProjectIndexReport({ appRoot: path.resolve(__dirname, '../../../apps/todo') })
  const parent = routes(report, '_private/todo-data.js')
  assert.ok(parent.length > 2)
  const child = new Set(routes(report, '_private/work-view.js'))
  assert.ok(parent.every((route) => child.has(route)))
  assert.ok(
    impact(report, '_private/work-view.js').directCallers.some(
      (caller) => caller.sourceType === 'require' && caller.relativePath === '_private/todo-data.js'
    )
  )
  assert.equal(impact(report, '+middleware.js').fileKind, 'middleware')
  assert.ok(routes(report, '+middleware.js').length > 0)
})
