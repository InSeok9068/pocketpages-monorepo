import { exercises, targetMax } from './workout-exercises.js'
import { readAll, replaceAll } from './workout-store.js'
import { showToast } from './workout-toast.js'

/** 백업 형식 버전 */
export const backupVersion = 1

const dialog = document.querySelector('#backup-dialog')
const views = document.querySelectorAll('[data-backup-view]')
const summary = document.querySelector('#import-summary')
const lastBackup = document.querySelector('#last-backup')
const status = document.querySelector('#backup-status')
const exportButton = document.querySelector('#export-data')
const importButton = document.querySelector('#import-data')
const fileInput = document.querySelector('#import-file')
const cancelImport = document.querySelector('#cancel-import')
const confirmImport = document.querySelector('#confirm-import')

let pendingBackup = null
let applyBackup = null

function requireValid(condition) {
  if (!condition) throw new Error('Invalid backup')
}

function isWithin(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max
}

function isRest(value) {
  return isWithin(value, 0, 600)
}

/**
 * 저장된 운동 설정을 검증합니다.
 * @param {object} row 운동 설정
 * @returns {object} 검증한 설정
 */
export function parseRow(row) {
  requireValid(typeof row?.exercise === 'string' && Object.hasOwn(exercises, row.exercise))
  const exercise = exercises[row.exercise]
  requireValid(isWithin(row.sets, 1, 20) && isWithin(row.target, 1, targetMax(exercise)) && isRest(row.rest))
  const parsed = { exercise: row.exercise, sets: row.sets, target: row.target, rest: row.rest }
  if (row.transitionRest != null) {
    requireValid(isRest(row.transitionRest))
    parsed.transitionRest = row.transitionRest
  }
  if (row.repSeconds != null && exercise.unit !== '초') {
    requireValid(isWithin(row.repSeconds, 0, 60))
    parsed.repSeconds = row.repSeconds
  }
  return parsed
}

function parseEntry(entry) {
  requireValid(isWithin(entry?.id, 1, Number.MAX_SAFE_INTEGER))
  requireValid(typeof entry.name === 'string' && entry.name.trim())
  return { id: entry.id, name: entry.name }
}

/**
 * 백업 내용을 검사해 루틴과 기록을 꺼냅니다. 잘못된 내용이면 오류를 냅니다.
 * @param {string} text 백업 내용
 * @returns {{ routines: object[], records: object[] }}
 */
export function readBackup(text) {
  const data = JSON.parse(text)
  requireValid(data?.app === 'workout' && data.version === backupVersion)
  requireValid(Array.isArray(data.routines) && Array.isArray(data.records))
  const routines = data.routines.map((routine) => {
    const parsed = parseEntry(routine)
    requireValid(Array.isArray(routine.rows) && (routine.rows.length || routine.checkOnly === true))
    parsed.checkOnly = routine.checkOnly === true
    parsed.rows = routine.rows.map((row) => parseRow(row))
    if (routine.order != null) {
      requireValid(Number.isSafeInteger(routine.order))
      parsed.order = routine.order
    }
    return parsed
  })
  const records = data.records.map((record) => {
    const parsed = parseEntry(record)
    requireValid(typeof record.date === 'string' && !Number.isNaN(Date.parse(record.date)))
    parsed.date = record.date
    if (record.routineId != null) {
      requireValid(Number.isSafeInteger(record.routineId))
      parsed.routineId = record.routineId
    }
    if (record.rows != null) {
      requireValid(Array.isArray(record.rows))
      parsed.rows = record.rows.map((row) => parseRow(row))
    }
    requireValid(
      record.elapsedSeconds === null
        || (parsed.rows?.length && isWithin(record.elapsedSeconds, 0, Number.MAX_SAFE_INTEGER))
    )
    parsed.elapsedSeconds = record.elapsedSeconds
    return parsed
  })
  for (const entries of [routines, records]) {
    requireValid(new Set(entries.map((entry) => entry.id)).size === entries.length)
  }
  return { routines, records }
}

function showLastBackup() {
  let saved
  try {
    saved = localStorage.getItem('workout-last-backup')
  } catch {
    lastBackup.textContent = '마지막 내보내기 시각을 확인할 수 없어요.'
    return
  }
  if (!saved) {
    lastBackup.textContent = '아직 내보낸 적이 없어요.'
    return
  }
  const date = new Date(saved)
  const now = new Date()
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(date).setHours(0, 0, 0, 0)) / 86400000)
  const options = { month: 'long', day: 'numeric' }
  if (date.getFullYear() !== now.getFullYear()) options.year = 'numeric'
  lastBackup.textContent = `마지막 내보내기: ${date.toLocaleDateString('ko-KR', options)} (${days > 0 ? `${days}일 전` : '오늘'})`
}

function rememberBackup() {
  try {
    localStorage.setItem('workout-last-backup', new Date().toISOString())
    showLastBackup()
  } catch {
    lastBackup.textContent = '내보내기 시각을 이 브라우저에 기억할 수 없어요.'
  }
}

/**
 * 백업 창에서 한 화면만 보여 줍니다.
 * @param {string} id 보여 줄 화면 id
 * @param {string} [message] 함께 보여 줄 안내
 * @returns {void}
 */
export function showBackupView(id, message = '') {
  pendingBackup = null
  applyBackup = null
  for (const view of views) view.hidden = view.id !== id
  status.textContent = message
  dialog.scrollTop = 0
}

function showMenu(message) {
  showLastBackup()
  showBackupView('backup-menu', message)
}

/**
 * 백업에 든 루틴과 기록 수를 글로 만듭니다.
 * @param {{ routines: object[], records: object[] }} backup 백업
 * @returns {string}
 */
export function describeBackup({ routines, records }) {
  return `루틴 ${routines.length}개·기록 ${records.length}개`
}

function download(text, name) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  link.download = `${name}.json`
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 60000)
  rememberBackup()
  showToast('백업 파일을 내려받아요. 휴대폰 밖에도 보관해 주세요.')
}

async function exportData() {
  status.textContent = ''
  let text
  const now = new Date()
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, '0'))
  const name = `workout-${day.join('-')}`
  try {
    text = JSON.stringify(
      { app: 'workout', version: backupVersion, exportedAt: now.toISOString(), ...(await readAll()) },
      null,
      2
    )
  } catch {
    status.textContent = '데이터를 읽지 못해 내보내지 못했어요.'
    return
  }
  // Chrome은 .json 파일 공유를 막으므로 공유할 때만 .txt로 보낸다.
  const files = [new File([text], `${name}.txt`, { type: 'text/plain' })]
  if (!matchMedia('(pointer: coarse)').matches || !navigator.canShare?.({ files })) {
    download(text, name)
    return
  }
  try {
    await navigator.share({ files })
    rememberBackup()
    showToast('백업 파일을 공유했어요.')
  } catch (error) {
    if (error.name === 'AbortError') showToast('내보내기를 취소했어요.')
    else download(text, name)
  }
}

async function readFile() {
  const [file] = fileInput.files
  if (!file) return
  status.textContent = ''
  let backup
  try {
    backup = readBackup(await file.text())
  } catch {
    showMenu('운동 앱의 백업 파일이 아니거나 내용이 잘못됐어요. 바뀐 데이터는 없어요.')
    return
  } finally {
    fileInput.value = ''
  }
  await offerBackup(backup, '파일')
}

/**
 * 현재 데이터와 비교해 보여 주고 교체할지 묻습니다.
 * @param {{ routines: object[], records: object[] }} backup 검사한 백업
 * @param {string} source 백업의 출처
 * @param {(replace: () => Promise<void>) => Promise<{ message?: string, error?: string }>} [apply] 데이터와 자동 백업 설정을 함께 교체하는 함수
 * @param {string} [notice] 교체 전 안내
 * @returns {Promise<void>}
 */
export async function offerBackup(backup, source, apply, notice = '') {
  try {
    summary.textContent = `현재 ${describeBackup(await readAll())} → ${source} ${describeBackup(backup)}`
  } catch {
    showMenu('현재 데이터를 읽지 못했어요.')
    return
  }
  if (!dialog.open) return
  showBackupView('import-confirm', notice)
  pendingBackup = backup
  applyBackup = apply
  cancelImport.focus()
}

async function applyImport(onImported) {
  if (!pendingBackup) return
  const backup = pendingBackup
  const replace = () => replaceAll(backup)
  pendingBackup = null
  let result
  try {
    result = applyBackup ? await applyBackup(replace) : await replace()
  } catch {
    showMenu('가져오지 못했어요. 기존 데이터는 그대로예요.')
    importButton.focus()
    return
  }
  await onImported()

  const message = `${describeBackup(backup)}를 가져왔어요.`
  if (result?.error) showMenu(`${message} ${result.error}`)
  else {
    showMenu()
    showToast(result?.message ? `${message} ${result.message}` : message)
  }
  importButton.focus()
}

/**
 * 백업 창의 내보내기와 가져오기를 연결합니다.

 * @param {() => Promise<void>} onImported 데이터를 교체한 뒤 실행할 함수
 * @returns {void}
 */
export function setupBackup(onImported) {
  document.querySelector('#open-backup').addEventListener('click', () => {
    showMenu()
    dialog.showModal()
  })
  dialog.addEventListener('close', () => showMenu())
  exportButton.addEventListener('click', exportData)
  importButton.addEventListener('click', () => fileInput.click())
  fileInput.addEventListener('change', () => readFile())
  cancelImport.addEventListener('click', () => {
    showMenu()
    showToast('가져오기를 취소했어요.')
    importButton.focus()
  })
  confirmImport.addEventListener('click', () => applyImport(onImported))
}
