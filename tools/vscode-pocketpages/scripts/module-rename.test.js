'use strict'

const assert = require('node:assert/strict')
const { fork } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { createMessageConnection, IPCMessageReader, IPCMessageWriter } = require('vscode-jsonrpc/node')
const { TextDocument } = require('vscode-languageserver-textdocument')
const { URI } = require('vscode-uri')

async function startServer(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pocketpages-module-rename-'))
  const app = path.join(root, 'apps', 'fixture')
  const pages = path.join(app, 'pb_hooks', 'pages')
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.mkdirSync(path.join(app, 'pb_data'), { recursive: true })
  fs.writeFileSync(path.join(app, 'pb_data', 'types.d.ts'), '')
  fs.writeFileSync(path.join(app, 'pb_schema.json'), '[]')
  fs.writeFileSync(path.join(app, 'pocketpages-globals.d.ts'), 'declare function resolve(path: string): any;')
  const documents = {}
  const names = new Map()
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(pages, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
    const uri = URI.file(file).toString()
    documents[name] = TextDocument.create(uri, name.endsWith('.ejs') ? 'ejs' : 'javascript', 1, text)
    names.set(uri, name)
  }

  const child = fork(path.join(__dirname, '../packages/language-server/server.js'), ['--node-ipc'], { execArgv: [] })
  const connection = createMessageConnection(new IPCMessageReader(child), new IPCMessageWriter(child))
  t.after(() => {
    connection.dispose()
    child.kill()
  })
  connection.listen()
  await connection.sendRequest('initialize', { processId: process.pid, rootUri: URI.file(root).toString(), capabilities: {} })
  await connection.sendNotification('initialized', {})

  const opened = new Set()
  async function request(method, name, offset, extra) {
    assert.ok(offset >= 0, name)
    const doc = documents[name]
    if (!opened.has(name)) {
      await connection.sendNotification('textDocument/didOpen', {
        textDocument: { uri: doc.uri, languageId: doc.languageId, version: 1, text: doc.getText() },
      })
      opened.add(name)
    }
    return connection.sendRequest(`textDocument/${method}`, {
      textDocument: { uri: doc.uri }, position: doc.positionAt(offset + 1), ...extra,
    })
  }

  return {
    request,
    async references(name, offset, includeDeclaration = true) {
      const refs = await request('references', name, offset, { context: { includeDeclaration } })
      const result = {}
      for (const { uri, range } of refs) {
        const file = names.get(uri)
        assert.ok(file, uri)
        const doc = documents[file]
        result[file] ||= []
        result[file].push(`${doc.offsetAt(range.start)}:${doc.getText(range)}`)
      }
      for (const entries of Object.values(result)) entries.sort()
      return result
    },
    async rename(name, offset, newName) {
      const edit = await request('rename', name, offset, { newName })
      const result = {}
      for (const [uri, edits] of Object.entries(edit.changes)) {
        const file = names.get(uri)
        assert.ok(file, uri)
        result[file] = TextDocument.applyEdits(documents[file], edits)
      }
      return result
    },
  }
}

function matches(text, pattern) {
  return [...text.matchAll(pattern)].map((match) => `${match.index}:${match[0]}`).sort()
}

const lib = '_private/lib.js'
const source = 'function load() { return 42 }\nmodule.exports = { load }\n'
const renamedSource = source.replaceAll('load', 'fetchData')

for (const [file, loader] of [['_private/consumer.js', "require('./lib')"], ['index.ejs', "resolve('lib')"]]) {
  test(`IPC ${loader}: references, aliases, scope and executable shorthand edits`, { timeout: 30000 }, async (t) => {
    const wrap = (body) => file.endsWith('.ejs') ? `<script server>\n${body}\n</script>` : body
    const consumer = (name, shorthand, alias = 'read') => wrap(`const { ${name}, ${name}: ${alias} } = ${loader}
const obj = { ${shorthand}, ${alias === 'read' ? 'read' : `read: ${alias}`}, other: ${name} }
function nested() { return ${name}() + ${alias}() }
function fallback(value) { let prop; ({ prop = ${name} } = value); return prop() }
function shadow(load, read) { return { load, read } }
function local() { return load(); function load() { return 7 } }
{ const load = () => 1; const read = () => 2; shadow(load, read) }
try { throw 1 } catch (load) { shadow(load, 0) }
for (const read of [1]) { shadow(0, read) }
module.exports = [obj.load(), obj.read(), obj.other(), nested(), local(), fallback({}), ${name}(), ${alias}()]`)
    const text = consumer('load', 'load')
    const expected = consumer('fetchData', 'load: fetchData')
    const server = await startServer(t, { [lib]: source, [file]: text })
    const refs = await server.references(lib, source.indexOf('load'))
    const outer = text.slice(0, text.indexOf('function shadow'))
    assert.deepEqual(refs, {
      [lib]: matches(source, /load/g),
      [file]: [...matches(outer, /load|read/g), `${text.lastIndexOf('load')}:load`, `${text.lastIndexOf('read')}:read`].sort(),
    })
    assert.deepEqual(await server.references(file, text.lastIndexOf('read')), refs)
    const definition = await server.request('definition', file, text.lastIndexOf('read'))
    assert.equal([definition].flat()[0].uri.split('/').pop(), 'lib.js')
    const updated = await server.rename(lib, source.lastIndexOf('load'), 'fetchData')
    assert.deepEqual(updated, { [lib]: renamedSource, [file]: expected })
    for (const offset of [text.indexOf('load:'), text.lastIndexOf('load')]) {
      assert.deepEqual(await server.rename(file, offset, 'fetchData'), updated)
    }
    const module = {}
    new Function('module', updated[lib])(module)
    const result = {}
    const body = updated[file].replace('<script server>', '').replace('</script>', '')
    new Function('module', 'resolve', 'require', body)(result, () => module.exports, () => module.exports)
    assert.deepEqual(result.exports, [42, 42, 42, 84, 7, 42, 42, 42])
    assert.deepEqual(await server.rename(file, text.lastIndexOf('read'), 'readLocal'), {
      [file]: consumer('load', 'load', 'readLocal'),
    })
  })
}

test('IPC EJS: module identity, reassignment, template keys and shadowed bindings', { timeout: 30000 }, async (t) => {
  const page = 'route.ejs'
  const caller = (name, shorthand) => `<script server>
const { ${name} } = resolve('lib')
const { 'load': unrelated } = resolve('other')
let service = api.resolve('lib')
service.${name}()
service = resolve('other')
service.load()
function init() { temp = resolve('lib'); temp.${name}() }
temp.load()
resolve('lib').${name}()
function inner() {
  const { load } = resolve('other')
  return { load }
}
function shadow() {
  const run = () => load()
  const load = () => 9
  return run()
}
const obj = { load() { return ${name}() } }
obj.load()
</script>
<%= JSON.stringify({ ${shorthand} }) %><%= ${name}() %>
<script>const obj = { load }; obj.load()</script>`
  const text = caller('load', 'load')
  const server = await startServer(t, { [lib]: source, '_private/other.js': source, [page]: text })
  const templateOffset = text.indexOf('load() %>')
  const info = await server.request('prepareRename', page, templateOffset)
  assert.equal(info.placeholder, 'load')
  const refs = await server.references(page, templateOffset, false)
  assert.deepEqual(refs[lib], [`${source.lastIndexOf('load')}:load`])
  assert.equal(refs[page].length, 7)
  assert.deepEqual(await server.rename(page, templateOffset, 'fetchData'), {
    [lib]: renamedSource,
    [page]: caller('fetchData', 'load: fetchData'),
  })
})

test('IPC workout: findBackups reaches all vault pages without opening the callers', { timeout: 30000 }, async (t) => {
  const pages = path.resolve(__dirname, '../../../apps/workout/pb_hooks/pages')
  const moduleFile = '_private/vault-data.js'
  const files = {}
  for (const file of [moduleFile, 'api/vault/save.ejs', 'api/vault/load.ejs', 'api/vault/delete.ejs']) {
    files[file] = fs.readFileSync(path.join(pages, file), 'utf8')
  }
  const server = await startServer(t, files)
  const refs = await server.references(moduleFile, files[moduleFile].lastIndexOf('findBackups'))
  const updated = await server.rename(moduleFile, files[moduleFile].indexOf('findBackups'), 'listBackups')
  for (const [file, text] of Object.entries(files)) {
    assert.deepEqual(refs[file], matches(text, /findBackups/g), file)
    assert.equal(refs[file].length, 2, file)
    assert.equal(updated[file], text.replaceAll('findBackups', 'listBackups'), file)
  }
})
