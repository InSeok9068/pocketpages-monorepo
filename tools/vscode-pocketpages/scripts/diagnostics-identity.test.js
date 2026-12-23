'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { TextDocument } = require('vscode-languageserver-textdocument')
const { URI } = require('vscode-uri')
const { PocketPagesLanguageServiceManager } = require('../packages/language-service/language-service')
const { createDiagnosticsFeatureService } = require('../packages/language-server/services/diagnostics-features')

function fixture(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-diagnostics-'))
  const app = path.join(root, 'apps', 'demo')
  const file = (name) => path.join(app, 'pb_hooks', 'pages', name)
  for (const [name, text] of Object.entries({
    '../../pb_schema.json': '[]',
    '../../pb_data/types.d.ts': '',
    '../../pocketpages-globals.d.ts': 'declare function resolve(name: string): any;',
    ...files,
  })) {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true })
    fs.writeFileSync(file(name), text)
  }
  const service = new PocketPagesLanguageServiceManager().getServiceForFile(file(Object.keys(files)[0]))
  t.after(() => {
    service.dispose()
    fs.rmSync(root, { recursive: true, force: true })
  })
  return { service, file }
}

function diagnose(service, file, text, previous) {
  const metadata = service.getDiagnosticsLaneMetadata(file, text)
  const ids = service.getDiagnosticsLaneResultIds(file, text, { laneMetadata: metadata })
  const lanes = {}
  service.getDiagnostics(file, text, {
    currentLaneMetadata: metadata,
    currentLaneResultIds: ids,
    previousLaneMetadata: previous?.metadata,
    previousLaneResultIds: previous?.ids,
    previousLaneDiagnostics: previous?.lanes,
    laneDiagnosticsOut: lanes,
  })
  return { metadata, ids, lanes }
}

for (const name of ['../jobs.pb.js', '../jobs.cjs', '../jobs.mjs', '_private/task.js']) {
  test(`${name}: cached project rules follow edits in both directions`, (t) => {
    const clean = 'function job() {}'
    const { service, file } = fixture(t, { 'index.ejs': '', [name]: clean })
    let previous
    for (const text of [clean, `async ${clean}`, clean]) {
      service.setDocumentOverride(file(name), text)
      const result = diagnose(service, file(name), text, previous)
      const errors = result.lanes['project-rule:agents'].filter((d) => d.code === 'pp-jsvm-async-flow')
      assert.equal(errors.length, text === clean ? 0 : 1)
      if (previous) assert.notEqual(result.ids['project-rule'], previous.ids['project-rule'])
      previous = result
    }
  })
}

const page = `<script server>
const via = resolve('via')
const result = via.value.toFixed()
</script>`
const model = '_private/model.js'
const numeric = 'module.exports = { value: 42 }'
const string = "module.exports = { value: 'oops' }"
const modules = {
  'index.ejs': page,
  '_private/via.js': "module.exports = require('./middle')",
  '_private/middle.js': "module.exports = require('./model')",
  [model]: numeric,
}

test('indirect exports refresh cached regions on edit, close and watched disk changes', (t) => {
  const { service, file } = fixture(t, modules)
  const source = file('index.ejs')
  service.setDocumentOverride(source, page)
  service.getDiagnostics(source, page)
  let previous
  function check(count) {
    const result = diagnose(service, source, page, previous)
    assert.equal(result.lanes.server.filter((d) => d.message.includes('toFixed')).length, count)
    if (previous) {
      for (const lane of ['server', 'template']) {
        assert.notEqual(result.metadata[lane].dependencyIdentity, previous.metadata[lane].dependencyIdentity)
        assert.notEqual(result.ids[lane], previous.ids[lane])
      }
    }
    previous = result
  }
  check(0)
  service.setDocumentOverride(file(model), string)
  check(1)
  service.clearDocumentOverride(file(model))
  check(0)
  for (const text of [string, numeric]) {
    fs.writeFileSync(file(model), text)
    service.invalidateManagedFile(file(model), { type: 'change' })
    check(text === string ? 1 : 0)
  }
})

test('EJS require, cycles and shared dependencies: only reachable modules affect callers', (t) => {
  const text = `<script server>const via = require('./_private/via')</script>`
  const { service, file } = fixture(t, {
    ...modules, 'index.ejs': text,
    '_private/via.js': "require('./middle'); require('./model')",
    '_private/middle.js': "require('./via'); require('./model')",
    '_private/other.js': numeric,
  })
  const source = file('index.ejs')
  const scan = t.mock.method(service, 'collectScriptDependencies')
  const keys = () => [
    service.getTypeScriptDependencyIdentity(source, text),
    service.getIncludeCallerDependencyKey(source, service.getDocumentSnapshotToken(source)),
  ]
  const initial = keys()
  for (const key of initial) assert.equal(key.split('model.js').length - 1, 1)
  scan.mock.resetCalls()
  service.setDocumentOverride(file('_private/other.js'), string)
  assert.deepEqual(keys(), initial)
  assert.equal(scan.mock.calls.filter(({ arguments: [name] }) => name.endsWith('.js')).length, 0)
  service.setDocumentOverride(file(model), string)
  keys().forEach((key, i) => assert.notEqual(key, initial[i]))
})

test('unchanged pull shares one dependency computation and one disk read per input', async (t) => {
  const { service, file } = fixture(t, modules)
  const source = file('index.ejs')
  const uri = URI.file(source).toString()
  const document = TextDocument.create(uri, 'ejs', 1, page)
  service.getDiagnostics(source, page)
  const resultId = service.getDiagnosticsResultId(source, page)
  const feature = createDiagnosticsFeatureService({
    core: { hasFeatureCoverageForRange: () => true },
    helpers: {
      getDocumentByUri: () => document,
      getDocumentContextByUri: () => ({ filePath: source, service }),
      getCachedDiagnosticsResult: () => ({ resultId }),
      beginDiagnosticRun: () => 1,
      isActiveDiagnosticRun: () => true,
      isStaleDocumentVersion: () => false,
      isExcludedPocketPagesScriptPath: () => false,
      isSchemaSupportOnlyHookScriptPath: () => false,
      isEjsFilePath: () => true,
      getRelativePathLabel: () => '',
      getDiagnosticsProfileFields: () => ({}),
      elapsedMilliseconds: () => 0,
      logServer() {},
    },
  })
  const compute = t.mock.method(service, 'getTypeScriptDependencyIdentity')
  const reads = t.mock.method(fs, 'readFileSync')
  const result = await feature.providePullDiagnostics({ textDocument: { uri }, previousResultId: resultId }, {})
  assert.equal(result.kind, 'unchanged')
  assert.equal(compute.mock.callCount(), 1)
  const paths = reads.mock.calls.map(({ arguments: [p] }) => path.basename(p))
  for (const name of ['pb_schema.json', 'types.d.ts', 'pocketpages-globals.d.ts', 'via.js', 'middle.js', 'model.js']) {
    assert.equal(paths.filter((p) => p === name).length, 1, name)
  }
})
