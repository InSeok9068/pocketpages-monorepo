const { dateutil } = require('@pocketpages/utils')
const { loadSettings } = require('./settings-data')

const COOKIE_NAME = 'deario_unlock'
const UNLOCK_SECONDS = 60 * 60 * 24 * 30
const FAILURES_PER_STEP = 5
const LOCKOUT_SECONDS = [30, 60, 300, 900]

/**
 * 잠금 해제 쿠키를 서명할 키를 만듭니다. PIN이나 비밀번호를 바꾸면 이전 쿠키가 무효가 됩니다.
 * @param {any} user 로그인한 사용자 Record
 * @param {any} settings 사용자 설정 Record
 * @returns {string} 서명 키
 */
function unlockKey(user, settings) {
  return $security.sha256(String(user.tokenKey()) + ':' + String(settings.getRaw('app_lock_pin').hash))
}

/**
 * 앱 잠금 상태를 확인합니다.
 * @param {any} app PocketBase 앱
 * @param {{ auth?: any, cookies: (name: string) => any }} request 요청 객체
 * @returns {boolean} PIN 입력이 필요하면 true
 */
function isLocked(app, request) {
  if (!request.auth) return false
  const settings = loadSettings(app, String(request.auth.get('id')))
  if (!settings.get('app_lock_enabled')) return false

  const token = String(request.cookies(COOKIE_NAME) || '')
  if (!token) return true
  try {
    return $security.parseJWT(token, unlockKey(request.auth, settings)).userId !== String(request.auth.get('id'))
  } catch (_exception) {
    return true
  }
}

/**
 * 이 브라우저의 잠금을 풉니다. 세션 쿠키는 PWA 종료 후에도 남을 수 있습니다.
 * @param {any} app PocketBase 앱
 * @param {any} user 로그인한 사용자 Record
 * @param {{ cookie: (name: string, value: string, options: any) => any }} response 응답 객체
 * @param {boolean} isSecure HTTPS에서만 쿠키를 보낼지 여부
 */
function unlock(app, user, response, isSecure) {
  const userId = String(user.get('id'))
  const token = $security.createJWT({ userId: userId }, unlockKey(user, loadSettings(app, userId)), UNLOCK_SECONDS)
  response.cookie(COOKIE_NAME, token, { path: '/', httpOnly: true, sameSite: 'lax', secure: isSecure })
}

/**
 * 이 브라우저를 다시 잠급니다.
 * @param {{ cookie: (name: string, value: string, options: any) => any }} response 응답 객체
 */
function lock(response) {
  response.cookie(COOKIE_NAME, '', { path: '/', maxAge: 0, expires: new Date(0) })
}

/**
 * PIN 형식을 확인합니다.
 * @param {string} pin 입력한 PIN
 * @returns {boolean} 숫자 4~20자리면 true
 */
function isPinFormat(pin) {
  return /^\d{4,20}$/.test(pin)
}

/**
 * PIN 재시도까지 남은 시간을 안내합니다.
 * @param {number} seconds 남은 초
 * @returns {string} 대기 안내
 */
function lockoutMessage(seconds) {
  const minutes = Math.floor(seconds / 60)
  const time = [minutes ? minutes + '분' : '', seconds % 60 ? (seconds % 60) + '초' : ''].join(' ').trim()
  return 'PIN을 여러 번 틀렸습니다. ' + time + ' 후 다시 시도해주세요.'
}

/**
 * PIN을 확인하고 연속 실패 5회마다 대기 시간을 늘립니다.
 * @param {any} txApp PocketBase 트랜잭션
 * @param {any} settings 사용자 설정 Record
 * @param {string} pin 입력한 PIN
 * @returns {string} 오류 문구. 맞으면 빈 문자열
 */
function checkPin(txApp, settings, pin) {
  const lockedUntil = Date.parse(String(settings.get('app_lock_until')).replace(' ', 'T'))
  const remaining = Math.ceil((lockedUntil - Date.now()) / 1000)
  if (remaining > 0) return lockoutMessage(remaining)

  if (settings.getRaw('app_lock_pin').validate(pin)) {
    settings.set('app_lock_failures', 0)
    settings.set('app_lock_until', '')
    txApp.save(settings)
    return ''
  }

  const failures = Number(settings.get('app_lock_failures')) + 1
  settings.set('app_lock_failures', failures)
  let message = 'PIN이 올바르지 않습니다.'
  if (failures % FAILURES_PER_STEP === 0) {
    const step = Math.min(failures / FAILURES_PER_STEP, LOCKOUT_SECONDS.length)
    const seconds = LOCKOUT_SECONDS[step - 1]
    settings.set('app_lock_until', dateutil.toDbDateTime(new Date(Date.now() + seconds * 1000)))
    message = lockoutMessage(seconds)
  }
  txApp.save(settings)
  return message
}

/**
 * 잠금 화면에서 입력한 PIN을 확인합니다.
 * @param {any} app PocketBase 앱
 * @param {string} userId 사용자 id
 * @param {string} pin 입력한 PIN
 * @returns {string} 오류 문구. 맞으면 빈 문자열
 */
function verifyPin(app, userId, pin) {
  let message = ''
  app.runInTransaction(function (txApp) {
    const settings = loadSettings(txApp, userId)
    message = settings.get('app_lock_enabled') ? checkPin(txApp, settings, pin) : ''
  })
  return message
}

/**
 * 앱 잠금을 켜거나 PIN을 바꿉니다. 이미 켜져 있으면 현재 PIN이 맞아야 합니다.
 * @param {any} app PocketBase 앱
 * @param {string} userId 사용자 id
 * @param {string} currentPin 현재 PIN
 * @param {string} pin 새 PIN
 * @returns {string} 오류 문구. 저장했으면 빈 문자열
 */
function savePin(app, userId, currentPin, pin) {
  let message = ''
  app.runInTransaction(function (txApp) {
    const settings = loadSettings(txApp, userId)
    message = settings.get('app_lock_enabled') ? checkPin(txApp, settings, currentPin) : ''
    if (message) return
    settings.set('app_lock_enabled', true)
    settings.set('app_lock_pin', pin)
    txApp.save(settings)
  })
  return message
}

/**
 * 현재 PIN을 확인한 뒤 앱 잠금을 끕니다.
 * @param {any} app PocketBase 앱
 * @param {string} userId 사용자 id
 * @param {string} currentPin 현재 PIN
 * @returns {string} 오류 문구. 껐으면 빈 문자열
 */
function disable(app, userId, currentPin) {
  let message = ''
  app.runInTransaction(function (txApp) {
    const settings = loadSettings(txApp, userId)
    if (!settings.get('app_lock_enabled')) return
    message = checkPin(txApp, settings, currentPin)
    if (message) return
    settings.set('app_lock_enabled', false)
    settings.set('app_lock_pin', '')
    txApp.save(settings)
  })
  return message
}

module.exports = {
  disable,
  isLocked,
  isPinFormat,
  lock,
  savePin,
  unlock,
  verifyPin,
}
