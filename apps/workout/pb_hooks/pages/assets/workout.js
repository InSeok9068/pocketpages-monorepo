const exercises = {
  'squat': { name: '스쿼트', unit: '회', target: 10, cue: '발바닥을 바닥에 두고, 엉덩이를 내려갔다가 일어나세요.' },
  'push-up': {
    name: '푸시업',
    unit: '회',
    target: 8,
    cue: '몸통을 곧게 유지하고, 팔꿈치를 굽혀 내려갔다가 올라오세요.',
  },
  'plank': { name: '플랭크', unit: '초', target: 20, cue: '팔꿈치를 어깨 아래에 두고, 몸통을 유지하며 호흡하세요.' },
}
const defaultRoutine = [
  { exercise: 'squat', sets: 2, target: 10, rest: 20 },
  { exercise: 'plank', sets: 1, target: 20, rest: 20 },
]

const form = document.querySelector('#routine-form')
const editor = document.querySelector('#editor')
const list = document.querySelector('#exercise-list')
const template = document.querySelector('#exercise-template')
const addButton = document.querySelector('#add-exercise')
const submitButtons = [...form.querySelectorAll('button[type="submit"]')]
const saveStatus = document.querySelector('#save-status')
const session = document.querySelector('#session')
const progress = document.querySelector('#session-progress')
const title = document.querySelector('#phase-title')
const instruction = document.querySelector('#phase-instruction')
const clock = document.querySelector('#session-clock')
const demo = document.querySelector('#demo')
const action = document.querySelector('#phase-action')
const endButton = document.querySelector('#end-session')

let rowSequence = 0
let routine = []
let exerciseIndex = 0
let set = 1
let timer = null
let nextAction = null

const database = new Promise((resolve, reject) => {
  const request = indexedDB.open('workout', 1)
  request.onupgradeneeded = () => request.result.createObjectStore('routines')
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
  request.onblocked = () => reject(new Error('IndexedDB open blocked'))
})

async function accessRoutine(rows) {
  const db = await database
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('routines', rows ? 'readwrite' : 'readonly')
    const store = transaction.objectStore('routines')
    const request = rows ? store.put(rows, 'current') : store.get('current')
    transaction.oncomplete = () => resolve(request.result)
    transaction.onabort = () => reject(transaction.error)
  })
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

function addRow(values = { exercise: 'squat', sets: 1, target: exercises.squat.target, rest: 20 }) {
  const row = template.content.firstElementChild.cloneNode(true)
  const choice = row.querySelector('select')
  const target = row.elements.namedItem('target')
  for (const [id, exercise] of Object.entries(exercises)) choice.add(new Option(exercise.name, id))
  for (const control of row.elements) {
    if (!control.name) continue
    control.id = `exercise-${rowSequence}-${control.name}`
    row.querySelector(`[data-label="${control.name}"]`).htmlFor = control.id
    control.value = values[control.name]
  }
  rowSequence += 1

  function updateTarget(reset) {
    const exercise = exercises[choice.value]
    row.querySelector('[data-label="target"]').textContent = exercise.unit === '초' ? '유지 시간(초)' : '횟수'
    target.max = exercise.unit === '초' ? 600 : 100
    if (reset) target.value = exercise.target
  }
  choice.addEventListener('change', () => updateTarget(true))
  updateTarget(false)

  row.querySelector('.remove').addEventListener('click', () => {
    const neighbor = row.nextElementSibling || row.previousElementSibling
    row.remove()
    refreshRows()
    saveStatus.textContent = ''
    neighbor?.querySelector('select').focus()
  })
  list.append(row)
  refreshRows()
  return choice
}

function showPhase(heading, detail, label, callback, exerciseId) {
  clearInterval(timer)
  title.textContent = heading
  instruction.textContent = detail
  progress.textContent =
    exerciseIndex < routine.length
      ? `운동 ${exerciseIndex + 1} / ${routine.length} · 세트 ${set} / ${routine[exerciseIndex].sets}`
      : ''
  clock.hidden = true
  demo.hidden = !exerciseId
  for (const svg of demo.querySelectorAll('svg')) svg.toggleAttribute('hidden', svg.dataset.demo !== exerciseId)
  action.textContent = label
  nextAction = callback
  title.focus()
}

function countdown(seconds, done) {
  const deadline = Date.now() + seconds * 1000
  clock.hidden = false
  function tick() {
    const remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000))
    const text = `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`
    if (clock.textContent !== text) clock.textContent = text
    if (remaining === 0) done()
  }
  timer = setInterval(tick, 200)
  tick()
}

function showDemo() {
  const row = routine[exerciseIndex]
  const exercise = exercises[row.exercise]
  showPhase(`${exercise.name} 시범`, exercise.cue, '운동 시작', showSet, row.exercise)
}

function showSet() {
  const row = routine[exerciseIndex]
  const exercise = exercises[row.exercise]
  const timed = exercise.unit === '초'
  const detail = timed ? `${row.target}초 동안 자세를 유지하세요.` : `${row.target}회를 마친 뒤 완료를 눌러 주세요.`
  showPhase(exercise.name, detail, '세트 완료', finishSet)
  if (timed) countdown(row.target, finishSet)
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
    showPhase('루틴 완료', '오늘 정한 운동을 모두 마쳤어요.', '내 루틴으로', closeSession)
    return
  }

  const advance = nextExercise ? showDemo : showSet
  if (row.rest === 0) {
    advance()
    return
  }

  const nextName = exercises[routine[exerciseIndex].exercise].name
  showPhase('휴식', `다음: ${nextName} ${set}세트`, '휴식 건너뛰기', advance)
  countdown(row.rest, advance)
}

function closeSession() {
  clearInterval(timer)
  session.hidden = true
  editor.hidden = false
  document.querySelector('#editor-title').focus()
}

addButton.addEventListener('click', () => {
  saveStatus.textContent = ''
  addRow().focus()
})
form.addEventListener('input', () => {
  saveStatus.textContent = ''
})
action.addEventListener('click', () => nextAction?.())
endButton.addEventListener('click', closeSession)

form.addEventListener('submit', async (event) => {
  event.preventDefault()
  if (submitButtons[0].disabled) return
  const rows = [...list.children].map(({ elements }) => ({
    exercise: elements.namedItem('exercise').value,
    sets: elements.namedItem('sets').valueAsNumber,
    target: elements.namedItem('target').valueAsNumber,
    rest: elements.namedItem('rest').valueAsNumber,
  }))
  for (const button of submitButtons) button.disabled = true
  try {
    await accessRoutine(rows)
    saveStatus.textContent = '이 브라우저에 루틴을 저장했어요.'
  } catch {
    saveStatus.textContent = '이 브라우저에 루틴을 저장할 수 없어요.'
  } finally {
    for (const button of submitButtons) button.disabled = false
  }

  if (event.submitter?.value !== 'start') return
  routine = rows
  exerciseIndex = 0
  set = 1
  editor.hidden = true
  session.hidden = false
  endButton.hidden = false
  showDemo()
})

async function initialize() {
  let rows
  try {
    rows = await accessRoutine()
  } catch {
    saveStatus.textContent = '저장 공간을 사용할 수 없어 기본 루틴을 불러왔어요.'
  }
  for (const row of rows?.length ? rows : defaultRoutine) addRow(row)
  addButton.disabled = false
  for (const button of submitButtons) button.disabled = false
}

initialize()
