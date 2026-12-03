import { setupBackup } from './workout-backup.js'
import { allowScreenSleep, playCue, startDevice, stopDevice } from './workout-device.js'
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

const exercises = {
  'squat': {
    name: '스쿼트',
    group: '맨몸',
    unit: '회',
    target: 10,
    cue: '발바닥을 바닥에 두고, 엉덩이를 내려갔다가 일어나세요.',
  },
  'push-up': {
    name: '푸시업',
    group: '맨몸',
    unit: '회',
    target: 8,
    cue: '몸통을 곧게 유지하고, 팔꿈치를 굽혀 내려갔다가 올라오세요.',
  },
  'plank': {
    name: '플랭크',
    group: '맨몸',
    unit: '초',
    target: 20,
    cue: '팔꿈치를 어깨 아래에 두고, 몸통을 유지하며 호흡하세요.',
  },
  'glute-bridge': {
    name: '글루트 브리지',
    group: '맨몸',
    unit: '회',
    target: 12,
    cue: '발바닥으로 바닥을 밀며, 어깨부터 무릎까지 곧아지게 엉덩이를 올리세요.',
  },
  'reverse-lunge': {
    name: '리버스 런지',
    group: '맨몸',
    unit: '회',
    target: 8,
    sided: true,
    cue: '한 발을 뒤로 보내며 내려갔다가, 앞발로 바닥을 밀며 돌아오세요.',
  },
  'dead-bug': {
    name: '데드버그',
    group: '맨몸',
    unit: '회',
    target: 8,
    sided: true,
    cue: '허리를 바닥에 붙인 채, 한 팔과 반대쪽 다리를 함께 뻗으세요.',
  },
  'dumbbell-row': {
    name: '덤벨 로우',
    group: '덤벨',
    unit: '회',
    target: 10,
    sided: true,
    cue: '등을 곧게 펴고 숙인 뒤, 팔꿈치를 엉덩이 쪽으로 당기세요.',
  },
  'romanian-deadlift': {
    name: '루마니안 데드리프트',
    group: '덤벨',
    unit: '회',
    target: 10,
    cue: '무릎을 살짝 굽히고, 등을 편 채 엉덩이를 뒤로 보냈다가 일어나세요.',
  },
  'shoulder-press': {
    name: '숄더프레스',
    group: '덤벨',
    unit: '회',
    target: 10,
    cue: '허리를 젖히지 말고, 덤벨을 어깨 옆에서 머리 위로 밀어 올리세요.',
  },
  'lateral-raise': {
    name: '사이드 레터럴 레이즈',
    group: '덤벨',
    unit: '회',
    target: 12,
    cue: '팔꿈치를 살짝 굽히고, 덤벨을 어깨 높이까지 옆으로 올리세요.',
  },
  'band-pull-apart': {
    name: '밴드 풀어파트',
    group: '밴드',
    unit: '회',
    target: 15,
    cue: '밴드를 가슴 앞에 들고, 어깨를 으쓱하지 않으며 양옆으로 벌리세요.',
  },
  'band-row': {
    name: '밴드 로우',
    group: '밴드',
    unit: '회',
    target: 12,
    cue: '발에 밴드를 단단히 걸고, 허리를 세운 채 팔꿈치를 뒤로 당기세요.',
  },
  'band-knee-raise': {
    name: '밴드 니 레이즈',
    group: '밴드',
    unit: '회',
    target: 10,
    sided: true,
    cue: '의자에 앉아 양발에 밴드를 걸고, 한쪽 무릎을 천천히 올렸다 내리세요.',
  },
}
const defaultRepSeconds = 3
const prepSeconds = 8
const training = document.querySelector('#training')
const weekSummary = document.querySelector('#week-summary')
const weekCount = document.querySelector('#week-count')
const weekDays = document.querySelector('#week-days')
const trainingList = document.querySelector('#training-list')
const trainingStatus = document.querySelector('#training-status')
const trainingEmptyLink = document.querySelector('#training-empty-link')
const library = document.querySelector('#library')
const records = document.querySelector('#records')
const recordList = document.querySelector('#record-list')
const recordsStatus = document.querySelector('#records-status')
const navigation = document.querySelector('#bottom-nav')
const navLinks = [...navigation.querySelectorAll('a')]
const sections = [training, library, records]
const routineList = document.querySelector('#routine-list')
const libraryStatus = document.querySelector('#library-status')
const newButton = document.querySelector('#new-routine')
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
const saveButton = document.querySelector('#save-routine')
const saveStatus = document.querySelector('#save-status')
const deleteDialog = document.querySelector('#delete-routine-dialog')
const deleteName = document.querySelector('#delete-routine-name')
const deleteRecordDialog = document.querySelector('#delete-record-dialog')
const deleteRecordName = document.querySelector('#delete-record-name')
const session = document.querySelector('#session')
const progress = document.querySelector('#session-progress')
const title = document.querySelector('#phase-title')
const instruction = document.querySelector('#phase-instruction')
const clock = document.querySelector('#session-clock')
const repProgress = document.querySelector('#rep-progress')
const demo = document.querySelector('#demo')
const timerBox = document.querySelector('#session-timer')
const ring = document.querySelector('#session-ring')
const sessionBar = document.querySelector('#session-bar span')
const nextPreview = document.querySelector('#session-next')
const playbackButton = document.querySelector('#demo-playback')
const action = document.querySelector('#phase-action')
const endButton = document.querySelector('#end-session')

let rowSequence = 0
let savedRoutines = []
let editingId
let pendingDeleteId
let pendingDeleteRecordId
let completedToday = new Set()
let routine = []
let activeRoutine = null
let exerciseIndex = 0
let set = 1
let timer = null
let nextAction = null

function describeTarget(row) {
  const { sided, unit } = exercises[row.exercise]
  return `${sided ? '한쪽 ' : ''}${row.target}${unit}`
}

function refreshRows() {
  const rows = [...list.children]
  rows.forEach((row, index) => {
    row.querySelector('legend').textContent = `운동 ${index + 1}`
    const remove = row.querySelector('.remove')
    remove.disabled = rows.length === 1
    remove.setAttribute('aria-label', `운동 ${index + 1} 삭제`)
  })
}

function addRow(values, open) {
  values ??= { exercise: 'squat', sets: 1, target: exercises.squat.target, rest: 20 }
  const row = template.content.firstElementChild.cloneNode(true)
  const details = row.querySelector('details')
  const choice = row.querySelector('select')
  const target = row.elements.namedItem('target')
  const pace = row.elements.namedItem('repSeconds')
  const fields = { repSeconds: defaultRepSeconds, transitionRest: values.rest, ...values }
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
    row.querySelector('.exercise-name').textContent = exercises[choice.value].name
    row.querySelector('.exercise-summary').textContent =
      `${row.elements.namedItem('sets').value || 0}세트 × ${describeTarget({ exercise: choice.value, target: target.value || 0 })}`
  }

  function updateTarget(reset) {
    const exercise = exercises[choice.value]
    const timed = exercise.unit === '초'
    row.querySelector('[data-label="target"]').textContent = timed
      ? '유지 시간(초)'
      : exercise.sided
        ? '한쪽 횟수'
        : '횟수'
    target.max = timed ? 600 : 100
    pace.disabled = timed
    pace.closest('.field').hidden = timed
    if (reset) target.value = exercise.target
    for (const button of row.querySelectorAll('[data-step]')) {
      const label = button.closest('.field').querySelector('label').textContent
      button.setAttribute('aria-label', `${label} ${Number(button.dataset.step) < 0 ? '줄이기' : '늘리기'}`)
    }
    updateSummary()
  }
  choice.addEventListener('change', () => updateTarget(true))
  updateTarget(false)
  row.addEventListener('input', updateSummary)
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

function showNextPreview() {
  const next = routine[exerciseIndex + 1]
  nextPreview.textContent = next
    ? `다음 운동 · ${exercises[next.exercise].name} ${next.sets}세트 × ${describeTarget(next)}`
    : '마지막 운동이에요'
  nextPreview.hidden = false
}

function showPhase(phase, heading, detail, label, callback, exerciseId) {
  clearInterval(timer)
  session.dataset.phase = phase
  const totalSets = routine.reduce((total, row) => total + row.sets, 0)
  const doneSets = routine.slice(0, exerciseIndex).reduce((total, row) => total + row.sets, 0) + set - 1
  sessionBar.style.inlineSize = `${(doneSets / totalSets) * 100}%`
  nextPreview.hidden = true
  title.textContent = heading
  instruction.textContent = detail
  progress.textContent =
    exerciseIndex < routine.length
      ? `운동 ${exerciseIndex + 1} / ${routine.length} · 세트 ${set} / ${routine[exerciseIndex].sets}`
      : ''
  timerBox.hidden = true
  repProgress.hidden = true
  delete repProgress.dataset.goal
  demo.hidden = !exerciseId
  delete demo.dataset.playback
  for (const svg of demo.querySelectorAll('svg')) svg.toggleAttribute('hidden', svg.dataset.demo !== exerciseId)
  playbackButton.hidden = !demo.querySelector('svg:not([hidden]) .joint')
  playbackButton.textContent = '시범 반복 재생'
  action.textContent = label
  nextAction = callback
  title.focus()
  session.scrollTop = 0
}

function countdown(seconds, done, onTick) {
  const deadline = Date.now() + seconds * 1000
  timerBox.hidden = false
  function tick() {
    const remainingMs = Math.max(0, deadline - Date.now())
    const remaining = Math.ceil(remainingMs / 1000)
    ring.style.strokeDashoffset = 100 - remainingMs / seconds / 10
    const text = `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`
    if (clock.textContent !== text) clock.textContent = text
    if (remaining === 0) done()
    else onTick?.(seconds - remaining)
  }
  timer = setInterval(tick, 200)
  tick()
}

function showDemo() {
  const row = routine[exerciseIndex]
  const exercise = exercises[row.exercise]
  showPhase(
    'demo',
    `${exercise.name} 시범`,
    `${exercise.cue} 준비 시간이 끝나면 시작해요.`,
    '운동 시작',
    showSet,
    row.exercise
  )
  showNextPreview()
  countdown(prepSeconds, showSet)
  playCue('demo')
}

function showSet() {
  const row = routine[exerciseIndex]
  const exercise = exercises[row.exercise]
  const timed = exercise.unit === '초'
  const pace = row.repSeconds ?? defaultRepSeconds
  const sides = exercise.sided ? 2 : 1
  const goal = describeTarget(row)
  let detail = exercise.sided
    ? `${goal}씩 양쪽을 모두 마친 뒤 세트 완료를 눌러 주세요.`
    : `${goal}를 마친 뒤 세트 완료를 눌러 주세요.`
  if (timed) detail = `${row.target}초 동안 자세를 유지하세요.`
  else if (pace)
    detail = exercise.sided
      ? `목표 ${goal}씩 · 1회당 ${pace}초. 절반이 지나면 소리에 맞춰 반대쪽으로 바꾸세요.`
      : `목표 ${goal} · 1회당 ${pace}초. 타이머가 끝나면 다음 단계로 넘어가요.`
  showPhase('set', exercise.name, detail, '세트 완료', finishSet)
  showNextPreview()
  playCue('start')
  if (timed) {
    countdown(row.target, finishSet)
  } else if (pace) {
    repProgress.hidden = false
    let side = 0
    countdown(row.target * pace * sides, finishSet, (elapsed) => {
      const rep = Math.floor(elapsed / pace)
      const currentSide = Math.floor(rep / row.target)
      if (currentSide !== side) {
        side = currentSide
        playCue('switch')
      }
      const label = exercise.sided ? ['첫 번째 쪽', '반대쪽'][side] : '진행 박자'
      const text = `${label} ${(rep % row.target) + 1} / ${row.target}회`
      if (repProgress.textContent !== text) repProgress.textContent = text
    })
  } else {
    repProgress.hidden = false
    repProgress.dataset.goal = ''
    repProgress.toggleAttribute('data-sided', sides === 2)
    repProgress.textContent = goal
  }
}

function finishSet() {
  const row = routine[exerciseIndex]
  const nextExercise = set === row.sets
  if (nextExercise) {
    exerciseIndex += 1
    set = 1
  } else {
    set += 1
  }

  if (exerciseIndex === routine.length) {
    endButton.hidden = true
    showPhase('complete', '루틴 완료', '오늘 정한 운동을 모두 마쳤어요.', '운동 목록으로', closeSession)
    playCue('complete')
    allowScreenSleep()
    addRecord(activeRoutine).catch(() => {
      if (nextAction === closeSession && !session.hidden)
        instruction.textContent = '운동을 마쳤지만 기록을 저장하지 못했어요.'
      recordsStatus.textContent = '완료 기록을 저장하지 못했어요.'
    })
    return
  }

  const advance = nextExercise ? showDemo : showSet
  const rest = nextExercise ? (row.transitionRest ?? row.rest) : row.rest
  if (rest === 0) {
    advance()
    return
  }

  const nextName = exercises[routine[exerciseIndex].exercise].name
  showPhase(
    'rest',
    nextExercise ? '다음 운동 전 휴식' : '세트 사이 휴식',
    `다음: ${nextName} ${set}세트 · ${describeTarget(routine[exerciseIndex])}`,
    '휴식 건너뛰기',
    advance
  )
  countdown(rest, advance)
  playCue('rest')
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
  item.append(name, time, remove)
  return item
}

function renderRecords(entries) {
  recordsStatus.textContent = entries.length ? '' : '아직 완료한 운동이 없어요.'
  recordList.replaceChildren()
  const days = new Map()
  for (const entry of entries.toReversed()) {
    const date = new Date(entry.date)
    const key = date.toDateString()
    if (!days.has(key)) {
      const heading = document.createElement('h2')
      heading.textContent = describeDay(date)
      const items = document.createElement('ol')
      items.setAttribute('role', 'list')
      recordList.append(heading, items)
      days.set(key, items)
    }
    days.get(key).append(createRecordItem(entry))
  }
}

function renderWeek(entries) {
  const now = new Date()
  const monday = now.getDate() - ((now.getDay() + 6) % 7)
  const recordDays = entries.map((entry) => new Date(entry.date).toDateString())
  let activeDays = 0
  let completions = 0
  weekDays.replaceChildren(
    ...['월', '화', '수', '목', '금', '토', '일'].map((label, index) => {
      const day = new Date(now.getFullYear(), now.getMonth(), monday + index).toDateString()
      const count = recordDays.filter((recordDay) => recordDay === day).length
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
    renderRecords(entries)
    renderWeek(entries)
    updateTodayMarks()
  } catch {
    recordsStatus.textContent = '운동 기록을 불러오지 못했어요.'
  }
}

function openSection(focus = true) {
  const section = sections.find((item) => `#${item.id}` === location.hash) || training
  clearInterval(timer)
  stopDevice()
  setReordering(false)
  editor.hidden = true
  session.hidden = true
  navigation.hidden = false
  for (const item of sections) item.hidden = item !== section
  for (const link of navLinks) {
    if (link.hash === `#${section.id}`) link.setAttribute('aria-current', 'page')
    else link.removeAttribute('aria-current')
  }
  refreshRecords()
  if (focus) section.querySelector('h1').focus()
}

function closeSession() {
  openSection()
}

function updateExerciseSettings() {
  exerciseSettings.hidden = checkOnlyInput.checked
  exerciseSettings.disabled = checkOnlyInput.checked
}

function openEditor(entry) {
  editingId = entry?.id
  editorTitle.textContent = entry ? '루틴 수정' : '루틴 만들기'
  saveButton.textContent = entry ? '변경 저장' : '루틴 등록'
  nameInput.value = entry?.name ?? ''
  nameInput.setCustomValidity('')
  saveStatus.textContent = ''
  list.replaceChildren()
  if (entry?.rows.length) {
    for (const row of entry.rows) addRow(row, false)
  } else {
    addRow(undefined, false)
  }
  checkOnlyInput.checked = entry?.checkOnly === true
  updateExerciseSettings()
  library.hidden = true
  navigation.hidden = true
  editor.hidden = false
  editorTitle.focus()
}

function startSession(entry) {
  routine = entry.rows
  activeRoutine = entry
  exerciseIndex = 0
  set = 1
  training.hidden = true
  navigation.hidden = true
  session.hidden = false
  endButton.hidden = false
  startDevice()
  showDemo()
}

async function recordQuickWorkout(entry, button) {
  if (button.hasAttribute('aria-disabled')) return
  button.setAttribute('aria-disabled', 'true')
  try {
    await addRecord(entry)
    trainingStatus.textContent = `${entry.name} 완료를 기록했어요.`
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
      : `운동 ${entry.rows.length}개 · 총 ${entry.rows.reduce((total, row) => total + row.sets, 0)}세트`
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
      else startSession(entry)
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
  if (document.visibilityState === 'visible' && !training.hidden) refreshRecords()
})
window.addEventListener('hashchange', () => openSection())
newButton.addEventListener('click', () => openEditor())
reorderButton.addEventListener('click', () => {
  setReordering(reorderButton.getAttribute('aria-pressed') !== 'true')
  libraryStatus.textContent = ''
})
cancelButton.addEventListener('click', () => openSection())
nameInput.addEventListener('input', () => nameInput.setCustomValidity(''))
checkOnlyInput.addEventListener('change', updateExerciseSettings)
addButton.addEventListener('click', () => {
  saveStatus.textContent = ''
  for (const details of list.querySelectorAll('details')) details.open = false
  addRow(undefined, true).focus()
})
form.addEventListener('input', () => {
  saveStatus.textContent = ''
})
playbackButton.addEventListener('click', () => {
  if (!demo.dataset.playback) {
    clearInterval(timer)
    timerBox.hidden = true
    const exercise = exercises[routine[exerciseIndex].exercise]
    instruction.textContent = `${exercise.cue} 준비되면 운동 시작을 눌러 주세요.`
  }
  const pause = demo.dataset.playback === 'playing'
  demo.dataset.playback = pause ? 'paused' : 'playing'
  playbackButton.textContent = pause ? '시범 이어서 재생' : '시범 일시정지'
})
action.addEventListener('click', () => nextAction?.())
endButton.addEventListener('click', closeSession)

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
    openSection()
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
    if (!savedRoutines.length) libraryStatus.textContent = '저장된 루틴이 없어요. 첫 루틴을 만들어 보세요.'
    newButton.disabled = false
    if (savedRoutines.length) protectStorage()
  } catch {
    libraryStatus.textContent = '이 브라우저의 루틴 저장 공간을 열 수 없어요.'
    trainingStatus.textContent = libraryStatus.textContent
  }
}

const timedExerciseIds = Object.keys(exercises).filter((id) => exercises[id].unit === '초')
setupBackup(Object.keys(exercises), timedExerciseIds, async () => {
  savedRoutines = await listRoutines()
  refreshRoutines()
  await refreshRecords()
  libraryStatus.textContent = ''
  protectStorage()
})
openSection(false)
initialize()
