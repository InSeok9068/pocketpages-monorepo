import { describeTarget, exercises, formatElapsedDuration } from './workout-exercises.js'
import { deleteRecord, listRecords } from './workout-store.js'
import { showToast } from './workout-toast.js'

const training = document.querySelector('#training')
const weekSummary = document.querySelector('#week-summary')
const weekCount = document.querySelector('#week-count')
const weekStreak = document.querySelector('#week-streak')
const weekDays = document.querySelector('#week-days')

const records = document.querySelector('#records')
const calendar = document.querySelector('#calendar')
const calendarTitle = document.querySelector('#calendar-title')
const calendarCount = document.querySelector('#calendar-count')
const calendarElapsed = document.querySelector('#calendar-elapsed')
const calendarDays = document.querySelector('#calendar-days')
const previousMonthButton = document.querySelector('#previous-month')
const nextMonthButton = document.querySelector('#next-month')
const recordList = document.querySelector('#record-list')
const recordsStatus = document.querySelector('#records-status')
const deleteRecordDialog = document.querySelector('#delete-record-dialog')
const deleteRecordName = document.querySelector('#delete-record-name')

const trainingLoadError = createLoadError()
const recordsLoadError = createLoadError()
training.querySelector('.training-message').after(trainingLoadError)
recordsStatus.before(recordsLoadError)
const deleteError = '기록을 삭제하지 못했어요.'

let pendingDeleteRecordId
let completedToday = new Set()
let recordEntries = []
let monthEntries = []
let monthOffset = 0
let selectedDay = null

let loaded = false
let emptyMessage = ''

function createLoadError() {
  const status = document.createElement('p')
  status.className = 'muted'
  status.setAttribute('role', 'status')
  return status
}

function describeDay(date) {
  const now = new Date()
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  const options = { month: 'long', day: 'numeric', weekday: 'long' }
  if (date.getFullYear() !== now.getFullYear()) options.year = 'numeric'
  const text = date.toLocaleDateString('ko-KR', options)
  if (date.toDateString() === now.toDateString()) return `오늘 · ${text}`
  if (date.toDateString() === yesterday.toDateString()) return `어제 · ${text}`
  return text
}

function createRecordItem(entry) {
  const date = new Date(entry.date)
  const item = document.createElement('li')
  const name = document.createElement('strong')
  name.textContent = entry.name
  const meta = document.createElement('div')
  meta.className = 'record-meta'
  const dateOnly =
    entry.elapsedSeconds === null && entry.rows?.length && date.toDateString() !== new Date().toDateString()
  if (dateOnly) {
    meta.textContent = '직접 기록'
  } else {
    const time = document.createElement('time')
    time.dateTime = entry.date
    time.textContent = date.toLocaleTimeString('ko-KR', { timeStyle: 'short' })
    meta.append(time)
    if (entry.elapsedSeconds !== null) meta.append(` · 실제 소요 시간 ${formatElapsedDuration(entry.elapsedSeconds)}`)
  }
  const fullTime = dateOnly
    ? date.toLocaleDateString('ko-KR', { dateStyle: 'medium' })
    : date.toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' })
  const remove = document.createElement('button')
  remove.type = 'button'
  remove.className = 'remove quiet'
  remove.textContent = '삭제'
  remove.setAttribute('aria-label', `${entry.name} ${fullTime} 기록 삭제`)
  remove.addEventListener('click', () => {
    pendingDeleteRecordId = entry.id
    deleteRecordName.textContent = `${entry.name} (${fullTime})`
    deleteRecordDialog.showModal()
  })
  item.append(name, meta, remove)
  if (selectedDay && entry.rows?.length) {
    const details = document.createElement('dl')
    for (const row of entry.rows) {
      const exercise = document.createElement('dt')
      exercise.textContent = exercises[row.exercise].name
      const goal = document.createElement('dd')
      goal.textContent = `${row.sets}세트 × ${describeTarget(row)}`
      details.append(exercise, goal)
    }
    item.append(details)
  }
  return item
}

function createCalendarCell(date, completed) {
  const cell = document.createElement('td')
  const mark = document.createElement('span')
  mark.className = 'day-mark'
  mark.textContent = date.getDate()
  if (date.toDateString() === new Date().toDateString()) cell.setAttribute('aria-current', 'date')
  if (!completed) {
    cell.append(mark)
    return cell
  }
  const day = date.getDate()
  mark.setAttribute('aria-hidden', 'true')
  mark.dataset.done = ''
  const button = document.createElement('button')
  button.type = 'button'
  button.dataset.day = day
  button.setAttribute('aria-label', `${day}일 운동 완료`)
  button.addEventListener('click', () => selectDay(selectedDay === day ? null : day))
  button.append(mark)
  cell.append(button)
  return cell
}

function renderMonth() {
  const now = new Date()
  const first = new Date(now.getFullYear(), now.getMonth() + monthOffset, 1)
  const next = new Date(first.getFullYear(), first.getMonth() + 1, 1)
  monthEntries = recordEntries.filter(({ date }) => new Date(date) >= first && new Date(date) < next)
  const completedDays = new Set(monthEntries.map(({ date }) => new Date(date).getDate()))
  calendarTitle.textContent = first.toLocaleDateString('ko-KR', { year: 'numeric', month: 'long' })
  calendarCount.textContent = `${completedDays.size}일 · ${monthEntries.length}회 완료`
  const measured = monthEntries.filter((entry) => entry.elapsedSeconds !== null)
  const total = measured.reduce((sum, entry) => sum + entry.elapsedSeconds, 0)
  calendarElapsed.textContent = measured.length ? `측정 시간 합계 ${formatElapsedDuration(total)}` : ''
  previousMonthButton.setAttribute('aria-disabled', !recordEntries.some(({ date }) => new Date(date) < first))
  nextMonthButton.setAttribute('aria-disabled', monthOffset === 0)
  calendarDays.replaceChildren()
  const cells = Array.from({ length: (first.getDay() + 6) % 7 }, () => document.createElement('td'))
  for (const date = new Date(first); date < next; date.setDate(date.getDate() + 1)) {
    cells.push(createCalendarCell(date, completedDays.has(date.getDate())))
  }
  while (cells.length) calendarDays.insertRow().append(...cells.splice(0, 7))
  calendar.hidden = false
  selectDay(completedDays.has(selectedDay) ? selectedDay : null)
}

function selectDay(day) {
  selectedDay = day
  for (const button of calendarDays.querySelectorAll('button')) {
    button.setAttribute('aria-pressed', Number(button.dataset.day) === day)
  }
  renderRecords(day ? monthEntries.filter(({ date }) => new Date(date).getDate() === day) : monthEntries)
}

function moveMonth(button, offset) {
  if (button.getAttribute('aria-disabled') === 'true') return
  monthOffset += offset
  selectedDay = null
  renderMonth()
}

function renderRecords(entries) {
  if (!recordsStatus.textContent || recordsStatus.textContent === emptyMessage) {
    emptyMessage = entries.length
      ? ''
      : recordEntries.length
        ? '이 달에는 완료한 운동이 없어요.'
        : '아직 완료한 운동이 없어요.'
    recordsStatus.textContent = emptyMessage
  }
  recordList.replaceChildren()
  const days = new Map()
  for (const entry of entries.toReversed()) {
    const date = new Date(entry.date)
    const key = date.toDateString()
    if (!days.has(key)) {
      const heading = document.createElement('h2')
      heading.textContent = describeDay(date)
      const header = document.createElement('div')
      header.className = 'record-heading'
      header.append(heading)
      if (selectedDay) {
        const clearSelection = document.createElement('button')
        clearSelection.type = 'button'
        clearSelection.className = 'quiet'
        clearSelection.textContent = '선택 해제'
        clearSelection.addEventListener('click', () => {
          calendarDays.querySelector('[aria-pressed="true"]').focus()
          selectDay(null)
        })
        header.append(clearSelection)
      }
      const items = document.createElement('ol')
      items.setAttribute('role', 'list')
      recordList.append(header, items)
      days.set(key, items)
    }
    days.get(key).append(createRecordItem(entry))
  }
}

function localMonday(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - ((date.getDay() + 6) % 7))
}

/**
 * 방금 저장한 운동을 포함한 이번 주 운동 일수를 계산합니다.
 * @param {number} completedAt 완료 시각(ms)
 * @returns {number} 운동 일수
 */
export function activeDaysAtCompletion(completedAt) {
  const today = new Date(completedAt)
  const monday = localMonday(today)
  const days = new Set([today.toDateString()])
  for (const entry of recordEntries) {
    const date = new Date(entry.date)
    if (date >= monday && date <= today) days.add(date.toDateString())
  }
  return days.size
}

function renderWeek(entries) {
  const now = new Date()
  const monday = localMonday(now)
  const recordDays = new Map()
  const activeWeeks = new Set()
  for (const entry of entries) {
    const date = new Date(entry.date)
    const day = date.toDateString()
    recordDays.set(day, (recordDays.get(day) ?? 0) + 1)
    if (date <= now) activeWeeks.add(localMonday(date).toDateString())
  }
  let activeDays = 0
  let completions = 0
  weekDays.replaceChildren(
    ...['월', '화', '수', '목', '금', '토', '일'].map((label, index) => {
      const day = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + index).toDateString()
      const count = recordDays.get(day) ?? 0
      const item = document.createElement('li')
      item.textContent = label
      if (day === now.toDateString()) item.setAttribute('aria-current', 'date')
      const mark = document.createElement('span')
      mark.className = 'week-mark'
      mark.setAttribute('aria-hidden', 'true')
      item.append(mark)
      if (count) {
        activeDays += 1
        completions += count
        mark.textContent = '✓'
        const done = document.createElement('span')
        done.className = 'visually-hidden'
        done.textContent = '운동 완료'
        item.append(done)
      }
      return item
    })
  )
  weekCount.textContent = `${activeDays}일 · ${completions}회 완료`

  const streakWeek = new Date(monday)
  if (!activeWeeks.has(streakWeek.toDateString())) streakWeek.setDate(streakWeek.getDate() - 7)
  let streak = 0
  while (activeWeeks.has(streakWeek.toDateString())) {
    streak += 1
    streakWeek.setDate(streakWeek.getDate() - 7)
  }
  weekStreak.hidden = streak < 2
  weekStreak.textContent = streak >= 2 ? `${streak}주 연속 운동 중` : ''
  weekSummary.hidden = false
}

/** 오늘 완료한 루틴을 표시합니다. */
export function updateTodayMarks() {
  for (const mark of document.querySelectorAll('.today-mark')) {
    mark.hidden = !completedToday.has(Number(mark.dataset.routineId))
  }
}

/** 기록 화면에 다시 진입하면 이번 달부터 표시합니다. */
export function openRecords() {
  monthOffset = 0
  selectedDay = null
  return refreshRecords(false)
}

/**
 * 보이는 화면에 필요한 기록만 표시합니다.
 * @param {boolean} [reload] 저장소에서 다시 읽을지 여부
 * @returns {Promise<void>}
 */
export async function refreshRecords(reload = true) {
  if (reload) loaded = false
  if (training.hidden && records.hidden) return
  try {
    if (!loaded) {
      recordEntries = await listRecords()
      recordEntries.sort((a, b) => Date.parse(a.date) - Date.parse(b.date))
      loaded = true
    }
    if (!records.hidden) renderMonth()
    if (!training.hidden) {
      const today = new Date().toDateString()
      completedToday = new Set(
        recordEntries.filter((entry) => new Date(entry.date).toDateString() === today).map((entry) => entry.routineId)
      )
      renderWeek(recordEntries)
      updateTodayMarks()
    }
    trainingLoadError.textContent = ''
    recordsLoadError.textContent = ''
  } catch {
    const message = '운동 기록을 불러오지 못했어요.'
    trainingLoadError.textContent = training.hidden ? '' : message
    recordsLoadError.textContent = records.hidden ? '' : message
  }
}

deleteRecordDialog.addEventListener('close', async () => {
  const id = pendingDeleteRecordId
  const confirmed = deleteRecordDialog.returnValue === 'delete'
  pendingDeleteRecordId = undefined
  deleteRecordDialog.returnValue = ''
  if (!confirmed || id === undefined) return

  try {
    await deleteRecord(id)
    if (recordsStatus.textContent === deleteError) recordsStatus.textContent = ''
    await refreshRecords()
    if (!records.hidden) document.querySelector('#records-title').focus()
    showToast('기록을 삭제했어요.')
  } catch {
    recordsStatus.textContent = deleteError
  }
})

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') refreshRecords()
})
previousMonthButton.addEventListener('click', () => moveMonth(previousMonthButton, -1))
nextMonthButton.addEventListener('click', () => moveMonth(nextMonthButton, 1))
