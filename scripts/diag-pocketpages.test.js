'use strict'

const assert = require('node:assert/strict')
const { spawn, spawnSync } = require('node:child_process')
const { once } = require('node:events')
const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { setTimeout: delay } = require('node:timers/promises')

function write(filePath, text) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, text)
}

function createFixture(t, env = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-diag-'))
  let daemon
  t.after(async () => {
    if (daemon && daemon.exitCode === null && daemon.signalCode === null) {
      const closed = once(daemon, 'close')
      daemon.kill()
      await closed
    }
    fs.rmSync(root, { recursive: true, force: true })
  })
  const scripts = path.join(root, 'scripts')
  fs.mkdirSync(scripts)
  for (const name of ['diag-pocketpages.js', 'diag-pocketpages-core.js', 'diag-pocketpages-daemon.js']) {
    fs.copyFileSync(path.join(__dirname, name), path.join(scripts, name))
  }
  fs.symlinkSync(path.resolve(__dirname, '../tools'), path.join(root, 'tools'), 'junction')
  const service = path.join(root, 'apps', 'demo')
  const page = path.join(service, 'pb_hooks', 'pages', 'index.ejs')
  const schema = path.join(service, 'pb_schema.json')
  write(page, '<p>demo</p>')
  const other = path.join(root, 'apps', 'other')
  write(path.join(other, 'pb_hooks', 'pages', 'index.ejs'), '<p>other</p>')

  // CLI도 이 데몬에 연결하도록 복사한 스크립트의 IPC 경로를 그대로 쓴다.
  const pipe = require(path.join(scripts, 'diag-pocketpages-core.js')).getDiagIpcPath()
  daemon = spawn(process.execPath, [path.join(scripts, 'diag-pocketpages-daemon.js'), '--pipe', pipe], {
    cwd: root, stdio: ['ignore', 'ignore', 'inherit'], timeout: 90000, windowsHide: true, env: { ...process.env, ...env },
  })

  async function request(rawTarget) {
    for (let attempt = 0; ; attempt++) {
      const socket = net.createConnection(pipe)
      try {
        await once(socket, 'connect')
      } catch (error) {
        if (!['ENOENT', 'ECONNREFUSED'].includes(error.code) || attempt >= 100 || daemon.exitCode !== null) throw error
        await delay(50)
        continue
      }
      socket.setTimeout(20000, () => socket.destroy(new Error('Daemon response timed out')))
      socket.setEncoding('utf8')
      socket.write(`${JSON.stringify({ rawTarget })}\n`)
      let text = ''
      for await (const chunk of socket) text += chunk
      const messages = text.trim().split('\n').map((line) => JSON.parse(line))
      const response = messages.pop()
      assert.equal(response.type, 'result')
      return { ...response, hit: !messages.some((message) => message.type === 'line') }
    }
  }

  function local(target, options = ['--no-daemon']) {
    const result = spawnSync(process.execPath, [path.join(scripts, 'diag-pocketpages.js'), ...options, target], {
      cwd: root, encoding: 'utf8', timeout: 20000,
    })
    assert.ifError(result.error)
    return result
  }

  async function check(target, exitCode, hit = false) {
    const response = await request(target)
    assert.equal(response.ok, true, response.error)
    assert.equal(response.hit, hit, `cache hit: ${target || 'all'}`)
    assert.equal(response.result.exitCode, exitCode, response.result.output)
    return response.result.output
  }

  function compareLocal(target, output, exitCode) {
    const result = local(target)
    assert.equal(result.status, exitCode, result.stderr)
    assert.equal(result.stderr, '')
    const normalize = (text) => text.replace(/^Total time: .*$/m, '').trim().replace(/in \d+\.\d+s\.|\(cached\)\./g, 'TIME.')
    assert.equal(normalize(output), normalize(result.stdout))
  }

  return { daemon, root, service, other, page, schema, request, check, local, compareLocal }
}

test('파일·서비스·전체 진단은 손상된 스키마를 거부하고 복구 및 스키마 없는 프로젝트를 허용한다', async (t) => {
  const { service, page, schema, request, check, local } = createFixture(t)
  const targets = [page, service, '']
  await check(page, 0)
  write(schema, '[]')
  for (const target of targets) {
    await check(target, 0)
    await check(target, 0, true)
  }
  for (const invalid of ['[', '{}']) {
    write(schema, invalid)
    for (const target of targets) {
      const response = await request(target)
      assert.equal(response.ok, false)
      assert.ok(response.error.toLowerCase().includes(schema.toLowerCase()), response.error)
      const result = local(target)
      assert.equal(result.status, 1)
      assert.equal(result.stderr.trim(), response.error)
    }
  }
  write(schema, '[ ]')
  for (const target of targets) await check(target, 0)
  fs.unlinkSync(schema)
  await check(service, 0)
})

test('외부 선언 수정·삭제·복구 시 해당 서비스의 파일 및 전체 캐시만 무효화한다', async (t) => {
  const { root, service, other, page, check, compareLocal } = createFixture(t)
  const declaration = path.join(root, 'shared', 'value.d.ts')
  write(path.join(service, 'types.d.ts'), '/// <reference path="../../shared/value.d.ts" />')
  write(page, '<script server>const text = sharedValue.toUpperCase()</script>')
  write(declaration, 'declare const sharedValue: string')
  for (const target of [page, service, other, '']) {
    await check(target, 0)
    await check(target, 0, true)
  }
  const { mtime } = fs.statSync(declaration)
  write(declaration, 'declare const sharedValue: number')
  fs.utimesSync(declaration, mtime, mtime)
  const failure = await check(page, 1)
  assert.match(failure, /toUpperCase/)
  compareLocal(page, failure, 1)
  await check(page, 1, true)
  await check(service, 1)
  await check(service, 1, true)
  await check('', 1)
  await check(other, 0, true)
  write(declaration, 'declare const sharedValue: string')
  compareLocal(service, await check(service, 0), 0)
  await check(page, 0)
  fs.unlinkSync(declaration)
  assert.match(await check(service, 1), /sharedValue/)
  await check(service, 1, true)
  write(declaration, 'declare const sharedValue: string')
  await check(service, 0)
})

test('패키지 선언·types 진입점·서비스 및 루트 패키지 메타데이터 변경을 감지한다', async (t) => {
  const { root, service, page, check, compareLocal } = createFixture(t)
  const pkg = path.join(root, 'node_modules', 'diag-box')
  const manifest = path.join(pkg, 'package.json')
  const entry = path.join(pkg, 'box.d.ts')
  write(manifest, '{"types":"box.d.ts"}')
  write(entry, 'export type Box = string')
  write(path.join(service, 'types.d.ts'), 'declare const box: import("diag-box").Box')
  write(page, '<script server>const text = box.toUpperCase()</script>')
  await check(service, 0)
  await check(service, 0, true)
  write(entry, 'export type Box = number')
  compareLocal(service, await check(service, 1), 1)
  await check(service, 1, true)
  fs.unlinkSync(entry)
  compareLocal(service, await check(service, 0), 0)
  await check(service, 0, true)
  write(entry, 'export type Box = number')
  await check(service, 1)
  write(path.join(pkg, 'next.d.ts'), 'export type Box = string')
  write(manifest, '{"types":"next.d.ts"}')
  await check(service, 0)
  write(entry, 'export type Box = boolean')
  await check(service, 0, true)
  for (const file of [path.join(service, 'package.json'), path.join(root, 'package-lock.json')]) {
    write(file, '{}')
    await check(service, 0)
    await check(service, 0, true)
    write(file, '{"version":"1.0.0"}')
    await check(service, 0)
  }
})

test('선언 파일이 없는 공용 패키지는 안쪽 JS의 변경·삭제·복구도 감지한다', async (t) => {
  const { root, page, request, local } = createFixture(t)
  const returns = (value) => `module.exports = { read() { return ${value} } }`
  const inner = path.join(root, 'packages', 'box', 'inner.js')
  write(path.join(root, 'packages', 'box', 'package.json'), '{"name":"box","main":"index.js"}')
  write(path.join(root, 'packages', 'box', 'index.js'), returns('require("./inner").read()'))
  write(inner, returns('"s"'))
  fs.mkdirSync(path.join(root, 'node_modules'))
  fs.symlinkSync(path.join(root, 'packages', 'box'), path.join(root, 'node_modules', 'box'), 'junction')
  write(page, '<script server>require("box").read().trim()</script>')

  async function check(exitCode) {
    const response = await request(page)
    assert.equal(response.hit, false)
    assert.equal(response.result.exitCode, exitCode)
    assert.equal(local(page).status, exitCode)
    assert.equal((await request(page)).hit, true)
  }
  await check(0)
  write(inner, returns('1'))
  await check(1)
  fs.unlinkSync(inner)
  await check(0)
  write(inner, returns('1'))
  await check(1)
})

test('일괄 준비한 서비스 진단은 파일별 진단과 같은 결과를 낸다', (t) => {
  const { runFileDiagnostics, runServiceDiagnostics, collectPagesCodeFiles } = require('./diag-pocketpages-core')
  const { PocketPagesLanguageServiceManager } = require('../tools/vscode-pocketpages/packages/language-service/language-service')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-diag-batch-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const pages = path.join(root, 'pb_hooks', 'pages')
  write(path.join(root, 'pb_schema.json'), JSON.stringify([{ id: 'c1', name: 'books', type: 'base', fields: [{ id: 'f1', name: 'title', type: 'text' }] }]))
  write(path.join(root, 'pb_data', 'types.d.ts'), '')
  write(path.join(root, 'types.d.ts'), 'declare const count: number')
  write(path.join(root, 'pocketpages-globals.d.ts'), 'declare function resolve(name: string): any\ndeclare function include(name: string, locals?: any): string')
  write(path.join(pages, 'a.ejs'), '<script server>const label = count.toFixed(1)\ncount.trim()</script>\n<%- include("card.ejs", { value: count, extra: label }) %>')
  write(path.join(pages, 'z.ejs'), '<script server>const service = resolve("label-service")\nservice.makeLabel(1).toFixed()\nservice.missing()</script>\n<%= unknownName %><%- include("gone.ejs") %>')
  write(path.join(pages, '_private', 'card.ejs'), '<p><%= value.toUpperCase() %><%= extra.toFixed() %></p>')
  write(path.join(pages, '_private', 'label-service.js'), 'function makeLabel(value) { return String(value) }\nmodule.exports = { makeLabel }')

  const filePaths = collectPagesCodeFiles(root)
  const toKeys = (issues) => issues.map((issue) => [path.basename(issue.filePath), issue.line, issue.column, issue.code, issue.message].join('|')).sort()
  const single = new PocketPagesLanguageServiceManager()
  const expected = toKeys(filePaths.flatMap((filePath) => runFileDiagnostics(filePath, single).issues))

  const manager = new PocketPagesLanguageServiceManager()
  const service = manager.getServiceForFile(filePaths[0])
  const { getDiagnostics } = service
  const preparedBeforeDiagnosis = []
  service.getDiagnostics = function (...args) {
    preparedBeforeDiagnosis.push(filePaths.filter((filePath) => service.getPreparedDocumentState(filePath)).length)
    return getDiagnostics.apply(this, args)
  }
  const actual = toKeys(runServiceDiagnostics(root, manager).issues)

  assert.deepEqual(actual, expected)
  for (const name of ['a.ejs', 'card.ejs', 'z.ejs']) {
    assert.ok(expected.some((key) => key.startsWith(name)), `${name}: ${expected.join('\n')}`)
  }
  assert.deepEqual(preparedBeforeDiagnosis, filePaths.map(() => filePaths.length))
  service.dispose()
  single.getServiceForFile(filePaths[0]).dispose()
})

test('서비스 결과는 대상 범위가 달라도 재사용하고 바뀐 서비스만 다시 진단한다', async (t) => {
  const { service, other, page, request, compareLocal } = createFixture(t)
  async function run(target, exitCode, reused) {
    const { ok, error, result } = await request(target)
    assert.ok(ok, error)
    assert.equal(result.exitCode, exitCode, result.output)
    assert.equal(result.reusedServiceCount, reused, `reused services: ${target || 'all'}`)
    return result.output
  }
  await run('', 0, 0)
  await run(service, 0, 1)
  await run(other, 0, 1)
  write(page, '<script server>const value = 1\nvalue.trim()</script>')
  const failure = await run('', 1, 1)
  assert.match(failure, /trim/)
  compareLocal('', failure, 1)
  await run(service, 1, 1)
  write(page, '<p>fixed</p>')
  await run(service, 0, 0)
  compareLocal('', await run('', 0, 2), 0)
})

test('재사용한 결과는 과거 시간 대신 cached로 표시하고 이번 실행 시간을 따로 보여준다', async (t) => {
  const { service, page, check, local } = createFixture(t)
  const timed = / in \d+\.\d+s\.$/gm
  const cached = / \(cached\)\.$/gm
  const count = (text, pattern) => (text.match(pattern) || []).length
  async function verify(target, exitCode, first, second) {
    const fresh = await check(target, exitCode)
    assert.deepEqual([count(fresh, timed), count(fresh, cached)], first, fresh)
    const reused = await check(target, exitCode, true)
    assert.deepEqual([count(reused, timed), count(reused, cached)], second, reused)
  }
  await verify(page, 0, [1, 0], [0, 1])
  await verify('', 0, [2, 0], [0, 2])

  // 바뀐 서비스만 시간을 표시하고, 오류 메시지에 든 비슷한 문구는 건드리지 않는다.
  write(page, '<script server>/** @type {"done in 1.23s."} */\nconst value = "x"</script>')
  await verify('', 1, [1, 1], [0, 2])
  const failure = await check('', 1, true)
  assert.match(failure, /^Found 1 issue\(s\) \(cached\)\.$/m)
  assert.match(failure, /done in 1\.23s\./)

  for (const [options, pattern] of [[[], cached], [['--no-daemon'], timed]]) {
    const { status, stdout } = local(service, options)
    assert.equal(status, 1)
    assert.match(stdout, /\nTotal time: \d+\.\d+s\.\n$/)
    if (options.length) assert.equal(count(stdout, cached), 0)
    else assert.equal(count(stdout, timed), 0)
    assert.ok(count(stdout, pattern))
  }
})

test('데몬은 진단 코드가 바뀌면 스스로 종료하고 그대로면 계속 실행된다', async (t) => {
  const { daemon, root, service, check } = createFixture(t, { POCKETPAGES_DIAG_VERSION_CHECK_MS: '100' })
  await check(service, 0)
  await delay(500)
  await check(service, 0, true)
  const closed = once(daemon, 'close', { signal: AbortSignal.timeout(10000) })
  fs.appendFileSync(path.join(root, 'scripts', 'diag-pocketpages-core.js'), '\n// changed\n')
  assert.deepEqual(await closed, [0, null])
})

test('파일과 서비스 진단은 수정 후보를 표시하고 hook 트랜잭션도 검사한다', async (t) => {
  const { page, service, schema, check, compareLocal } = createFixture(t)
  write(schema, JSON.stringify([{ id: 'books', name: 'books', fields: [{ name: 'title', type: 'text' }] }]))
  write(page, "<script server>\nconst book = $app.findRecordById('books', '1')\nbook.get('titel')\n</script>")
  const hook = path.join(service, 'pb_hooks', 'job.pb.js')
  write(hook, '/** @param {core.App} app */\nfunction run(app) { app.runInTransaction(tx => app.save({})) }')
  for (const target of [page, service]) {
    const output = await check(target, 1)
    assert.match(output, /pp-schema-field.*Quick fix: Replace with "title"/)
    if (target === service) {
      assert.match(output, /pp-transaction-app.*Use tx\.save\(\)/)
      assert.doesNotMatch(output, /pp-transaction-app.*Quick fix/)
    }
    compareLocal(target, output, 1)
    assert.match(await check(target, 1, true), /Quick fix: Replace with "title"/)
  }
})
