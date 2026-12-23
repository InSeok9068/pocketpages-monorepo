'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { setImmediate: nextTurn } = require('node:timers/promises')
const { CancellationTokenSource } = require('vscode-jsonrpc/node')
const { createDocumentRuntimeStateRegistry } = require('../packages/language-server/document-runtime-state')
const { createDiagnosticsFeatureService } = require('../packages/language-server/services/diagnostics-features')

function setup(t, options = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 })
  const uri = 'file:///index.ejs'
  let document = { uri, version: 1, getText: () => options.text || '<%= title %>' }
  const registry = createDocumentRuntimeStateRegistry()
  const prepared = []
  const analyzed = []
  let analysisMs = 200
  let reusedLanes = []
  let run = 0
  const service = {
    getDiagnostics(_file, _text, { profile }) {
      analyzed.push(document.version)
      profile.reusedDiagnosticLanes = reusedLanes
      return []
    },
  }
  const features = createDiagnosticsFeatureService({
    helpers: {
      PULL_DIAGNOSTICS_INITIAL_YIELD_MS: 120,
      ...options.helpers,
      getDocumentByUri: () => document,
      getDocumentContextByUri: () => ({ filePath: 'index.ejs', service }),
      getDocumentRuntimeState: registry.getDocument,
      getCachedDiagnosticsResult: registry.getDiagnostics,
      setCachedDiagnosticsResult: registry.setDiagnostics,
      beginDiagnosticRun: () => ++run,
      isActiveDiagnosticRun: (_, id) => id === run,
      isStaleDocumentVersion: registry.isStaleVersion,
      ensureDocumentPrepared: () => prepared.push(document.version),
      isExcludedPocketPagesScriptPath: () => false,
      isSchemaSupportOnlyHookScriptPath: () => false,
      isEjsFilePath: () => true,
      getRelativePathLabel: (file) => file,
      getDiagnosticsProfileFields: () => ({}),
      elapsedMilliseconds: () => analysisMs,
      logServer() {},
    },
  })
  registry.updateDocument(uri, { version: 1, opened: true })
  return {
    prepared,
    analyzed,
    pull: (token) => features.providePullDiagnostics({ textDocument: { uri } }, token),
    edit: () => registry.updateDocument(uri, { version: ++document.version, changed: true }),
    save: () => registry.updateDocument(uri, { saved: true }),
    reopen() {
      registry.deleteDocument(uri)
      run = 0
      document = { ...document, version: 1 }
      registry.updateDocument(uri, { version: 1, opened: true })
    },
    cost: (ms, lanes = []) => {
      analysisMs = ms
      reusedLanes = lanes
    },
    tick: async (ms) => {
      t.mock.timers.tick(ms)
      await nextTurn()
    },
  }
}

test('expensive pulls wait for an edit pause, discard stale versions and converge without a refresh', async (t) => {
  const s = setup(t)
  const first = s.pull()
  await s.tick(120)
  await first
  s.edit()
  const stale = s.pull()
  await s.tick(250)
  assert.deepEqual(s.prepared, [1])
  s.edit()
  await s.tick(150)
  const latest = s.pull()
  await s.tick(150)
  assert.deepEqual(s.analyzed, [1])
  await s.tick(50)
  assert.deepEqual(s.analyzed, [1, 3])
  assert.equal((await latest).documentVersion, 3)
  assert.equal((await stale).resultId, undefined)
})

test('reopening the same URI and reusing its version and run ID invalidates a pending pull', async (t) => {
  const s = setup(t)
  s.edit()
  const old = s.pull()
  await s.tick(100)
  s.reopen()
  s.edit()
  const current = s.pull()
  await s.tick(350)
  assert.equal((await old).resultId, undefined)
  assert.equal((await current).documentVersion, 2)
  assert.deepEqual(s.prepared, [2])
})

test('cancelled pulls settle before the delay expires and never prepare the document', async (t) => {
  const s = setup(t)
  s.edit()
  const source = new CancellationTokenSource()
  t.after(() => source.dispose())
  let settled = false
  const pending = s.pull(source.token).then(() => {
    settled = true
  })
  await s.tick(65)
  source.cancel()
  await s.tick(0)
  assert.ok(settled)
  await pending
  await s.tick(500)
  assert.deepEqual(s.prepared, [])
})

test('fast isolated edits, already idle documents and saves retain the normal yield', async (t) => {
  const s = setup(t)
  async function normalPull(version) {
    const pending = s.pull()
    await s.tick(120)
    assert.equal(s.analyzed.at(-1), version)
    await pending
  }
  s.cost(25)
  await normalPull(1)
  s.edit()
  s.cost(200)
  await normalPull(2)
  s.edit()
  await s.tick(500)
  await normalPull(3)
  s.edit()
  s.save()
  await normalPull(4)
})

test('large documents are deferred by measured cost instead of character count', async (t) => {
  const s = setup(t, {
    text: '<p>large</p>'.repeat(10),
    helpers: {
      LARGE_DOCUMENT_DIAGNOSTICS_CHAR_LIMIT: 50,
      LARGE_DOCUMENT_DIAGNOSTICS_QUIET_MS: 3000,
      LARGE_DOCUMENT_CHEAP_ANALYSIS_MS: 250,
      LARGE_DOCUMENT_SEMANTIC_REGION_BUDGET: 2,
    },
  })
  async function settle(ms, lanes) {
    s.cost(ms, lanes)
    const pending = s.pull()
    await s.tick(350)
    return pending
  }
  async function editAndPull(ms, lanes) {
    s.edit()
    return settle(ms, lanes)
  }

  // An unmeasured document keeps the conservative delay.
  s.edit()
  assert.match((await s.pull()).resultId, /^quiet:/)
  assert.deepEqual(s.analyzed, [])

  // A slow measurement keeps deferring the next edit.
  await s.tick(3000)
  await settle(400)
  assert.deepEqual(s.analyzed, [2])
  assert.match((await editAndPull(400)).resultId, /^quiet:/)
  assert.deepEqual(s.analyzed, [2])

  // Reused TypeScript lanes must not make a slow document look cheap.
  await s.tick(3000)
  await settle(10, ['server'])
  assert.match((await editAndPull(10)).resultId, /^quiet:/)

  // A cheap full measurement restores the normal edit pause.
  await s.tick(3000)
  await settle(100)
  assert.equal((await editAndPull(100)).documentVersion, 5)
  assert.deepEqual(s.analyzed, [2, 3, 4, 5])

  // Becoming expensive again is noticed on the next edit.
  assert.equal((await editAndPull(400)).documentVersion, 6)
  assert.match((await editAndPull(400)).resultId, /^quiet:/)
})
