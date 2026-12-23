'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { URI } = require('vscode-uri')
const { PocketPagesLanguageCore } = require('../packages/language-core/language-core')

const PAGES = 'apps/demo/pb_hooks/pages/'
const returns = (value) => `module.exports = { read() { return ${value} } }`
const call = (name, value) => `<%- include("${name}", { value: ${value} }) %>`

// 오래 열어 둔 편집기의 진단이 같은 문서를 새로 연 편집기와 항상 같은지 비교합니다.
function createEditor(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-editor-'))
  const abs = (name) => path.join(root, name)
  const uri = (name) => URI.file(abs(name)).toString()
  const core = new PocketPagesLanguageCore()
  const open = new Map()
  function write(name, text) {
    fs.mkdirSync(path.dirname(abs(name)), { recursive: true })
    fs.writeFileSync(abs(name), text)
  }
  const toDocument = (name, state) => ({ uri: uri(name), languageId: name.endsWith('.ejs') ? 'ejs' : 'javascript', version: state.version, text: state.text })
  function dispose(target) {
    for (const name of open.keys()) target.closeDocument(uri(name))
    target.manager.pruneIdleServices({ idleServiceTtlMs: 0 })
  }
  function pull(target, name, state, previous = {}) {
    target.prepareDocument(uri(name))
    const { service, filePath } = target.getDocumentContextByUri(uri(name))
    const metadata = service.getDiagnosticsLaneMetadata(filePath, state.text, {})
    const ids = service.getDiagnosticsLaneResultIds(filePath, state.text, { laneMetadata: metadata })
    const lanes = {}
    const diagnostics = service.getDiagnostics(filePath, state.text, {
      requirePreparedVirtualState: true,
      currentLaneResultIds: ids,
      currentLaneMetadata: metadata,
      previousLaneResultIds: previous.ids,
      previousLaneMetadata: previous.metadata,
      previousLaneDiagnostics: previous.lanes,
      laneDiagnosticsOut: lanes,
    })
    Object.assign(previous, { ids, metadata, lanes })
    return diagnostics.map((entry) => `${path.basename(name)}:${entry.start} ${entry.code} ${entry.message}`).sort()
  }
  t.after(() => {
    dispose(core)
    fs.rmSync(abs('apps/demo/node_modules'), { recursive: true, force: true })
    fs.rmSync(root, { recursive: true, force: true })
  })
  const base = {
    'apps/demo/pb_schema.json': '[]',
    'apps/demo/pb_data/types.d.ts': 'declare const $app: any',
    'apps/demo/types.d.ts': 'declare const num: number\ndeclare const str: string',
    'apps/demo/pocketpages-globals.d.ts': 'declare function resolve(name: string): any\ndeclare function include(name: string, locals?: any): string',
    'packages/box/package.json': '{"name":"@demo/box","main":"index.js"}',
  }
  for (const [name, text] of Object.entries({ ...base, ...files })) write(name, text)
  fs.mkdirSync(abs('apps/demo/node_modules/@demo'), { recursive: true })
  fs.symlinkSync(abs('packages/box'), abs('apps/demo/node_modules/@demo/box'), 'junction')

  return {
    open: (name) => {
      const state = { version: 1, text: fs.readFileSync(abs(name), 'utf8'), previous: {} }
      open.set(name, state)
      core.openDocument(toDocument(name, state))
    },
    edit: (name, text) => {
      const state = open.get(name)
      state.version += 1
      state.text = text
      core.updateDocument(toDocument(name, state), { prepareVirtualCode: false })
    },
    save: (name) => write(name, open.get(name).text),
    close: (name) => {
      core.closeDocument(uri(name))
      open.delete(name)
    },
    isOpen: (name) => open.has(name),
    disk: (name, text) => {
      const existed = fs.existsSync(abs(name))
      if (text === null) fs.unlinkSync(abs(name))
      else write(name, text)
      const type = text === null ? 'delete' : existed ? 'change' : 'create'
      // 서버는 열려 있는 문서의 내용 변경 이벤트를 무시합니다.
      return type === 'change' && open.has(name) ? 0 : core.handleWatchedFileChanges([{ filePath: abs(name), type }]).affectedUris.length
    },
    reload: () => core.reloadCaches(),
    check: (label = 'warm editor differs from a fresh one') => {
      const fresh = new PocketPagesLanguageCore()
      for (const [name, state] of open) fresh.openDocument(toDocument(name, state))
      const actual = [...open].flatMap(([name, state]) => pull(core, name, state, state.previous))
      const expected = [...open].flatMap(([name, state]) => pull(fresh, name, state))
      dispose(fresh)
      assert.deepEqual(actual, expected, label)
      return actual.join('\n')
    },
  }
}

test('공용 패키지의 JS와 선언이 바뀌면 열린 문서의 타입 진단을 갱신한다', (t) => {
  const page = `${PAGES}index.ejs`
  const editor = createEditor(t, {
    [page]: '<script server>require("@demo/box").read().trim()</script>',
    'packages/box/index.js': returns('require("./inner").read()'),
    'packages/box/inner.js': returns('"s"'),
    'packages/other/index.js': '',
  })
  editor.open(page)
  assert.equal(editor.check(), '')

  // 패키지 안쪽 파일의 변경·삭제·복구
  assert.equal(editor.disk('packages/box/inner.js', returns('1')), 1)
  assert.match(editor.check(), /2339/)
  editor.disk('packages/box/inner.js', null)
  assert.equal(editor.check(), '')
  editor.disk('packages/box/inner.js', returns('1'))
  assert.match(editor.check(), /2339/)
  // 선언 파일 생성·변경·삭제
  editor.disk('packages/box/index.d.ts', 'export function read(): string')
  assert.equal(editor.check(), '')
  editor.disk('packages/box/index.d.ts', 'export function read(): number')
  assert.match(editor.check(), /2339/)
  editor.disk('packages/box/index.d.ts', null)
  editor.disk('packages/box/index.js', returns('"s"'))
  assert.equal(editor.check(), '')

  // 쓰지 않는 파일과 node_modules 내부 변경은 열린 문서를 다시 분석하지 않습니다.
  assert.equal(editor.disk('packages/other/index.js', '// changed'), 0)
  assert.equal(editor.disk('packages/box/node_modules/dep/index.js', ''), 0)
})

test('require한 모듈이 나중에 생기거나 삭제 후 복구되면 다시 찾는다', (t) => {
  for (const [request, target] of [['./helper', `${PAGES}_private/helper.js`], ['../../lib/helper', 'apps/demo/pb_hooks/lib/helper.js']]) {
    const editor = createEditor(t, {
      [`${PAGES}index.ejs`]: '<script server>resolve("data").read().trim()</script>',
      [`${PAGES}_private/data.js`]: returns(`require("${request}").read()`),
    })
    editor.open(`${PAGES}index.ejs`)
    editor.check()
    editor.disk(target, returns('1'))
    assert.match(editor.check(), /2339/)
    editor.disk(target, null)
    editor.check()
    editor.disk(target, returns('1'))
    assert.match(editor.check(), /2339/)
  }
})

test('패키지를 설치한 뒤 캐시를 다시 불러오면 새 패키지의 타입을 찾는다', (t) => {
  const page = `${PAGES}index.ejs`
  const editor = createEditor(t, { [page]: '<script server>require("fresh").read().trim()</script>' })
  editor.open(page)
  assert.equal(editor.check(), '')
  editor.disk('apps/demo/node_modules/fresh/package.json', '{"name":"fresh","main":"index.js"}')
  editor.disk('apps/demo/node_modules/fresh/index.js', returns('1'))
  editor.reload()
  assert.match(editor.check(), /2339/)
})

test('타입 파일이 바뀌어도 저장하지 않은 모듈의 타입으로 partial을 진단한다', (t) => {
  const partial = `${PAGES}_private/card.ejs`
  const module = `${PAGES}_private/data.js`
  const editor = createEditor(t, {
    [`${PAGES}index.ejs`]: `<script server>const item = resolve("data").read()</script>${call('card.ejs', 'item')}`,
    [partial]: '<%= value.trim() %>',
    [module]: returns('1'),
  })
  // partial이 모듈보다 먼저 열려 있어야 모듈보다 먼저 복구됩니다.
  editor.open(partial)
  editor.open(module)
  assert.match(editor.check(), /2339/)
  editor.edit(module, returns('"s"'))
  assert.equal(editor.check(), '')
  editor.disk('apps/demo/types.d.ts', 'declare const num: number\ndeclare const str: string\ndeclare const extra: string')
  assert.equal(editor.check(), '')
})

test('열기·편집·저장·닫기와 스키마·패키지·파일 변경이 섞여도 새로 연 편집기와 진단이 같다', (t) => {
  let seed = 7
  const random = (max) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return (seed >> 8) % max
  }
  const pick = (items) => items[random(items.length)]
  const script = () => `<script server>const item = resolve("${pick(['m1', 'm2'])}").read()\nconst rec = $app.findRecordById("${pick(['books', 'users'])}", "x").get("title")\n${pick(['item.trim()', 'rec.toFixed()', 'require("@demo/box").read().trim()'])}</script>`
  const include = () => call(pick(['p1.ejs', 'p2.ejs']), pick(['num', 'str', 'value', 'item', 'rec']))
  const documents = {
    [`${PAGES}index.ejs`]: () => script() + include(),
    [`${PAGES}other.ejs`]: () => script() + include() + include(),
    [`${PAGES}_private/p1.ejs`]: () => pick(['<%= value.trim() %>', '<%= value.toFixed() %>']) + pick(['', include()]),
    [`${PAGES}_private/p2.ejs`]: () => pick(['<%= value.trim() %>', '<script server>value.toFixed()</script>']) + pick(['', include()]),
    [`${PAGES}_private/m1.js`]: () => returns(pick(['1', '"s"', 'require("@demo/box").read()'])),
    [`${PAGES}_private/m2.js`]: () => returns(pick(['1', '"s"', 'require("./m1").read()'])),
  }
  const shared = {
    'apps/demo/pb_schema.json': () => JSON.stringify([{ id: 'c1', name: 'books', type: 'base', fields: [{ id: 'f1', name: 'title', type: pick(['text', 'number']) }] }]),
    'apps/demo/types.d.ts': () => `declare const num: ${pick(['number', 'string'])}\ndeclare const str: string`,
    'packages/box/index.js': () => returns(pick(['1', '"s"'])),
  }
  const files = { ...documents, ...shared }
  const editor = createEditor(t, Object.fromEntries(Object.entries(files).map(([name, create]) => [name, create()])))
  const names = Object.keys(documents)
  const log = []
  for (const name of names.slice(1, 5)) editor.open(name)
  for (let step = 0; step < 15; step += 1) {
    for (let count = 0; count < 3; count += 1) {
      const name = pick(names)
      const action = pick(['edit', 'edit', 'save', 'close', 'disk', 'shared'])
      const target = action === 'shared' ? pick(Object.keys(shared)) : name
      if (action === 'shared' || action === 'disk') editor.disk(target, files[target]())
      else if (!editor.isOpen(name)) editor.open(name)
      else if (action === 'edit') editor.edit(name, files[name]())
      else editor[action](name)
      log.push(`${action} ${path.basename(target)}`)
    }
    editor.check(`step ${step}: ${log.slice(-9).join(', ')}`)
  }
})
