import { readAll, replaceAll } from './workout-store.js'

const dialog = document.querySelector('#backup-dialog')
const menu = document.querySelector('#backup-menu')
const confirmation = document.querySelector('#import-confirm')
const summary = document.querySelector('#import-summary')
const lastBackup = document.querySelector('#last-backup')
const status = document.querySelector('#backup-status')
const exportButton = document.querySelector('#export-data')
const importButton = document.querySelector('#import-data')
const fileInput = document.querySelector('#import-file')
const cancelImport = document.querySelector('#cancel-import')
const confirmImport = document.querySelector('#confirm-import')

let pendingBackup = null

function requireValid(condition) {
  if (!condition) throw new Error('Invalid backup')
}

function isWithin(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max
}

function parseRow(row, exerciseIds, timedExerciseIds) {
  requireValid(exerciseIds.includes(row?.exercise))
  requireValid(isWithin(row.sets, 1, 20) && isWithin(row.target, 1, 600) && isWithin(row.rest, 0, 600))
  const parsed = { exercise: row.exercise, sets: row.sets, target: row.target, rest: row.rest }
  for (const [field, max] of [
    ['transitionRest', 600],
    ['repSeconds', 60],
  ]) {
    if (row[field] == null || (field === 'repSeconds' && timedExerciseIds.includes(row.exercise))) continue
    requireValid(isWithin(row[field], 0, max))
    parsed[field] = row[field]
  }
  return parsed
}

function parseEntry(entry) {
  requireValid(isWithin(entry?.id, 1, Number.MAX_SAFE_INTEGER))
  requireValid(typeof entry.name === 'string' && entry.name.trim())
  return { id: entry.id, name: entry.name }
}

function parseBackup(text, exerciseIds, timedExerciseIds) {
  const data = JSON.parse(text)
  requireValid(data?.app === 'workout' && data.version === 1)
  requireValid(Array.isArray(data.routines) && Array.isArray(data.records))
  const routines = data.routines.map((routine) => {
    const parsed = parseEntry(routine)
    requireValid(Array.isArray(routine.rows) && (routine.rows.length || routine.checkOnly === true))
    parsed.checkOnly = routine.checkOnly === true
    parsed.rows = routine.rows.map((row) => parseRow(row, exerciseIds, timedExerciseIds))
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
      parsed.rows = record.rows.map((row) => parseRow(row, exerciseIds, timedExerciseIds))
    }
    return parsed
  })
  for (const entries of [routines, records]) {
    requireValid(new Set(entries.map((entry) => entry.id)).size === entries.length)
  }
  return { routines, records }
}

function showLastBackup() {
  const saved = localStorage.getItem('workout-last-backup')
  if (!saved) {
    lastBackup.textContent = '아직 백업한 적이 없어요.'
    return
  }
  const date = new Date(saved)
  const now = new Date()
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(date).setHours(0, 0, 0, 0)) / 86400000)
  const options = { month: 'long', day: 'numeric' }
  if (date.getFullYear() !== now.getFullYear()) options.year = 'numeric'
  lastBackup.textContent = `마지막 백업: ${date.toLocaleDateString('ko-KR', options)} (${days > 0 ? `${days}일 전` : '오늘'})`
}

function rememberBackup() {
  localStorage.setItem('workout-last-backup', new Date().toISOString())
  showLastBackup()
}

function showMenu(message = '') {
  showLastBackup()
  pendingBackup = null
  confirmation.hidden = true
  menu.hidden = false
  status.textContent = message
}

function describe({ routines, records }) {
  return `루틴 ${routines.length}개·기록 ${records.length}개`
}

function download(text, name) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  link.download = `${name}.json`
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 60000)
  rememberBackup()
  status.textContent = '백업 파일을 내려받아요. 휴대폰 밖에도 보관해 주세요.'
}

async function exportData() {
  let text
  const now = new Date()
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, '0'))
  const name = `workout-${day.join('-')}`
  try {
    text = JSON.stringify({ app: 'workout', version: 1, exportedAt: now.toISOString(), ...(await readAll()) }, null, 2)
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
    status.textContent = '백업 파일을 공유했어요.'
  } catch (error) {
    if (error.name === 'AbortError') status.textContent = '내보내기를 취소했어요.'
    else download(text, name)
  }
}

async function readFile(exerciseIds, timedExerciseIds) {
  const [file] = fileInput.files
  if (!file) return
  status.textContent = ''
  let backup
  try {
    backup = parseBackup(await file.text(), exerciseIds, timedExerciseIds)
  } catch {
    showMenu('운동 앱의 백업 파일이 아니거나 내용이 잘못됐어요. 바뀐 데이터는 없어요.')
    return
  } finally {
    fileInput.value = ''
  }
  try {
    summary.textContent = `현재 ${describe(await readAll())} → 파일 ${describe(backup)}`
  } catch {
    showMenu('현재 데이터를 읽지 못했어요.')
    return
  }
  if (!dialog.open) return
  pendingBackup = backup
  menu.hidden = true
  confirmation.hidden = false
  cancelImport.focus()
}

async function applyImport(onImported) {
  if (!pendingBackup) return
  const backup = pendingBackup
  pendingBackup = null
  try {
    await replaceAll(backup)
  } catch {
    showMenu('가져오지 못했어요. 기존 데이터는 그대로예요.')
    importButton.focus()
    return
  }
  await onImported()
  showMenu(`${describe(backup)}를 가져왔어요.`)
  importButton.focus()
}

/**
 * 백업 창의 내보내기와 가져오기를 연결합니다.
 * @param {string[]} exerciseIds 가져올 수 있는 운동 id
 * @param {string[]} timedExerciseIds 유지 시간으로 하는 운동 id
 * @param {() => Promise<void>} onImported 데이터를 교체한 뒤 실행할 함수
 * @returns {void}
 */
export function setupBackup(exerciseIds, timedExerciseIds, onImported) {
  document.querySelector('#open-backup').addEventListener('click', () => {
    showMenu()
    dialog.showModal()
  })
  dialog.addEventListener('close', () => showMenu())
  exportButton.addEventListener('click', exportData)
  importButton.addEventListener('click', () => fileInput.click())
  fileInput.addEventListener('change', () => readFile(exerciseIds, timedExerciseIds))
  cancelImport.addEventListener('click', () => {
    showMenu('가져오기를 취소했어요.')
    importButton.focus()
  })
  confirmImport.addEventListener('click', () => applyImport(onImported))
}
