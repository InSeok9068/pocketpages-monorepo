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
const defaultRepSeconds = 3
const prepSeconds = 8
const training = document.querySelector('#training')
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
const session = document.querySelector('#session')
const progress = document.querySelector('#session-progress')
const title = document.querySelector('#phase-title')
const instruction = document.querySelector('#phase-instruction')
const clock = document.querySelector('#session-clock')
const repProgress = document.querySelector('#rep-progress')
const demo = document.querySelector('#demo')
const playbackButton = document.querySelector('#demo-playback')
const action = document.querySelector('#phase-action')
const endButton = document.querySelector('#end-session')

let rowSequence = 0
let savedRoutines = []
let editingId
let pendingDeleteId
let routine = []
let routineName = ''
let exerciseIndex = 0
let set = 1
let timer = null
let nextAction = null

const database = new Promise((resolve, reject) => {
  const request = indexedDB.open('workout', 3)
  request.onupgradeneeded = (event) => {
    const db = request.result
    db.createObjectStore('completed-workouts', { keyPath: 'id', autoIncrement: true })
    if (event.oldVersion < 2) {
      const store = db.createObjectStore('saved-routines', { keyPath: 'id', autoIncrement: true })
      if (event.oldVersion === 1) {
        const legacy = request.transaction.objectStore('routines').get('current')
        legacy.onsuccess = () => {
          if (legacy.result?.length) store.add({ name: '내 루틴', rows: legacy.result })
        }
      }
    }
  }
  request.onsuccess = () => {
    const db = request.result
    db.onversionchange = () => db.close()
    resolve(db)
  }
  request.onerror = () => reject(request.error)
  request.onblocked = () => reject(new Error('IndexedDB open blocked'))
})

async function accessStore(storeName, entry, deleteKey) {
  const db = await database
  return new Promise((resolve, reject) => {
    const deleting = deleteKey !== undefined
    const transaction = db.transaction(storeName, entry || deleting ? 'readwrite' : 'readonly')
    const store = transaction.objectStore(storeName)
    const request = deleting ? store.delete(deleteKey) : entry ? store.put(entry) : store.getAll()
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
  const pace = row.elements.namedItem('repSeconds')
  const fields = { repSeconds: defaultRepSeconds, transitionRest: values.rest, ...values }
  for (const [id, exercise] of Object.entries(exercises)) choice.add(new Option(exercise.name, id))
  for (const control of row.elements) {
    if (!control.name) continue
    control.id = `exercise-${rowSequence}-${control.name}`
    row.querySelector(`[data-label="${control.name}"]`).htmlFor = control.id
    control.value = fields[control.name]
  }
  rowSequence += 1

  function updateTarget(reset) {
    const exercise = exercises[choice.value]
    const timed = exercise.unit === '초'
    row.querySelector('[data-label="target"]').textContent = timed ? '유지 시간(초)' : '횟수'
    target.max = timed ? 600 : 100
    pace.disabled = timed
    pace.closest('.field').hidden = timed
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
  repProgress.hidden = true
  demo.hidden = !exerciseId
  delete demo.dataset.playback
  for (const svg of demo.querySelectorAll('svg')) svg.toggleAttribute('hidden', svg.dataset.demo !== exerciseId)
  playbackButton.hidden = !demo.querySelector('svg:not([hidden]) .pose-start')
  playbackButton.textContent = '시범 반복 재생'
  action.textContent = label
  nextAction = callback
  title.focus()
}

function countdown(seconds, done, onTick) {
  const deadline = Date.now() + seconds * 1000
  clock.hidden = false
  function tick() {
    const remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000))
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
  showPhase(`${exercise.name} 시범`, `${exercise.cue} 준비 시간이 끝나면 시작해요.`, '운동 시작', showSet, row.exercise)
  countdown(prepSeconds, showSet)
}

function showSet() {
  const row = routine[exerciseIndex]
  const exercise = exercises[row.exercise]
  const timed = exercise.unit === '초'
  const pace = row.repSeconds ?? defaultRepSeconds
  let detail = `${row.target}회를 마친 뒤 세트 완료를 눌러 주세요.`
  if (timed) detail = `${row.target}초 동안 자세를 유지하세요.`
  else if (pace) detail = `목표 ${row.target}회 · 1회당 ${pace}초. 타이머가 끝나면 다음 단계로 넘어가요.`
  showPhase(exercise.name, detail, '세트 완료', finishSet)
  if (timed) {
    countdown(row.target, finishSet)
  } else if (pace) {
    repProgress.hidden = false
    countdown(row.target * pace, finishSet, (elapsed) => {
      const text = `진행 박자 ${Math.floor(elapsed / pace) + 1} / ${row.target}회`
      if (repProgress.textContent !== text) repProgress.textContent = text
    })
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
    showPhase('루틴 완료', '오늘 정한 운동을 모두 마쳤어요.', '운동 목록으로', closeSession)
    saveCompletedWorkout(routineName).catch(() => {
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
    nextExercise ? '다음 운동 전 휴식' : '세트 사이 휴식',
    `다음: ${nextName} ${set}세트`,
    '휴식 건너뛰기',
    advance
  )
  countdown(rest, advance)
}

function saveCompletedWorkout(name) {
  return accessStore('completed-workouts', { name, date: new Date().toISOString() })
}

async function renderRecords() {
  try {
    const entries = await accessStore('completed-workouts')
    recordsStatus.textContent = entries.length ? '' : '아직 완료한 운동이 없어요.'
    const formatter = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short' })
    recordList.replaceChildren(
      ...entries.reverse().map((entry) => {
        const item = document.createElement('li')
        item.className = 'routine-card'
        const name = document.createElement('strong')
        name.textContent = entry.name
        const time = document.createElement('time')
        time.dateTime = entry.date
        time.textContent = formatter.format(new Date(entry.date))
        item.append(name, time)
        return item
      })
    )
  } catch {
    recordsStatus.textContent = '운동 기록을 불러오지 못했어요.'
  }
}

function openSection(focus = true) {
  const section = sections.find((item) => `#${item.id}` === location.hash) || training
  clearInterval(timer)
  editor.hidden = true
  session.hidden = true
  navigation.hidden = false
  for (const item of sections) item.hidden = item !== section
  for (const link of navLinks) {
    if (link.hash === `#${section.id}`) link.setAttribute('aria-current', 'page')
    else link.removeAttribute('aria-current')
  }
  if (section === records) renderRecords()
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
    for (const row of entry.rows) addRow(row)
  } else {
    addRow()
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
  routineName = entry.name
  exerciseIndex = 0
  set = 1
  training.hidden = true
  navigation.hidden = true
  session.hidden = false
  endButton.hidden = false
  showDemo()
}

async function recordQuickWorkout(entry, button) {
  if (button.hasAttribute('aria-disabled')) return
  button.setAttribute('aria-disabled', 'true')
  try {
    await saveCompletedWorkout(entry.name)
    trainingStatus.textContent = `${entry.name} 완료를 기록했어요.`
    if (!records.hidden) renderRecords()
  } catch {
    trainingStatus.textContent = `${entry.name} 완료를 기록하지 못했어요.`
  } finally {
    button.removeAttribute('aria-disabled')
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
      remove.className = 'remove'
      remove.textContent = '삭제'
      remove.addEventListener('click', () => {
        pendingDeleteId = entry.id
        deleteName.textContent = entry.name
        deleteDialog.showModal()
      })
      actions.append(remove)
    } else {
      button.className = 'primary full-width'
    }
    card.append(heading, summary, actions)
    container.append(card)
  }
}

function refreshRoutines() {
  renderRoutines(routineList, true)
  renderRoutines(trainingList, false)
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
    await accessStore('saved-routines', undefined, id)
    savedRoutines = savedRoutines.filter((entry) => entry.id !== id)
    refreshRoutines()
    if (!library.hidden) document.querySelector('#library-title').focus()
    libraryStatus.textContent = '루틴을 삭제했어요.'
  } catch {
    libraryStatus.textContent = '루틴을 삭제하지 못했어요.'
  }
})

window.addEventListener('hashchange', () => openSection())
newButton.addEventListener('click', () => openEditor())
cancelButton.addEventListener('click', () => openSection())
nameInput.addEventListener('input', () => nameInput.setCustomValidity(''))
checkOnlyInput.addEventListener('change', updateExerciseSettings)
addButton.addEventListener('click', () => {
  saveStatus.textContent = ''
  addRow().focus()
})
form.addEventListener('input', () => {
  saveStatus.textContent = ''
})
playbackButton.addEventListener('click', () => {
  if (!demo.dataset.playback) {
    clearInterval(timer)
    clock.hidden = true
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
  const entry = { name, rows, checkOnly }
  if (editingId !== undefined) entry.id = editingId
  saveButton.disabled = true
  cancelButton.disabled = true
  try {
    const id = await accessStore('saved-routines', entry)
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
    savedRoutines = await accessStore('saved-routines')
    refreshRoutines()
    if (!savedRoutines.length) libraryStatus.textContent = '저장된 루틴이 없어요. 첫 루틴을 만들어 보세요.'
    newButton.disabled = false
  } catch {
    libraryStatus.textContent = '이 브라우저의 루틴 저장 공간을 열 수 없어요.'
    trainingStatus.textContent = libraryStatus.textContent
  }
}

openSection(false)
initialize()
