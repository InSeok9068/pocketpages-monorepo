import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const serviceDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const identity = 'fresh@pocketpages.test'
const password = 'fresh-service-password'

/**
 * 로컬 pb_data를 쓰지 않고 빈 DB에 pb_schema.json을 적용한 서비스를 띄웁니다.
 * @param {{ port: number }} options 서버 포트
 * @returns {Promise<{ baseUrl: string, databasePath: string, admin: (method: string, path: string, body?: object) => Promise<any>, output: () => string, stop: () => Promise<void> }>}
 */
export async function startFreshService({ port }) {
  const binary = ['pocketbase.exe', 'pocketbase'].map((name) => path.join(serviceDir, name)).find(existsSync)
  const root = mkdtempSync(path.join(os.tmpdir(), 'workout-fresh-'))
  const baseUrl = `http://127.0.0.1:${port}`
  const directories = ['--dir', path.join(root, 'pb_data'), '--migrationsDir', path.join(root, 'pb_migrations')]
  spawnSync(binary, ['superuser', 'upsert', identity, password, ...directories], { windowsHide: true })
  const child = spawn(
    binary,
    [
      'serve',
      '--dev',
      ...directories,
      '--hooksDir',
      path.join(serviceDir, 'pb_hooks'),
      '--publicDir',
      path.join(serviceDir, 'pb_public'),
      '--http',
      `127.0.0.1:${port}`,
    ],
    { cwd: serviceDir, stdio: ['ignore', 'pipe', 'pipe'] }
  )
  let output = ''
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (chunk) => {
      output += chunk
    })
  }

  async function stop() {
    if (process.platform === 'win32')
      spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' })
    else child.kill('SIGTERM')
    await delay(300)
    rmSync(root, { force: true, recursive: true, maxRetries: 5 })
  }

  try {
    for (let attempt = 0; ; attempt += 1) {
      const ready = await fetch(`${baseUrl}/api/health`).then(
        (response) => response.ok,
        () => false
      )
      if (ready) break
      if (attempt === 80 || child.exitCode !== null) throw new Error(`service did not start\n${output}`)
      await delay(250)
    }
    const request = async (method, pathname, body, token = '') => {
      const response = await fetch(`${baseUrl}/api/${pathname}`, {
        method,
        headers: { 'content-type': 'application/json', 'authorization': token },
        body: body && JSON.stringify(body),
      })
      const text = await response.text()
      if (!response.ok) throw new Error(`${method} ${pathname} ${response.status} ${text}`)
      return text ? JSON.parse(text) : null
    }
    const { token } = await request('POST', 'collections/_superusers/auth-with-password', { identity, password })
    const collections = JSON.parse(readFileSync(path.join(serviceDir, 'pb_schema.json'), 'utf8'))
    await request('PUT', 'collections/import', { collections, deleteMissing: false }, token)
    return {
      baseUrl,
      databasePath: path.join(root, 'pb_data', 'data.db'),
      admin: (method, pathname, body) => request(method, pathname, body, token),
      output: () => output,
      stop,
    }
  } catch (error) {
    await stop()
    throw error
  }
}
