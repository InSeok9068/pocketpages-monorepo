import { defaultRepSeconds, describeTarget, exercises, targetMax } from './workout-exercises.js'
import { showToast } from './workout-toast.js'

const form = document.querySelector('#routine-form')
const editor = document.querySelector('#editor')
const editorTitle = document.querySelector('#editor-title')
const duplicateButton = document.querySelector('#duplicate-routine')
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

let rowSequence = 0
let closeView
let saveEntry
let editingEntry
let openedForm = ''
let backWatcher = null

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
  saveStatus.textContent = ''
  showToast(`${row.querySelector('.exercise-name').textContent}: ${[...list.children].indexOf(row) + 1}번째`)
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
    target.max = targetMax(exercise)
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

function updateExerciseSettings() {
  exerciseSettings.hidden = checkOnlyInput.checked
  exerciseSettings.disabled = checkOnlyInput.checked
}

function readForm() {
  const rows = [...list.children].map((row) => [...row.elements].filter(({ name }) => name).map(({ value }) => value))
  return JSON.stringify([nameInput.value, checkOnlyInput.checked, rows])
}

function watchBack() {
  if (backWatcher || !('CloseWatcher' in window)) return
  backWatcher = new CloseWatcher()
  backWatcher.onclose = () => {
    backWatcher = null
    leaveEditor()
  }
}

/** 편집을 바로 종료할 수 있는지 확인합니다. */
export function canLeaveEditor() {
  return !saveButton.disabled && readForm() === openedForm
}

/** 편집 화면의 뒤로가기 감시를 종료합니다. */
export function hideEditor() {
  leaveDialog.close()
  backWatcher?.destroy()
  backWatcher = null
  editor.hidden = true
}

/**
 * 루틴 편집 화면을 연결합니다.
 * @param {() => void} onClose 목록 복귀
 * @param {(entry: object) => Promise<void>} onSave 루틴 저장
 * @returns {void}
 */
export function setupEditor(onClose, onSave) {
  closeView = onClose
  saveEntry = onSave
}

/** 저장하지 않은 변경 사항을 확인합니다. */
export function leaveEditor() {
  if (saveButton.disabled) watchBack()
  else if (readForm() === openedForm) closeView()
  else if (!leaveDialog.open) leaveDialog.showModal()
}

/**
 * 루틴을 편집합니다.
 * @param {object} [entry] 기존 루틴 또는 추천 루틴
 * @returns {void}
 */
export function showEditor(entry) {
  editingEntry = entry
  const editing = entry?.id !== undefined
  duplicateButton.hidden = !editing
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
  editor.hidden = false
  openedForm = readForm()
  watchBack()
  editorTitle.focus()
}

duplicateButton.addEventListener('click', () => {
  const changed = readForm() !== openedForm
  const suffix = ' (복사본)'
  const name = nameInput.value.trim() || editingEntry.name
  // 현재 편집한 값은 유지하고 원본의 id와 정렬 순서만 넘기지 않습니다.
  editingEntry = { rows: editingEntry.rows }
  duplicateButton.hidden = true
  editorTitle.textContent = '루틴 복제'
  saveButton.textContent = '루틴 등록'
  saveStatus.textContent = ''
  nameInput.value = name.slice(0, nameInput.maxLength - suffix.length).trimEnd() + suffix
  nameInput.setCustomValidity('')
  if (!changed) openedForm = readForm()
  nameInput.focus()
  nameInput.select()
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
    ? (editingEntry?.rows ?? [])
    : [...list.children].map(({ elements }) => ({
        exercise: elements.namedItem('exercise').value,
        sets: elements.namedItem('sets').valueAsNumber,
        target: elements.namedItem('target').valueAsNumber,
        rest: elements.namedItem('rest').valueAsNumber,
        transitionRest: elements.namedItem('transitionRest').valueAsNumber,
        repSeconds: elements.namedItem('repSeconds').valueAsNumber,
      }))
  saveButton.disabled = true
  duplicateButton.disabled = true
  cancelButton.disabled = true
  try {
    await saveEntry({ ...editingEntry, name, rows, checkOnly })
    closeView()
  } catch {
    saveStatus.textContent = '이 브라우저에 루틴을 저장할 수 없어요.'
  } finally {
    saveButton.disabled = false
    duplicateButton.disabled = false
    cancelButton.disabled = false
  }
})
