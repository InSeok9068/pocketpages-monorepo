/*
 * 복구 키 하나로 서로 다른 값 두 개를 만듭니다.
 * - 암호화 키: 휴대폰 밖으로 나가지 않음
 * - 찾기용 값: 서버에 보내며, 서버는 해시만 저장함
 * 복구 키: 무작위 16바이트 + 입력 실수를 찾는 12비트를 28글자로 표시
 */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const KEY_LENGTH = 28
const encoder = new TextEncoder()
const additionalData = encoder.encode('workout-backup-1')

/** 서버가 백업 요청을 거절했거나 응답하지 않았을 때의 오류 */
export class VaultError extends Error {
  constructor(status) {
    super(`Vault request failed: ${status}`)
    this.status = status
  }
}

async function getChecksum(bytes) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return (hash[0] << 4) | (hash[1] >> 4)
}

function toHex(buffer) {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function deriveKeys(recoveryKey) {
  const bytes = await decodeRecoveryKey(recoveryKey)
  if (!bytes) throw new Error('Invalid recovery key')
  const material = await crypto.subtle.importKey('raw', bytes, 'HKDF', false, ['deriveBits', 'deriveKey'])
  const purpose = (info) => ({
    name: 'HKDF',
    hash: 'SHA-256',
    salt: new Uint8Array(),
    info: encoder.encode(`workout-${info}`),
  })
  const token = toHex(await crypto.subtle.deriveBits(purpose('token'), material, 256))
  const key = await crypto.subtle.deriveKey(purpose('encryption'), material, { name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ])
  return { token, key }
}

async function transform(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer())
}

async function encrypt(text, key) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const compressed = await transform(encoder.encode(text), new CompressionStream('gzip'))
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, compressed))
  let binary = ''
  for (const bytes of [iv, sealed]) for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

async function decrypt(data, key) {
  const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0))
  const algorithm = { name: 'AES-GCM', iv: bytes.subarray(0, 12), additionalData }
  const compressed = await crypto.subtle.decrypt(algorithm, key, bytes.subarray(12))
  return new TextDecoder().decode(await transform(compressed, new DecompressionStream('gzip')))
}

async function send(action, body) {
  let response
  let result
  try {
    response = await fetch(`/api/vault/${action}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    })
    result = await response.json()
  } catch {
    throw new VaultError(0)
  }
  if (!response.ok || result?.ok !== true) throw new VaultError(response.ok ? 0 : response.status)
  return result
}

/**
 * 새 복구 키를 만듭니다.
 * @returns {Promise<string>} 네 글자씩 끊은 복구 키
 */
export async function createRecoveryKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  let value = (BigInt(`0x${toHex(bytes)}`) << 12n) | BigInt(await getChecksum(bytes))
  let text = ''
  for (let index = 0; index < KEY_LENGTH; index += 1) {
    text = ALPHABET[Number(value & 31n)] + text
    value >>= 5n
  }
  return text.match(/.{4}/g).join('-')
}

async function decodeRecoveryKey(text) {
  const characters = text.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')
  if (characters.length !== KEY_LENGTH) return null
  let value = 0n
  for (const character of characters) {
    const digit = ALPHABET.indexOf(character)
    if (digit < 0) return null
    value = (value << 5n) | BigInt(digit)
  }
  const bytes = Uint8Array.from((value >> 12n).toString(16).padStart(32, '0').match(/.{2}/g), (pair) =>
    parseInt(pair, 16)
  )
  return (await getChecksum(bytes)) === Number(value & 4095n) ? bytes : null
}

/**
 * 입력한 복구 키를 확인하고 표시 형식으로 정리합니다.
 * @param {string} text 입력한 복구 키
 * @returns {Promise<string>} 잘못된 키면 빈 문자열
 */
export async function normalizeRecoveryKey(text) {
  if (!(await decodeRecoveryKey(text))) return ''
  const characters = text.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')
  return characters.match(/.{4}/g).join('-')
}

/**
 * 내용을 구분하는 값을 만듭니다.
 * @param {string} text 비교할 내용
 * @returns {Promise<string>}
 */
export async function getDigest(text) {
  return toHex(await crypto.subtle.digest('SHA-256', encoder.encode(text)))
}

/**
 * 백업을 암호화해 서버에 올립니다.
 * @param {string} recoveryKey 복구 키
 * @param {string} text 백업 내용
 * @returns {Promise<void>}
 */
export async function saveVault(recoveryKey, text) {
  const { token, key } = await deriveKeys(recoveryKey)
  await send('save', { token, data: await encrypt(text, key) })
}

/**
 * 서버의 백업을 최신순으로 불러와 복호화합니다. 열 수 없는 백업은 뺍니다.
 * @param {string} recoveryKey 복구 키
 * @returns {Promise<{ savedAt: Date, text: string }[]>}
 */
export async function loadVault(recoveryKey) {
  const { token, key } = await deriveKeys(recoveryKey)
  const { backups } = await send('load', { token })
  const opened = await Promise.all(
    backups.map(async ({ savedAt, data }) => {
      try {
        return { savedAt: new Date(savedAt.replace(' ', 'T')), text: await decrypt(data, key) }
      } catch {
        return null
      }
    })
  )
  return opened.filter(Boolean)
}

/**
 * 서버의 백업을 모두 지웁니다.
 * @param {string} recoveryKey 복구 키
 * @returns {Promise<void>}
 */
export async function clearVault(recoveryKey) {
  const { token } = await deriveKeys(recoveryKey)
  await send('delete', { token })
}
