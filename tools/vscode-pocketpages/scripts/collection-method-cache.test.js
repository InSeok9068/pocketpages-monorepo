'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { PocketPagesProjectIndex, getCollectionMethodDiskCachePath } = require('../packages/language-service/project-index')

function createApp(t, methodName) {
  const appRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pocketpages-collection-methods-'))
  const typesText = `declare var $app: {\n  ${methodName}(collectionModelOrIdentifier: any, id: string): any\n  ${methodName}Total(count: number): number\n}\n`
  fs.mkdirSync(path.join(appRoot, 'pb_hooks', 'pages'), { recursive: true })
  fs.mkdirSync(path.join(appRoot, 'pb_data'), { recursive: true })
  fs.writeFileSync(path.join(appRoot, 'pb_data', 'types.d.ts'), typesText)
  const cachePath = getCollectionMethodDiskCachePath(typesText)
  t.after(() => {
    fs.rmSync(appRoot, { recursive: true, force: true })
    fs.rmSync(cachePath, { force: true })
  })
  return { appRoot, cachePath }
}

test('컬렉션 메서드 이름은 types.d.ts 내용 기준 디스크 캐시를 다시 사용한다', (t) => {
  const { appRoot, cachePath } = createApp(t, `findProbe${process.pid}${Date.now()}`)
  const methodNames = new PocketPagesProjectIndex(appRoot).getCollectionMethodNames()
  assert.ok(methodNames.some((name) => name.startsWith('findProbe') && !name.endsWith('Total')), methodNames.join(', '))
  assert.deepEqual(JSON.parse(fs.readFileSync(cachePath, 'utf8')).methodNames, methodNames)

  fs.writeFileSync(cachePath, JSON.stringify({ methodNames: ['cachedOnlyMethod'] }))
  assert.deepEqual(new PocketPagesProjectIndex(appRoot).getCollectionMethodNames(), ['cachedOnlyMethod'])
})

test('깨진 디스크 캐시는 무시하고 다시 계산해 덮어쓴다', (t) => {
  const { appRoot, cachePath } = createApp(t, `findBroken${process.pid}${Date.now()}`)
  fs.mkdirSync(path.dirname(cachePath), { recursive: true })
  for (const broken of ['{not json', JSON.stringify({ methodNames: [] }), JSON.stringify({ methodNames: [1] })]) {
    fs.writeFileSync(cachePath, broken)
    const methodNames = new PocketPagesProjectIndex(appRoot).getCollectionMethodNames()
    assert.ok(methodNames.some((name) => name.startsWith('findBroken')), `${broken}: ${methodNames.join(', ')}`)
    assert.deepEqual(JSON.parse(fs.readFileSync(cachePath, 'utf8')).methodNames, methodNames)
  }
})
