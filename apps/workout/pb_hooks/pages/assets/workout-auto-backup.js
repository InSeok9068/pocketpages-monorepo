import { backupVersion, describeBackup, offerBackup, readBackup, showBackupView } from './workout-backup.js'
import { readAll } from './workout-store.js'
import { showToast } from './workout-toast.js'
import {
  clearVault,
  createRecoveryKey,
  getDigest,
  loadVault,
  normalizeRecoveryKey,
  saveVault,
  VaultError,
} from './workout-vault.js'

/*
 * 저장 위치: localStorage 'workout-auto-backup' (자동 백업을 켠 휴대폰에만 있음)
 * { "key": 복구 키, "savedAt": 마지막 성공 시각, "digest": 마지막으로 올린 내용, "failed": 최근 시도 실패 여부,
 *   "pending": 1분 제한으로 미뤄진 변경이 있는지 }
 */
const storageKey = 'workout-auto-backup'
const retryDelay = 60000
const storageUnavailable = '브라우저의 설정 저장소를 쓸 수 없어 자동 백업을 켜거나 변경할 수 없어요.'
const status = document.querySelector('#backup-status')
const summary = document.querySelector('#auto-summary')
const settingsButton = document.querySelector('#auto-settings')
const restoreButton = document.querySelector('#auto-restore')
const keyText = document.querySelector('#auto-key')
const copyButton = document.querySelector('#copy-key')
const shareButton = document.querySelector('#share-key')
const keptLabel = document.querySelector('#key-kept-label')
const keptInput = document.querySelector('#key-kept')
const enableButton = document.querySelector('#enable-auto')
const saveNowButton = document.querySelector('#save-now')
const disableButton = document.querySelector('#disable-auto')
const keepButton = document.querySelector('#keep-remote')
const clearButton = document.querySelector('#clear-remote')
const restoreForm = document.querySelector('#restore-form')
const restoreKey = document.querySelector('#restore-key')
const versionList = document.querySelector('#restore-versions')

let newKey = ''
let running = Promise.resolve()
let retryTimer = null

function readConfig() {
  try {
    return JSON.parse(localStorage.getItem(storageKey))
  } catch {
    return null
  }
}

function cancelRetry() {
  clearTimeout(retryTimer)
  retryTimer = null
}

function writeConfig(config) {
  localStorage.setItem(storageKey, JSON.stringify(config))
  if (!config.pending) cancelRetry()
  showSummary()
}

function formatDate(date) {
  return date.toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

function showSummary() {
  const config = readConfig()
  const last = config?.savedAt ? `마지막 ${formatDate(new Date(config.savedAt))}` : ''
  if (!config) summary.textContent = '꺼짐'
  else if (config.failed) summary.textContent = ['켜짐 · 최근 백업을 올리지 못했어요', last].filter(Boolean).join(' · ')
  else if (config.pending) summary.textContent = ['켜짐 · 백업 대기 중', last].filter(Boolean).join(' · ')
  else summary.textContent = `켜짐 · ${last}`
  settingsButton.textContent = config ? '설정' : '켜기'
}

function describeError(error) {
  if (error.name === 'SecurityError' || error.name === 'QuotaExceededError') return storageUnavailable
  if (!(error instanceof VaultError) || error.status === 0) return '서버에 연결하지 못했어요. 잠시 뒤에 다시 해 주세요.'
  if (error.status === 429) return '방금 백업했어요. 1분 뒤에 다시 해 주세요.'
  if (error.status === 413) return '백업이 너무 커서 올릴 수 없어요.'
  return '지금은 서버 백업을 쓸 수 없어요.'
}

async function readSnapshot() {
  const data = await readAll()
  return { data, digest: await getDigest(JSON.stringify(data)) }
}

async function upload(key, { data, digest }) {
  const exportedAt = new Date().toISOString()
  await saveVault(key, JSON.stringify({ app: 'workout', version: backupVersion, exportedAt, ...data }))
  return { key, savedAt: exportedAt, digest, failed: false }
}

async function runBackup(force) {
  const config = readConfig()
  if (!config || retryTimer !== null) return
  const isToday = config.savedAt && new Date(config.savedAt).toDateString() === new Date().toDateString()
  if (isToday && !force && !config.failed && !config.pending) return
  let result
  let rateLimited = false
  try {
    const snapshot = await readSnapshot()
    if (readConfig()?.key !== config.key) return
    if (snapshot.digest === config.digest) {
      if (!config.pending && !config.failed) return
      result = { key: config.key, savedAt: config.savedAt, digest: config.digest, failed: false }
    } else {
      result = await upload(config.key, snapshot)
    }
  } catch (error) {
    rateLimited = error instanceof VaultError && error.status === 429
    result = rateLimited ? { ...config, pending: true, failed: false } : { ...config, failed: true }
  }
  if (readConfig()?.key !== config.key) return
  writeConfig(result)
  if (rateLimited) {
    retryTimer = setTimeout(() => {
      retryTimer = null
      backupIfNeeded()
    }, retryDelay)
  }
}

/**
 * 자동 백업이 켜져 있고 바뀐 것이 있으면 백업합니다.
 * @param {boolean} [force] 오늘 이미 백업했어도 다시 올릴지 여부
 * @returns {Promise<void>}
 */
export function backupIfNeeded(force = false) {
  running = running.then(() => runBackup(force)).catch(() => {})
  return running
}

async function withButton(button, action) {
  if (button.hasAttribute('aria-disabled')) return
  button.setAttribute('aria-disabled', 'true')
  status.textContent = '서버에 연결하고 있어요.'
  try {
    await running
    await action()
  } catch (error) {
    status.textContent = describeError(error)
  } finally {
    button.removeAttribute('aria-disabled')
  }
}

async function openSettings() {
  status.textContent = ''
  if (!globalThis.crypto?.subtle || !globalThis.CompressionStream) {
    status.textContent = '이 브라우저나 주소에서는 자동 백업을 쓸 수 없어요.'
    return
  }
  try {
    localStorage.getItem(storageKey)
  } catch {
    status.textContent = storageUnavailable
    return
  }
  const config = readConfig()
  if (!config) newKey = await createRecoveryKey()
  keyText.textContent = config?.key ?? newKey
  keptInput.checked = false
  for (const element of [keptLabel, enableButton]) element.hidden = Boolean(config)
  for (const element of [saveNowButton, disableButton]) element.hidden = !config
  shareButton.hidden = !navigator.share
  showBackupView('auto-view')
  document.querySelector('#auto-title').focus()
}

async function copyKey() {
  try {
    await navigator.clipboard.writeText(keyText.textContent)
    status.textContent = ''
    showToast('복구 키를 복사했어요. 다른 곳에 붙여 넣어 보관해 주세요.')
  } catch {
    status.textContent = '복사하지 못했어요. 키를 길게 눌러 직접 복사해 주세요.'
  }
}

async function shareKey() {
  try {
    await navigator.share({ title: '운동 앱 복구 키', text: `운동 앱 복구 키: ${keyText.textContent}` })
  } catch (error) {
    if (error.name !== 'AbortError') status.textContent = '공유하지 못했어요. 복사해서 보관해 주세요.'
  }
}

async function enable() {
  if (!keptInput.checked) {
    status.textContent = '먼저 복구 키를 보관하고 체크해 주세요.'
    keptInput.focus()
    return
  }
  await withButton(enableButton, async () => {
    writeConfig(await upload(newKey, await readSnapshot()))
    showBackupView('backup-menu')
    showToast('자동 백업을 켰어요. 첫 백업도 올렸어요.')
    settingsButton.focus()
  })
}

function removeConfig() {
  localStorage.removeItem(storageKey)
  cancelRetry()
  showSummary()
}

function turnOff(message) {
  removeConfig()
  showBackupView('backup-menu')
  showToast(message)
  settingsButton.focus()
}

async function restoreVersion(key, savedAt, replace) {
  const config = readConfig()
  if (config && config.key !== key) {
    // 교체 중 재시도나 다른 탭이 새 데이터를 기존 키로 올리지 않도록 먼저 끕니다.
    removeConfig()
    try {
      await replace()
    } catch (error) {
      writeConfig(config)
      if (config.pending) backupIfNeeded()
      throw error
    }
    return { message: '다른 복구 키로 가져와 자동 백업을 껐어요. 기존 서버 백업은 그대로예요.' }
  }
  await replace()
  if (config) return {}
  try {
    const { digest } = await readSnapshot()
    writeConfig({ key, savedAt: savedAt.toISOString(), digest, failed: false })
  } catch {
    return { error: storageUnavailable }
  }
  return { message: '이 휴대폰에서도 자동 백업을 이어서 켰어요.' }
}

function showVersions(key, versions) {
  versionList.replaceChildren()
  for (const { savedAt, backup } of versions) {
    const item = document.createElement('li')
    const button = document.createElement('button')
    button.type = 'button'
    const date = document.createElement('strong')
    date.textContent = formatDate(savedAt)
    const detail = document.createElement('span')
    detail.textContent = describeBackup(backup)
    button.append(date, detail)
    button.addEventListener('click', () => {
      const config = readConfig()
      const notice =
        config && config.key !== key ? '다른 복구 키로 교체하면 자동 백업이 꺼져요. 기존 서버 백업은 그대로예요.' : ''
      return offerBackup(backup, '서버 백업', (replace) => restoreVersion(key, savedAt, replace), notice)
    })
    item.append(button)
    versionList.append(item)
  }
}

async function findVersions() {
  versionList.replaceChildren()
  if (!globalThis.crypto?.subtle || !globalThis.DecompressionStream) {
    status.textContent = '이 브라우저나 주소에서는 서버 백업을 열 수 없어요.'
    return
  }
  const key = await normalizeRecoveryKey(restoreKey.value)
  if (!key) {
    status.textContent = '복구 키가 올바르지 않아요. 빠진 글자가 없는지 확인해 주세요.'
    restoreKey.focus()
    return
  }
  await withButton(restoreForm.querySelector('[type="submit"]'), async () => {
    const versions = []
    for (const { savedAt, text } of await loadVault(key)) {
      try {
        versions.push({ savedAt, backup: readBackup(text) })
      } catch {
        continue
      }
    }
    showVersions(key, versions)
    status.textContent = versions.length
      ? '되살릴 날짜를 골라 주세요. 고른 뒤에 한 번 더 확인해요.'
      : '이 복구 키로 찾은 백업이 없어요.'
  })
}

/**
 * 백업 창의 자동 백업과 복원을 연결하고, 앱을 열 때 하루 한 번 백업합니다.
 * @returns {void}
 */
export function setupAutoBackup() {
  showSummary()
  settingsButton.addEventListener('click', openSettings)
  restoreButton.addEventListener('click', () => {
    restoreForm.reset()
    versionList.replaceChildren()
    showBackupView('restore-view')
    restoreKey.focus()
  })
  copyButton.addEventListener('click', copyKey)
  shareButton.addEventListener('click', shareKey)
  enableButton.addEventListener('click', enable)
  saveNowButton.addEventListener('click', () =>
    withButton(saveNowButton, async () => {
      const { key } = readConfig()
      const snapshot = await readSnapshot()
      if (readConfig()?.key !== key) return
      const result = await upload(key, snapshot)
      if (readConfig()?.key !== key) return
      writeConfig(result)
      status.textContent = ''
      showToast('서버에 백업했어요.')
    })
  )
  disableButton.addEventListener('click', () => {
    showBackupView('auto-off-view')
    document.querySelector('#auto-off-title').focus()
  })
  keepButton.addEventListener('click', () => turnOff('자동 백업을 껐어요. 서버의 백업은 복구 키로 되살릴 수 있어요.'))
  clearButton.addEventListener('click', () =>
    withButton(clearButton, async () => {
      await clearVault(readConfig().key)
      turnOff('자동 백업을 끄고 서버의 백업을 모두 지웠어요.')
    })
  )
  for (const button of document.querySelectorAll('[data-backup-back]')) {
    button.addEventListener('click', () => {
      showBackupView('backup-menu')
      settingsButton.focus()
    })
  }
  restoreForm.addEventListener('submit', (event) => {
    event.preventDefault()
    findVersions()
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') backupIfNeeded()
  })
  window.addEventListener('online', () => backupIfNeeded())
  backupIfNeeded()
}
