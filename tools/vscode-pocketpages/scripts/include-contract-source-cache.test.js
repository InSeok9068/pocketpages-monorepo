'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { PocketPagesLanguageServiceManager } = require('../packages/language-service/language-service')

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-include-contract-'))
  const app = path.join(root, 'apps', 'demo')
  const typesPath = path.join(app, 'types.d.ts')
  const partialPath = path.join(app, 'pb_hooks', 'pages', '_private', 'card.ejs')
  const files = {
    [path.join(app, 'pb_schema.json')]: '[]',
    [path.join(app, 'pb_data', 'types.d.ts')]: '',
    [path.join(app, 'pocketpages-globals.d.ts')]: 'declare function resolve(name: string): any;',
    [typesPath]: 'declare const firstName: string;\n',
    [partialPath]: '<%= firstName %>\n<%= otherName %>\n',
  }
  for (const [filePath, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(filePath, text)
  }
  const service = new PocketPagesLanguageServiceManager().getServiceForFile(partialPath)
  t.after(() => {
    service.dispose()
    fs.rmSync(root, { recursive: true, force: true })
  })
  return { service, typesPath, partialPath }
}

function localNames(service, partialPath) {
  return service.getIncludeContractLocals(partialPath).map((local) => local.name).sort()
}

test('같은 크기·수정 시각으로 바뀐 ambient 타입도 include 계약 AST를 다시 만든다', (t) => {
  const { service, typesPath, partialPath } = fixture(t)
  const fixedTime = new Date(Math.floor(Date.now() / 1000) * 1000 - 60000)
  fs.utimesSync(typesPath, fixedTime, fixedTime)
  assert.deepEqual(localNames(service, partialPath), ['otherName'])

  const before = fs.statSync(typesPath)
  fs.writeFileSync(typesPath, 'declare const otherName: string;\n')
  fs.utimesSync(typesPath, before.atime, before.mtime)
  const after = fs.statSync(typesPath)
  assert.equal(after.size, before.size)
  assert.equal(after.mtimeMs, before.mtimeMs)

  assert.deepEqual(localNames(service, partialPath), ['firstName'])
})
