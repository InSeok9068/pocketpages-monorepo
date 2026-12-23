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

function createFixture(t) {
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

  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\${path.basename(root)}` : path.join(root, 'test.sock')
  daemon = spawn(process.execPath, [path.join(scripts, 'diag-pocketpages-daemon.js'), '--pipe', pipe], {
    cwd: root, stdio: ['ignore', 'ignore', 'inherit'], timeout: 90000, windowsHide: true,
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

  function local(target) {
    const result = spawnSync(process.execPath, [path.join(scripts, 'diag-pocketpages.js'), '--no-daemon', target], {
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
    const normalize = (text) => text.trim().replace(/\d+\.\d+s\./g, 'TIME.')
    assert.equal(normalize(output), normalize(result.stdout))
  }

  return { root, service, other, page, schema, request, check, local, compareLocal }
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
