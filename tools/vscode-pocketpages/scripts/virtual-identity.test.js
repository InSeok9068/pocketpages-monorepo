'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { URI } = require('vscode-uri')
const { PocketPagesLanguageCore } = require('../packages/language-core/language-core')
const { createVirtualCode, updateVirtualCode } = require('../packages/language-core/virtual-code')

const server = (name) => `<script server>${name}()</script>`
const template = (name) => `<%= ${name}() %>`

for (const [kind, render] of [['server-script', server], ['template-block', template]]) {
  function editor() {
    const code = createVirtualCode('file:///index.ejs', 'ejs', 0, '')
    return (...names) => {
      updateVirtualCode(code, code.version + 1, names.map(render).join('\n'))
      const blocks = code.getRegionGraph().regions.filter((region) => region.kind === kind)
      assert.equal(blocks.length, names.length)
      assert.equal(new Set(blocks.map((block) => block.stableId)).size, names.length)
      assert.equal(new Set(blocks.map((block) => block.id)).size, names.length)
      if (kind === 'server-script') {
        const scripts = code.getEmbeddedCodes().filter((entry) => entry.kind === kind)
        assert.deepEqual(scripts.map((entry) => entry.id), blocks.map((block) => block.id))
        for (const script of scripts) {
          assert.equal(code.associatedScriptMappings.get(script.id), script.mappings)
        }
      }
      return blocks
    }
  }

  test(`${kind}: repeated inserts reserve moved IDs before allocating new ones`, () => {
    const edit = editor()
    const [original] = edit('A')
    const [edited] = edit('B')
    assert.equal(edited.id, original.id)
    assert.equal(edited.dirty, true)
    const [inserted, moved] = edit('A', 'B')
    assert.equal(moved.id, original.id)
    assert.equal(moved.dirty, false)
    assert.equal(inserted.dirty, true)
    const [changed] = edit('C', 'B')
    assert.equal(changed.id, inserted.id)
    const [another, c, b] = edit('A', 'C', 'B')
    assert.equal(c.id, inserted.id)
    assert.equal(b.id, original.id)
    const reordered = edit('B', 'A', 'C')
    assert.deepEqual(reordered.map((block) => block.id), [b.id, another.id, c.id])
    assert.ok(reordered.every((block) => !block.dirty))
  })

  test(`${kind}: identical blocks keep distinct nearest matches across edits`, () => {
    const edit = editor()
    const [first, middle, last] = edit('A', 'B', 'A')
    const moved = edit('B', 'A', 'A', 'A')
    assert.deepEqual(moved.slice(0, 3).map((block) => block.id), [middle.id, first.id, last.id])
    assert.deepEqual(moved.map((block) => block.dirty), [false, false, false, true])
    const repeated = edit('B', 'A', 'A', 'A')
    assert.deepEqual(repeated.map((block) => block.id), moved.map((block) => block.id))
    assert.ok(repeated.every((block) => !block.dirty))
  })
}

test('incremental diagnostics after reinsertion match a freshly opened document', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-virtual-identity-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const pages = path.join(root, 'pb_hooks', 'pages')
  fs.mkdirSync(pages, { recursive: true })
  const uri = URI.file(path.join(pages, 'index.ejs')).toString()
  const incremental = new PocketPagesLanguageCore()
  const fresh = new PocketPagesLanguageCore()
  const a = server('missingFirst')
  const b = server('missingSecond')
  const text = [a, b, template('missingTemplate')].join('\n')

  function diagnostics(core) {
    const { service, filePath, documentText } = core.getDocumentContextByUri(uri)
    return service.getDiagnostics(filePath, documentText)
      .map(({ code, category, message, start, end }) => ({ code, category, message, start, end }))
      .sort((left, right) => left.start - right.start)
  }

  incremental.openDocument({ uri, languageId: 'ejs', version: 1, text: a })
  diagnostics(incremental)
  incremental.updateDocument({ uri, languageId: 'ejs', version: 2, text: b })
  diagnostics(incremental)
  incremental.updateDocument({ uri, languageId: 'ejs', version: 3, text })
  fresh.openDocument({ uri, languageId: 'ejs', version: 1, text })
  const expected = diagnostics(fresh)
  for (const name of ['missingFirst', 'missingSecond', 'missingTemplate']) {
    assert.ok(expected.some((entry) => entry.start === text.indexOf(name) && entry.message.includes(name)), name)
  }
  assert.deepEqual(diagnostics(incremental), expected)
})
