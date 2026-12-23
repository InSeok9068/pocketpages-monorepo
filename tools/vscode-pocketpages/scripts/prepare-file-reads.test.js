'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { PocketPagesLanguageServiceManager } = require('../packages/language-service/language-service')

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-prepare-reads-'))
  const app = path.join(root, 'apps', 'demo')
  const page = path.join(app, 'pb_hooks', 'pages', 'index.ejs')
  const schemaPath = path.join(app, 'pb_schema.json')
  const schema = (type) =>
    JSON.stringify([
      { id: 'c1', name: 'books', type: 'base', fields: Array.from({ length: 10 }, (_, index) => ({ id: `f${index}`, name: `field${index}`, type })) },
    ])
  const files = {
    [schemaPath]: schema('text'),
    [path.join(app, 'pb_data', 'types.d.ts')]: '',
    [path.join(app, 'types.d.ts')]: '',
    [path.join(app, 'pocketpages-globals.d.ts')]: '',
    [page]: '',
  }
  for (const [filePath, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(filePath, text)
  }
  const service = new PocketPagesLanguageServiceManager().getServiceForFile(page)
  t.after(() => {
    service.dispose()
    fs.rmSync(root, { recursive: true, force: true })
  })
  function prepare(fieldCount) {
    const reads = Array.from({ length: fieldCount }, (_, index) => `record.get('field${index}')`).join('\n')
    const text = `<script server>\nconst record = $app.findRecordById('books', 'x')\n${reads}\n</script>\n`
    const { state } = service.prepareDiagnosticsVirtualState(page, text)
    return service.getFileState(state.serverBlocks[0].fileName).text
  }
  return { prepare, schema, schemaPath }
}

test('문서 준비 중 스키마 읽기 횟수는 사용하는 필드 수에 비례하지 않는다', (t) => {
  const { prepare } = fixture(t)
  const { readFileSync } = fs
  let count = 0
  t.mock.method(fs, 'readFileSync', function (filePath, ...args) {
    if (path.basename(String(filePath)) === 'pb_schema.json') count += 1
    return readFileSync.call(this, filePath, ...args)
  })
  prepare(0)
  for (const fieldCount of [1, 10]) {
    count = 0
    prepare(fieldCount)
    assert.equal(count, 1, `${fieldCount} fields`)
  }
})

test('준비가 끝나면 읽은 내용을 버리고 다음 준비에서 바뀐 스키마를 반영한다', (t) => {
  const { prepare, schema, schemaPath } = fixture(t)
  assert.match(prepare(1), /"field0": string;/)
  fs.writeFileSync(schemaPath, schema('bool'))
  assert.match(prepare(2), /"field0": boolean;/)
})
