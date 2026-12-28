import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const serviceDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const appsDir = path.dirname(serviceDir)
const superuser = { identity: 'harness@pocketpages.test', password: 'deario-harness-password' }

/**
 * 로컬 pb_data를 건드리지 않고, 빈 DB에 pb_schema.json을 적용한 사본 서비스를 띄웁니다.
 * @param {{ port: number }} options 서버 포트
 * @returns {Promise<{ baseUrl: string, storageDir: string, admin: Function, signUp: Function, stop: Function }>}
 */
export async function startDeario({ port }) {
  const baseUrl = `http://127.0.0.1:${port}`
  const root = mkdtempSync(path.join(appsDir, '.deario-test-'))
  let child
  let output = ''

  async function stop() {
    if (child?.exitCode === null) {
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' })
      else child.kill('SIGTERM')
      await delay(300)
    }
    assert.ok(path.basename(root).startsWith('.deario-test-'))
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }

  async function api(method, pathname, body, token = '') {
    const response = await fetch(`${baseUrl}/api/${pathname}`, {
      method,
      headers: { 'content-type': 'application/json', 'authorization': token },
      body: body && JSON.stringify(body),
    })
    const text = await response.text()
    if (!response.ok) throw new Error(`${method} ${pathname} ${response.status} ${text}`)
    return text ? JSON.parse(text) : null
  }

  try {
    cpSync(path.join(serviceDir, 'pb_hooks'), path.join(root, 'pb_hooks'), { recursive: true })
    cpSync(path.join(serviceDir, 'pb_public'), path.join(root, 'pb_public'), { recursive: true })
    // 로그인 플러그인은 기본 포트(8090)로 요청하므로 테스트 포트로 바꿉니다.
    const configPath = path.join(root, 'pb_hooks/pages/+config.js')
    const config = readFileSync(configPath, 'utf8')
    const testConfig = config.replace(
      "'pocketpages-plugin-js-sdk'",
      `{ name: 'pocketpages-plugin-js-sdk', host: '${baseUrl}' }`
    )
    assert.notEqual(testConfig, config)
    writeFileSync(configPath, testConfig)
    writeFileSync(path.join(root, '.env'), 'APP_ENV=production\nGEMINI_API_KEY=\nONESIGNAL_APPID=\n')
    symlinkSync(realpathSync(path.join(serviceDir, 'node_modules')), path.join(root, 'node_modules'), 'junction')
    const binaryName = process.platform === 'win32' ? 'pocketbase.exe' : 'pocketbase'
    const binary = path.join(root, binaryName)
    copyFileSync(path.join(serviceDir, binaryName), binary)

    spawnSync(binary, ['superuser', 'upsert', superuser.identity, superuser.password], { cwd: root, windowsHide: true })
    child = spawn(binary, ['serve', '--http', `127.0.0.1:${port}`], {
      cwd: root,
      env: { ...process.env, APP_ENV: 'production', GEMINI_API_KEY: '', ONESIGNAL_APPID: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (output += chunk))

    for (let attempt = 0; ; attempt += 1) {
      const isReady = await fetch(`${baseUrl}/api/health`).then(
        (response) => response.ok,
        () => false
      )
      if (isReady) break
      if (attempt === 80 || child.exitCode !== null) throw new Error(`service did not start\n${output}`)
      await delay(250)
    }

    const { token } = await api('POST', 'collections/_superusers/auth-with-password', superuser)
    const collections = JSON.parse(readFileSync(path.join(serviceDir, 'pb_schema.json'), 'utf8'))
    await api('PUT', 'collections/import', { collections, deleteMissing: false }, token)

    const admin = (method, pathname, body) => api(method, pathname, body, token)
    return {
      baseUrl,
      storageDir: path.join(root, 'pb_data/storage'),
      admin,
      async signUp(email, { approved = true } = {}) {
        const user = await signUp(baseUrl, email)
        if (approved) await admin('PATCH', `collections/users/records/${user.id}`, { deario_enabled: true })
        return user
      },
      stop,
    }
  } catch (error) {
    await stop()
    throw error
  }
}

async function signUp(baseUrl, email) {
  const user = createBrowser(baseUrl)
  const password = 'deario-test-password'
  const response = await user.post('/xapi/auth/sign-up', { email, password, passwordConfirm: password })
  assert.equal(response.status, 303)
  assert.equal(response.headers.get('location'), '/')
  const token = JSON.parse(decodeURIComponent(user.cookies.get('pb_auth'))).token
  const { id } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString())
  return { ...user, id, token }
}

/**
 * 쿠키를 기억하는 요청 도우미를 만듭니다.
 * @param {string} baseUrl 서버 주소
 */
export function createBrowser(baseUrl) {
  const cookies = new Map()

  async function send(method, pathname, body, headers = {}) {
    const response = await fetch(baseUrl + pathname, {
      method,
      body,
      redirect: 'manual',
      headers: { ...headers, cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; ') },
    })
    for (const cookie of response.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie)
      if (value) cookies.set(name, value)
      else cookies.delete(name)
    }
    return response
  }

  return {
    cookies,
    get: (pathname, headers) => send('GET', pathname, undefined, headers),
    htmx: (pathname) => send('GET', pathname, undefined, { 'HX-Request': 'true' }),
    post: (pathname, fields) => send('POST', pathname, new URLSearchParams(fields)),
    postForm: (pathname, form) => send('POST', pathname, form, { 'HX-Request': 'true' }),
  }
}

/** htmx 오류 응답에서 안내 문구를 꺼냅니다. */
export function htmxError(response) {
  return JSON.parse(response.headers.get('hx-trigger') || '{}')['deario:error']?.message
}
