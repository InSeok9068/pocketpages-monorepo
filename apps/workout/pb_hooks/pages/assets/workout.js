import { backupIfNeeded, setupAutoBackup } from './workout-auto-backup.js'
import { setupBackup } from './workout-backup.js'
import { canLeaveEditor, hideEditor, leaveEditor, setupEditor, showEditor } from './workout-editor.js'
import { describeRoutineDuration } from './workout-exercises.js'
import { setupPresets } from './workout-presets.js'
import { openRecords, refreshRecords, updateTodayMarks } from './workout-records.js'
import { requestSessionClose, setupSession, startSession, stopSession } from './workout-session.js'
import {
  addRecord,
  deleteRoutine,
  listRoutines,
  protectStorage,
  saveRoutine,
  saveRoutineOrder,
} from './workout-store.js'
import { showToast } from './workout-toast.js'

const training = document.querySelector('#training')
const trainingList = document.querySelector('#training-list')
const manualButton = document.querySelector('#open-manual-record')
const manualDialog = document.querySelector('#manual-record-dialog')
const manualForm = manualDialog.querySelector('form')
const manualChoices = document.querySelector('#manual-routines')
const manualError = document.querySelector('#manual-record-error')
const manualSave = manualForm.querySelector('[type="submit"]')
const manualCancel = document.querySelector('#cancel-manual-record')
const trainingStatus = document.querySelector('#training-status')
const trainingEmptyLink = document.querySelector('#training-empty-link')
const library = document.querySelector('#library')
const records = document.querySelector('#records')
const navigation = document.querySelector('#bottom-nav')
const navLinks = [...navigation.querySelectorAll('a')]
const sections = [training, library, records]
const routineList = document.querySelector('#routine-list')
const libraryStatus = document.querySelector('#library-status')
const newButton = document.querySelector('#new-routine')
const presetButton = document.querySelector('#open-presets')
const reorderButton = document.querySelector('#reorder-routines')
const editor = document.querySelector('#editor')
const deleteDialog = document.querySelector('#delete-routine-dialog')
const deleteName = document.querySelector('#delete-routine-name')

let savedRoutines = []
let viewUrl = ''
let closingView = false
let pendingDeleteId

function openSection(focus = true) {
  viewUrl = ''
  const section = sections.find((item) => `#${item.id}` === location.hash) || training
  stopSession()
  hideEditor()
  setReordering(false)
  navigation.hidden = false
  for (const item of sections) item.hidden = item !== section
  for (const link of navLinks) {
    if (link.hash === `#${section.id}`) link.setAttribute('aria-current', 'page')
    else link.removeAttribute('aria-current')
  }
  const refreshed = openRecords()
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

function openEditor(entry) {
  enterView()
  library.hidden = true
  navigation.hidden = true
  showEditor(entry)
}

async function saveEntry(entry) {
  entry.order ??= (savedRoutines.at(-1)?.order ?? 0) + 1
  const id = await saveRoutine(entry)
  protectStorage()
  const index = savedRoutines.findIndex((saved) => saved.id === id)
  if (index === -1) savedRoutines.push({ ...entry, id })
  else savedRoutines[index] = entry
  refreshRoutines()
  libraryStatus.textContent = ''
  showToast('이 브라우저에 루틴을 저장했어요.')
}

function todayMark(id) {
  const mark = document.createElement('strong')
  mark.className = 'today-mark'
  mark.dataset.routineId = id
  mark.textContent = '✓ 오늘 완료'
  mark.hidden = true
  return mark
}

manualButton.addEventListener('click', () => {
  manualChoices.replaceChildren()
  manualError.textContent = ''
  manualSave.disabled = true
  for (const entry of savedRoutines) {
    if (entry.checkOnly) continue
    const label = document.createElement('label')
    const name = document.createElement('span')
    name.textContent = entry.name
    name.append(todayMark(entry.id))
    const radio = document.createElement('input')
    radio.type = 'radio'
    radio.name = 'routine'
    radio.value = entry.id
    radio.autofocus = !manualChoices.childElementCount
    label.append(name, radio)
    manualChoices.append(label)
  }
  updateTodayMarks()
  manualDialog.showModal()
})
manualChoices.addEventListener('change', () => {
  manualSave.disabled = false
  manualError.textContent = ''
})
manualCancel.addEventListener('click', () => manualDialog.close())
manualDialog.addEventListener('cancel', (event) => {
  if (manualCancel.disabled) event.preventDefault()
})
manualForm.addEventListener('submit', async (event) => {
  event.preventDefault()
  const id = Number(new FormData(manualForm).get('routine'))
  const entry = savedRoutines.find((item) => item.id === id && !item.checkOnly)
  if (!entry || manualCancel.disabled) return
  manualCancel.disabled = true
  manualChoices.inert = true
  await recordQuickWorkout(entry, manualSave)
  manualChoices.inert = false
  manualCancel.disabled = false
})

async function recordQuickWorkout(entry, button) {
  if (button.hasAttribute('aria-disabled')) return
  button.setAttribute('aria-disabled', 'true')
  try {
    await addRecord(entry, null)
    if (button === manualSave) manualDialog.close()
    trainingStatus.textContent = ''
    showToast(`${entry.name} 완료를 기록했어요.`)
    backupIfNeeded(true)
    refreshRecords()
  } catch {
    const status = button === manualSave ? manualError : trainingStatus
    status.textContent = `${entry.name} 완료를 기록하지 못했어요.`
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
  try {
    await saveRoutineOrder(savedRoutines.map((saved) => saved.id))
    libraryStatus.textContent = ''
    showToast(`${entry.name}: ${to + 1}번째`)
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
      summary.append(' ', todayMark(entry.id))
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
  manualButton.hidden = !savedRoutines.some((entry) => !entry.checkOnly)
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
    libraryStatus.textContent = ''
    showToast('루틴을 삭제했어요.')
  } catch {
    libraryStatus.textContent = '루틴을 삭제하지 못했어요.'
  }
})

window.addEventListener('popstate', () => {
  if (closingView) {
    closingView = false
    openSection()
  } else if (viewUrl) {
    if (!editor.hidden && canLeaveEditor()) {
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
newButton.addEventListener('click', () => openEditor())
reorderButton.addEventListener('click', () => {
  setReordering(reorderButton.getAttribute('aria-pressed') !== 'true')
  libraryStatus.textContent = ''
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

setupEditor(closeView, saveEntry)
setupSession(
  closeView,
  () => {
    trainingStatus.textContent = ''
    refreshRecords()
    backupIfNeeded(true)
  },
  () => {
    trainingStatus.textContent = '완료 기록을 저장하지 못했어요.'
  }
)
setupPresets(openEditor)
setupBackup(async () => {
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
