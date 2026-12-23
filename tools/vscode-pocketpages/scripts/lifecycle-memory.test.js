'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { setImmediate: nextTurn } = require('node:timers/promises')
const { URI } = require('vscode-uri')
const { PocketPagesLanguageCore } = require('../packages/language-core/language-core')

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-lifecycle-'))
  const pages = path.join(root, 'pb_hooks', 'pages')
  fs.mkdirSync(path.join(pages, '_private'), { recursive: true })
  fs.writeFileSync(path.join(root, 'pb_schema.json'), '[]')
  const file = path.join(pages, 'index.ejs')
  const uri = URI.file(file).toString()
  const core = new PocketPagesLanguageCore()
  t.after(() => {
    for (const id of core.sourceScripts.keys()) core.closeDocument(id)
    core.manager.pruneIdleServices({ idleServiceTtlMs: 0 })
    fs.rmSync(root, { recursive: true, force: true })
  })
  return { core, pages, file, uri }
}

const first = '<script server>const first = 1</script>'
const second = '<script server>const second = 2</script>'
const template = '<%= first %>'

function update(core, uri, version, text, options = {}) {
  core.updateDocument({ uri, version, languageId: 'ejs', text }, { prepareVirtualCode: false })
  core.prepareDocument(uri, { skipStaticRefresh: true, ...options })
}

test('600 edits with 100 distinct block insertions leave only current TypeScript roots', (t) => {
  const { core, uri } = fixture(t)
  core.openDocument({ uri, version: 1, languageId: 'ejs', text: first + template })
  const { service, filePath } = core.getDocumentContextByUri(uri)
  const roots = () => service.languageService.getProgram().getRootFileNames().slice().sort()
  const initial = roots()
  const initialFiles = [...service.virtualFiles.keys()].sort()
  assert.equal(initialFiles.length, 2)
  for (let i = 1; i <= 600; i++) {
    const extra = i % 6 === 5 ? `<script server>const temporary${i} = ${i}</script>` : ''
    update(core, uri, i + 1, first.replace('1', String(i + 1)) + extra + template)
    if (extra && i % 60 === 59) {
      const temp = service.getPreparedDocumentState(filePath).serverBlocks[1].fileName
      assert.ok(service.languageService.getProgram().getSourceFile(temp))
    }
    if (i % 60 === 0) {
      assert.deepEqual([...service.virtualFiles.keys()].sort(), initialFiles)
      assert.deepEqual(roots(), initial)
      assert.ok(
        !service.languageService
          .getProgram()
          .getSourceFiles()
          .some((entry) => entry.text.includes('const temporary'))
      )
    }
  }
  assert.equal(service.documentSnapshots.size, 1)
  assert.equal(service.preparedDocumentStates.size, 1)
})

test('partial preparation prunes only deleted blocks, preserving moved blocks, templates and other files', (t) => {
  const { core, uri, pages } = fixture(t)
  const other = URI.file(path.join(pages, 'other.ejs')).toString()
  core.openDocument({ uri: other, version: 1, languageId: 'ejs', text: first + second })
  core.openDocument({
    uri,
    version: 1,
    languageId: 'ejs',
    text: first + second + '<script server>unused()</script>' + template,
  })
  const { service, filePath } = core.getDocumentContextByUri(uri)
  const state = service.getPreparedDocumentState(filePath)
  const [a, b, deleted] = state.serverBlocks.map((block) => block.fileName)
  const kept = new Map(service.virtualFiles)
  kept.delete(deleted)
  const text = second + first + template
  update(core, uri, 2, text, {
    operation: 'completion',
    preferredOffset: text.indexOf('first'),
    skipUnrelatedRegions: true,
  })
  assert.deepEqual(
    service.getPreparedDocumentState(filePath).serverBlocks.map((block) => block.fileName),
    [a]
  )
  assert.deepEqual([...service.virtualFiles.keys()].sort(), [...kept.keys()].sort())
  for (const [key, entry] of kept) assert.equal(service.virtualFiles.get(key).snapshot, entry.snapshot)
  update(core, uri, 3, template)
  assert.ok(!service.virtualFiles.has(a) && !service.virtualFiles.has(b))
  assert.ok(service.virtualFiles.has(state.template.fileName))
  update(core, uri, 4, '<p>plain</p>')
  assert.equal(service.virtualFiles.size, 3)
  assert.ok(!service.virtualFiles.has(state.template.fileName))
  update(core, uri, 5, first + second + template)
  assert.equal(service.virtualFiles.size, 6)
  assert.ok(service.virtualFiles.has(a) && service.virtualFiles.has(b))
})

test('deleted EJS callers release signatures and still invalidate partial locals on deletion and recreation', (t) => {
  const { core, file, pages } = fixture(t)
  const service = core.getServiceForFile(file)
  const partial = path.join(pages, '_private', 'card.ejs')
  fs.writeFileSync(partial, '<%= title %>')
  const text = `<%- include('card.ejs', { title: 'test' }) %>`
  const revision = () => service.getIncludeLocalsRevisionIdentity(partial)
  for (let i = 0; i < 101; i++) {
    const caller = path.join(pages, `caller-${i % 100}.ejs`)
    const before = revision()
    fs.writeFileSync(caller, text)
    core.handleWatchedFileChanges([{ filePath: caller, type: 'create' }])
    const created = revision()
    assert.notEqual(created, before)
    assert.equal(service.includeCallerCodeSignatures.size, 1)
    assert.equal(service.projectIndex.getIncludeTargetCallSites(partial).length, 1)
    fs.unlinkSync(caller)
    core.handleWatchedFileChanges([{ filePath: caller, type: 'delete' }])
    assert.notEqual(revision(), created)
    assert.equal(service.includeCallerCodeSignatures.size, 0)
    assert.equal(service.projectIndex.getIncludeTargetCallSites(partial).length, 0)
  }
})

test('a file deleted while open keeps its unsaved text but releases the signature on close', (t) => {
  const { core, file, uri, pages } = fixture(t)
  const partial = path.join(pages, '_private', 'card.ejs')
  fs.writeFileSync(partial, '<%= title %>')
  fs.writeFileSync(file, first)
  core.openDocument({ uri, version: 1, languageId: 'ejs', text: second })
  const { service } = core.getDocumentContextByUri(uri)
  fs.unlinkSync(file)
  core.handleWatchedFileChanges([{ filePath: file, type: 'delete' }])
  assert.equal(service.getDocumentText(file), second)
  update(core, uri, 2, second + `<%- include('card.ejs', { title: 'unsaved' }) %>`)
  const revision = service.getIncludeLocalsRevisionIdentity(partial)
  assert.equal(service.includeCallerCodeSignatures.size, 1)
  core.closeDocument(uri)
  assert.equal(service.includeCallerCodeSignatures.size, 0)
  assert.notEqual(service.getIncludeLocalsRevisionIdentity(partial), revision)
})

async function collectGarbage() {
  assert.equal(typeof global.gc, 'function', 'Run with --expose-gc')
  for (let i = 0; i < 3; i++) {
    await nextTurn()
    global.gc()
  }
}

test('closing documents releases snapshots; idle eviction releases TypeScript services', async (t) => {
  const { core, uri } = fixture(t)
  const snapshots = []
  const services = []
  function exercise() {
    for (let i = 0; i < 20; i++) {
      core.openDocument({ uri, version: 1, languageId: 'ejs', text: first + template })
      const { service, sourceScript } = core.getDocumentContextByUri(uri)
      if (i === 0) {
        service.languageService.getProgram()
        services.push(new WeakRef(service), new WeakRef(service.languageService))
      }
      snapshots.push(new WeakRef(sourceScript.snapshot), new WeakRef(sourceScript.generated.root))
      core.closeDocument(uri)
    }
  }
  for (let round = 0; round < 3; round++) {
    exercise()
    await collectGarbage()
    assert.equal(core.manager.services.size, 1)
    assert.equal(snapshots.filter((ref) => ref.deref()).length, 0)
    core.manager.pruneIdleServices({ idleServiceTtlMs: 0 })
    await collectGarbage()
    assert.equal(core.manager.services.size, 0)
    assert.equal(services.filter((ref) => ref.deref()).length, 0)
  }
})
