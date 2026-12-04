import { backupIfNeeded, setupAutoBackup } from './workout-auto-backup.js'
import { setupBackup } from './workout-backup.js'
import {
  defaultRepSeconds,
  describeRoutineDuration,
  describeTarget,
  exercises,
  formatElapsedDuration,
} from './workout-exercises.js'
import { setupPresets } from './workout-presets.js'
import { requestSessionClose, setupSession, startSession, stopSession } from './workout-session.js'
import {
  addRecord,
  deleteRecord,
  deleteRoutine,
  listRecords,
  listRoutines,
  protectStorage,
  saveRoutine,
  saveRoutineOrder,
} from './workout-store.js'

const training = document.querySelector('#training')
const weekSummary = document.querySelector('#week-summary')
const weekCount = document.querySelector('#week-count')
const weekStreak = document.querySelector('#week-streak')
const weekDays = document.querySelector('#week-days')
const trainingList = document.querySelector('#training-list')
const trainingStatus = document.querySelector('#training-status')
const trainingEmptyLink = document.querySelector('#training-empty-link')
const library = document.querySelector('#library')
const records = document.querySelector('#records')
const calendar = document.querySelector('#calendar')
const calendarTitle = document.querySelector('#calendar-title')
const calendarCount = document.querySelector('#calendar-count')
const calendarDays = document.querySelector('#calendar-days')
const previousMonthButton = document.querySelector('#previous-month')
const nextMonthButton = document.querySelector('#next-month')
const recordList = document.querySelector('#record-list')
const recordsStatus = document.querySelector('#records-status')
const navigation = document.querySelector('#bottom-nav')
const navLinks = [...navigation.querySelectorAll('a')]
const sections = [training, library, records]
const routineList = document.querySelector('#routine-list')
const libraryStatus = document.querySelector('#library-status')
const newButton = document.querySelector('#new-routine')
const presetButton = document.querySelector('#open-presets')
const reorderButton = document.querySelector('#reorder-routines')
const form = document.querySelector('#routine-form')
const editor = document.querySelector('#editor')
const editorTitle = document.querySelector('#editor-title')
const nameInput = document.querySelector('#routine-name')
const checkOnlyInput = document.querySelector('#check-only')
const exerciseSettings = document.querySelector('#routine-exercises')
const cancelButton = document.querySelector('#cancel-edit')
const list = document.querySelector('#exercise-list')
const template = document.querySelector('#exercise-template')
const addButton = document.querySelector('#add-exercise')
const reorderExercisesButton = document.querySelector('#reorder-exercises')
const saveButton = document.querySelector('#save-routine')
const saveStatus = document.querySelector('#save-status')
const leaveDialog = document.querySelector('#leave-editor-dialog')
const deleteDialog = document.querySelector('#delete-routine-dialog')
const deleteName = document.querySelector('#delete-routine-name')
const deleteRecordDialog = document.querySelector('#delete-record-dialog')
const deleteRecordName = document.querySelector('#delete-record-name')

let rowSequence = 0
let savedRoutines = []
let editingId
let openedForm = ''
let backWatcher = null
let viewUrl = ''
let closingView = false
let pendingDeleteId
let pendingDeleteRecordId
let completedToday = new Set()
let recordEntries = []
let monthEntries = []
let monthOffset = 0
let selectedDay = null

function refreshRows() {
  const rows = [...list.children]
  rows.forEach((row, index) => {
    row.querySelector('legend').textContent = `운동 ${index + 1}`
    const remove = row.querySelector('.remove')
    remove.disabled = rows.length === 1
    remove.setAttribute('aria-label', `운동 ${index + 1} 삭제`)
    const [up, down] = row.querySelectorAll('[data-move]')
    up.setAttribute('aria-label', `운동 ${index + 1} 위로 이동`)
    up.setAttribute('aria-disabled', index === 0)
    down.setAttribute('aria-label', `운동 ${index + 1} 아래로 이동`)
    down.setAttribute('aria-disabled', index === rows.length - 1)
  })
  reorderExercisesButton.hidden = rows.length < 2
  if (reorderExercisesButton.hidden) setExerciseReordering(false)
}

function closeRows() {
  for (const details of list.querySelectorAll('details')) details.open = false
}

function setExerciseReordering(active) {
  list.toggleAttribute('data-reordering', active)
  reorderExercisesButton.setAttribute('aria-pressed', active)
  if (active) closeRows()
}

function moveRow(row, button) {
  const neighbor = Number(button.dataset.move) < 0 ? row.previousElementSibling : row.nextElementSibling
  if (!neighbor) return
  if (neighbor === row.previousElementSibling) neighbor.before(row)
  else neighbor.after(row)
  refreshRows()
  row.scrollIntoView({ block: 'nearest' })
  button.focus({ preventScroll: true })
  saveStatus.textContent = `${row.querySelector('.exercise-name').textContent}: ${[...list.children].indexOf(row) + 1}번째`
}

function addRow(values, open) {
  const added = !values
  values ??= { exercise: '', sets: 1, target: exercises.squat.target, rest: 20 }
  const row = template.content.firstElementChild.cloneNode(true)
  const details = row.querySelector('details')
  const choice = row.querySelector('select')
  const target = row.elements.namedItem('target')
  const pace = row.elements.namedItem('repSeconds')
  const fields = { repSeconds: defaultRepSeconds, transitionRest: values.rest, ...values }
  let rowDefaults = added ? { sets: fields.sets, rest: fields.rest, transitionRest: fields.transitionRest } : null
  if (added) {
    const placeholder = new Option('운동을 선택하세요', '')
    placeholder.disabled = true
    placeholder.hidden = true
    choice.add(placeholder)
  }
  const groups = new Map()
  for (const [id, { name, group }] of Object.entries(exercises)) {
    if (!groups.has(group)) {
      const options = document.createElement('optgroup')
      options.label = group
      groups.set(group, options)
      choice.add(options)
    }
    groups.get(group).append(new Option(name, id))
  }
  for (const control of row.elements) {
    if (!control.name) continue
    control.id = `exercise-${rowSequence}-${control.name}`
    row.querySelector(`[data-label="${control.name}"]`).htmlFor = control.id
    control.value = fields[control.name]
  }
  rowSequence += 1

  function updateSummary() {
    const exercise = exercises[choice.value]
    row.querySelector('.exercise-name').textContent = exercise?.name ?? '새 운동'
    row.querySelector('.exercise-summary').textContent = exercise
      ? `${row.elements.namedItem('sets').value || 0}세트 × ${describeTarget({ exercise: choice.value, target: target.value || 0 })}`
      : ''
  }

  function updateTarget(reset) {
    for (const field of row.querySelectorAll('.field:not(.exercise-choice)')) field.hidden = !choice.value
    updateSummary()
    if (!choice.value) return
    const exercise = exercises[choice.value]
    const timed = exercise.unit === '초'
    row.querySelector('[data-label="target"]').textContent = timed
      ? exercise.sided
        ? '한쪽 유지(초)'
        : '유지 시간(초)'
      : exercise.sided
        ? '한쪽 횟수'
        : '횟수'
    target.max = timed ? 600 : 100
    pace.disabled = timed
    pace.closest('.field').hidden = timed
    if (reset) {
      target.value = exercise.target
      if (rowDefaults) {
        const { sets, rest, transitionRest } = exercise
        const defaults = { sets, rest, transitionRest }
        for (const [name, value] of Object.entries(defaults)) {
          const field = row.elements.namedItem(name)
          if (field.value === String(rowDefaults[name])) field.value = value
        }
        rowDefaults = defaults
      }
    }
    for (const button of row.querySelectorAll('[data-step]')) {
      const label = button.closest('.field').querySelector('label').textContent
      button.setAttribute('aria-label', `${label} ${Number(button.dataset.step) < 0 ? '줄이기' : '늘리기'}`)
    }
    updateSummary()
  }
  choice.addEventListener('change', () => updateTarget(true))
  updateTarget(false)
  row.addEventListener('input', updateSummary)
  row.querySelector('summary').addEventListener('click', (event) => {
    if (list.hasAttribute('data-reordering')) event.preventDefault()
  })
  for (const button of row.querySelectorAll('[data-move]')) button.addEventListener('click', () => moveRow(row, button))
  row.addEventListener('click', (event) => {
    const button = event.target.closest('[data-step]')
    if (!button) return
    const input = button.parentElement.querySelector('input')
    const amount = Number(button.dataset.step) * (input === target && exercises[choice.value].unit === '초' ? 5 : 1)
    input.stepUp(amount)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  row.addEventListener(
    'invalid',
    () => {
      setExerciseReordering(false)
      details.open = true
    },
    true
  )
  details.open = open

  row.querySelector('.remove').addEventListener('click', () => {
    const neighbor = row.nextElementSibling || row.previousElementSibling
    row.remove()
    refreshRows()
    saveStatus.textContent = ''
    neighbor?.querySelector('summary').focus()
  })
  list.append(row)
  refreshRows()
  return choice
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
  const time = document.createElement('time')
  time.dateTime = entry.date
  time.textContent = date.toLocaleTimeString('ko-KR', { timeStyle: 'short' })
  const meta = document.createElement('div')
  meta.className = 'record-meta'
  meta.append(time)
  if (entry.elapsedSeconds !== null) meta.append(` · 실제 소요 시간 ${formatElapsedDuration(entry.elapsedSeconds)}`)
  const fullTime = date.toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' })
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
  recordsStatus.textContent = entries.length
    ? ''
    : recordEntries.length
      ? '이 달에는 완료한 운동이 없어요.'
      : '아직 완료한 운동이 없어요.'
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

function updateTodayMarks() {
  for (const mark of trainingList.querySelectorAll('.today-mark')) {
    mark.hidden = !completedToday.has(Number(mark.dataset.routineId))
  }
}

async function refreshRecords() {
  try {
    const entries = await listRecords()
    const today = new Date().toDateString()
    completedToday = new Set(
      entries.filter((entry) => new Date(entry.date).toDateString() === today).map((entry) => entry.routineId)
    )
    recordEntries = entries
    renderMonth()
    renderWeek(entries)
    updateTodayMarks()
  } catch {
    recordsStatus.textContent = '운동 기록을 불러오지 못했어요.'
  }
}

function openSection(focus = true) {
  viewUrl = ''
  const section = sections.find((item) => `#${item.id}` === location.hash) || training
  stopSession()
  leaveDialog.close()
  backWatcher?.destroy()
  backWatcher = null
  setReordering(false)
  monthOffset = 0
  selectedDay = null
  editor.hidden = true
  navigation.hidden = false
  for (const item of sections) item.hidden = item !== section
  for (const link of navLinks) {
    if (link.hash === `#${section.id}`) link.setAttribute('aria-current', 'page')
    else link.removeAttribute('aria-current')
  }
  const refreshed = refreshRecords()
  if (focus) section.querySelector('h1').focus()
  return refreshed
}

function enterView() {
  viewUrl = location.href
  // Keep one same-document entry so browser Back closes this view before leaving the tab.
  history.pushState({ workoutView: true }, '')
}

function closeView() {
  if (closingView) return
  closingView = true
  history.back()
}

function updateExerciseSettings() {
  exerciseSettings.hidden = checkOnlyInput.checked
  exerciseSettings.disabled = checkOnlyInput.checked
}

function readForm() {
  const rows = [...list.children].map((row) => [...row.elements].filter(({ name }) => name).map(({ value }) => value))
  return JSON.stringify([nameInput.value, checkOnlyInput.checked, rows])
}

function leaveEditor() {
  if (saveButton.disabled) watchBack()
  else if (readForm() === openedForm) closeView()
  else if (!leaveDialog.open) leaveDialog.showModal()
}

function watchBack() {
  if (backWatcher || !('CloseWatcher' in window)) return
  backWatcher = new CloseWatcher()
  backWatcher.onclose = () => {
    backWatcher = null
    leaveEditor()
  }
}

function openEditor(entry) {
  enterView()
  editingId = entry?.id
  const editing = editingId !== undefined
  editorTitle.textContent = editing ? '루틴 수정' : '루틴 만들기'
  saveButton.textContent = editing ? '변경 저장' : '루틴 등록'
  nameInput.value = entry?.name ?? ''
  nameInput.setCustomValidity('')
  saveStatus.textContent = ''
  setExerciseReordering(false)
  list.replaceChildren()
  if (entry?.rows.length) {
    for (const row of entry.rows) addRow(row, false)
  } else {
    addRow(undefined, true)
  }
  checkOnlyInput.checked = entry?.checkOnly === true
  updateExerciseSettings()
  library.hidden = true
  navigation.hidden = true
  editor.hidden = false
  openedForm = readForm()
  watchBack()
  editorTitle.focus()
}

async function recordQuickWorkout(entry, button) {
  if (button.hasAttribute('aria-disabled')) return
  button.setAttribute('aria-disabled', 'true')
  try {
    await addRecord(entry, null)
    trainingStatus.textContent = `${entry.name} 완료를 기록했어요.`
    backupIfNeeded(true)
    refreshRecords()
  } catch {
    trainingStatus.textContent = `${entry.name} 완료를 기록하지 못했어요.`
  } finally {
    button.removeAttribute('aria-disabled')
  }
}

function setReordering(active) {
  routineList.toggleAttribute('data-reordering', active)
  reorderButton.setAttribute('aria-pressed', active)
}

function updateMoveButtons() {
  const cards = [...routineList.children]
  cards.forEach((card, index) => {
    const [up, down] = card.querySelectorAll('.move-actions button')
    up.setAttribute('aria-disabled', index === 0)
    down.setAttribute('aria-disabled', index === cards.length - 1)
  })
}

async function moveRoutine(entry, card, button, offset) {
  const from = savedRoutines.findIndex((saved) => saved.id === entry.id)
  const to = from + offset
  if (to < 0 || to >= savedRoutines.length) return
  const reordered = [...savedRoutines]
  reordered.splice(to, 0, ...reordered.splice(from, 1))
  savedRoutines = reordered.map((saved, index) => ({ ...saved, order: index + 1 }))
  routineList.insertBefore(card, offset < 0 ? card.previousElementSibling : card.nextElementSibling.nextElementSibling)
  button.focus()
  updateMoveButtons()
  renderRoutines(trainingList, false)
  updateTodayMarks()
  libraryStatus.textContent = `${entry.name}: ${to + 1}번째`
  try {
    await saveRoutineOrder(savedRoutines.map((saved) => saved.id))
  } catch {
    savedRoutines = await listRoutines().catch(() => savedRoutines)
    refreshRoutines()
    libraryStatus.textContent = '루틴 순서를 저장하지 못했어요.'
  }
}

function renderRoutines(container, editing) {
  container.replaceChildren()
  for (const entry of savedRoutines) {
    const card = document.createElement('article')
    card.className = 'routine-card'
    if (entry.checkOnly) card.dataset.kind = 'check'
    const heading = document.createElement('h2')
    heading.id = `${container.id}-${entry.id}`
    card.setAttribute('aria-labelledby', heading.id)
    heading.textContent = entry.name
    const summary = document.createElement('p')
    summary.className = 'muted'
    summary.textContent = entry.checkOnly
      ? '체크만 하는 루틴'
      : `운동 ${entry.rows.length}개 · 총 ${entry.rows.reduce((total, row) => total + row.sets, 0)}세트 · ${describeRoutineDuration(entry.rows)}`
    if (!editing) {
      const mark = document.createElement('strong')
      mark.className = 'today-mark'
      mark.dataset.routineId = entry.id
      mark.textContent = '✓ 오늘 완료'
      mark.hidden = true
      summary.append(' ', mark)
    }
    const actions = document.createElement('footer')
    actions.className = 'actions'
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = editing ? '수정' : entry.checkOnly ? '완료 기록' : '루틴 시작'
    button.addEventListener('click', () => {
      if (editing) openEditor(entry)
      else if (entry.checkOnly) recordQuickWorkout(entry, button)
      else {
        enterView()
        training.hidden = true
        navigation.hidden = true
        startSession(entry)
      }
    })
    actions.append(button)
    if (editing) {
      const remove = document.createElement('button')
      remove.type = 'button'
      remove.className = 'remove quiet'
      remove.textContent = '삭제'
      remove.addEventListener('click', () => {
        pendingDeleteId = entry.id
        deleteName.textContent = entry.name
        deleteDialog.showModal()
      })
      actions.append(remove)
      actions.classList.add('manage-actions')
    } else {
      button.className = 'primary'
    }
    card.append(heading, summary, actions)
    if (editing) {
      const moves = document.createElement('footer')
      moves.className = 'actions move-actions'
      for (const [offset, symbol, label] of [
        [-1, '↑', '위로'],
        [1, '↓', '아래로'],
      ]) {
        const move = document.createElement('button')
        move.type = 'button'
        move.textContent = symbol
        move.setAttribute('aria-label', `${entry.name} ${label} 이동`)
        move.addEventListener('click', () => moveRoutine(entry, card, move, offset))
        moves.append(move)
      }
      card.append(moves)
    }
    container.append(card)
  }
}

function refreshRoutines() {
  renderRoutines(routineList, true)
  updateMoveButtons()
  reorderButton.hidden = savedRoutines.length < 2
  if (reorderButton.hidden) setReordering(false)
  renderRoutines(trainingList, false)
  updateTodayMarks()
  trainingStatus.textContent = savedRoutines.length ? '' : '저장된 루틴이 없어요. 먼저 루틴을 만들어 보세요.'
  trainingEmptyLink.hidden = savedRoutines.length > 0
}

deleteDialog.addEventListener('close', async () => {
  const id = pendingDeleteId
  const confirmed = deleteDialog.returnValue === 'delete'
  pendingDeleteId = undefined
  deleteDialog.returnValue = ''
  if (!confirmed || id === undefined) return

  try {
    await deleteRoutine(id)
    savedRoutines = savedRoutines.filter((entry) => entry.id !== id)
    refreshRoutines()
    if (!library.hidden) document.querySelector('#library-title').focus()
    libraryStatus.textContent = '루틴을 삭제했어요.'
  } catch {
    libraryStatus.textContent = '루틴을 삭제하지 못했어요.'
  }
})

deleteRecordDialog.addEventListener('close', async () => {
  const id = pendingDeleteRecordId
  const confirmed = deleteRecordDialog.returnValue === 'delete'
  pendingDeleteRecordId = undefined
  deleteRecordDialog.returnValue = ''
  if (!confirmed || id === undefined) return

  try {
    await deleteRecord(id)
    await refreshRecords()
    if (!records.hidden) document.querySelector('#records-title').focus()
    recordsStatus.textContent = `기록을 삭제했어요. ${recordsStatus.textContent}`.trim()
  } catch {
    recordsStatus.textContent = '기록을 삭제하지 못했어요.'
  }
})

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && (!training.hidden || !records.hidden)) refreshRecords()
})
window.addEventListener('popstate', () => {
  if (closingView) {
    closingView = false
    openSection()
  } else if (viewUrl) {
    if (!editor.hidden && !saveButton.disabled && readForm() === openedForm) {
      openSection()
      return
    }
    // Restore the view's entry while the user decides whether to discard it.
    history.pushState({ workoutView: true }, '', viewUrl)
    if (!editor.hidden) leaveEditor()
    else requestSessionClose()
  }
})
window.addEventListener('hashchange', (event) => {
  if (!viewUrl && event.newURL === location.href) openSection()
})
previousMonthButton.addEventListener('click', () => moveMonth(previousMonthButton, -1))
nextMonthButton.addEventListener('click', () => moveMonth(nextMonthButton, 1))
newButton.addEventListener('click', () => openEditor())
reorderButton.addEventListener('click', () => {
  setReordering(reorderButton.getAttribute('aria-pressed') !== 'true')
  libraryStatus.textContent = ''
})
cancelButton.addEventListener('click', leaveEditor)
leaveDialog.addEventListener('close', () => {
  const leaving = leaveDialog.returnValue === 'leave'
  leaveDialog.returnValue = ''
  if (editor.hidden || leaveDialog.open) return
  if (leaving) closeView()
  else watchBack()
})
nameInput.addEventListener('input', () => nameInput.setCustomValidity(''))
checkOnlyInput.addEventListener('change', updateExerciseSettings)
reorderExercisesButton.addEventListener('click', () => {
  saveStatus.textContent = ''
  setExerciseReordering(!list.hasAttribute('data-reordering'))
})
addButton.addEventListener('click', () => {
  saveStatus.textContent = ''
  setExerciseReordering(false)
  closeRows()
  addRow(undefined, true).focus()
})
form.addEventListener('input', () => {
  saveStatus.textContent = ''
})
form.addEventListener('submit', async (event) => {
  event.preventDefault()
  if (saveButton.disabled) return
  const name = nameInput.value.trim()
  if (!name) {
    nameInput.setCustomValidity('루틴 이름을 입력해 주세요.')
    nameInput.reportValidity()
    return
  }
  const checkOnly = checkOnlyInput.checked
  const rows = checkOnly
    ? (savedRoutines.find((entry) => entry.id === editingId)?.rows ?? [])
    : [...list.children].map(({ elements }) => ({
        exercise: elements.namedItem('exercise').value,
        sets: elements.namedItem('sets').valueAsNumber,
        target: elements.namedItem('target').valueAsNumber,
        rest: elements.namedItem('rest').valueAsNumber,
        transitionRest: elements.namedItem('transitionRest').valueAsNumber,
        repSeconds: elements.namedItem('repSeconds').valueAsNumber,
      }))
  const order = savedRoutines.find((entry) => entry.id === editingId)?.order ?? (savedRoutines.at(-1)?.order ?? 0) + 1
  const entry = { name, order, rows, checkOnly }
  if (editingId !== undefined) entry.id = editingId
  saveButton.disabled = true
  cancelButton.disabled = true
  try {
    const id = await saveRoutine(entry)
    protectStorage()
    const index = savedRoutines.findIndex((saved) => saved.id === id)
    if (index === -1) savedRoutines.push({ ...entry, id })
    else savedRoutines[index] = entry
    refreshRoutines()
    closeView()
    libraryStatus.textContent = '이 브라우저에 루틴을 저장했어요.'
  } catch {
    saveStatus.textContent = '이 브라우저에 루틴을 저장할 수 없어요.'
  } finally {
    saveButton.disabled = false
    cancelButton.disabled = false
  }
})

async function initialize() {
  try {
    savedRoutines = await listRoutines()
    refreshRoutines()
    if (!savedRoutines.length)
      libraryStatus.textContent = '저장된 루틴이 없어요. 새로 만들거나 ‘바로 쓰는 루틴’에서 골라 보세요.'
    newButton.disabled = false
    presetButton.disabled = false
    if (savedRoutines.length) protectStorage()
  } catch {
    libraryStatus.textContent = '이 브라우저의 루틴 저장 공간을 열 수 없어요.'
    trainingStatus.textContent = libraryStatus.textContent
  }
}

setupSession(
  closeView,
  () => backupIfNeeded(true),
  () => {
    recordsStatus.textContent = '완료 기록을 저장하지 못했어요.'
  }
)
setupPresets(openEditor)
const timedExerciseIds = Object.keys(exercises).filter((id) => exercises[id].unit === '초')
setupBackup(Object.keys(exercises), timedExerciseIds, async () => {
  savedRoutines = await listRoutines()
  refreshRoutines()
  await refreshRecords()
  libraryStatus.textContent = ''
  protectStorage()
})
Promise.allSettled([openSection(false), initialize()]).then(() => {
  document.querySelector('.workout').removeAttribute('data-loading')
  setupAutoBackup()
})
// 개발 서버(http)에서는 수정한 화면이 바로 보이도록 저장본을 쓰지 않는다.
if (location.protocol === 'https:') navigator.serviceWorker?.register('/sw.js').catch(() => {})
