import { defaultRepSeconds, describeTarget, exercises } from './workout-exercises.js'
import { prepSeconds } from './workout-session.js'
const presets = [
  {
    name: '전신 탄탄 A',
    description: '온몸을 고르게 · 주 3회, B와 번갈아',
    exercises: ['squat', 'push-up', 'dumbbell-row', 'glute-bridge', 'plank'],
  },
  {
    name: '전신 탄탄 B',
    description: '온몸을 고르게 · 주 3회, A와 번갈아',
    exercises: ['romanian-deadlift', 'shoulder-press', 'band-row', 'reverse-lunge', 'dead-bug'],
  },
  {
    name: '넓은 어깨',
    description: '어깨의 앞·옆·뒤를 함께',
    exercises: ['shoulder-press', 'lateral-raise', 'band-pull-apart', 'push-up'],
  },
  {
    name: '바쁜 날 7분',
    description: '큰 동작만 한 세트씩',
    exercises: ['squat', 'push-up', 'dumbbell-row', 'plank'],
    sets: 1,
  },
  {
    name: '자기 전 스트레칭',
    description: '온몸을 천천히 풀기',
    exercises: ['hamstring-stretch', 'lunge-stretch', 'figure-four-stretch', 'chest-stretch', 'child-pose'],
  },
]

const dialog = document.querySelector('#preset-dialog')
const listView = document.querySelector('#preset-list')
const items = document.querySelector('#preset-items')
const preview = document.querySelector('#preset-preview')
const previewName = document.querySelector('#preset-name')
const previewSummary = document.querySelector('#preset-summary')
const previewRows = document.querySelector('#preset-rows')

let selected = null
let selectedButton = null

function createRows(preset) {
  return preset.exercises.map((id) => {
    const { target, sets, rest, transitionRest } = exercises[id]
    return { exercise: id, sets: preset.sets ?? sets, target, rest, transitionRest, repSeconds: defaultRepSeconds }
  })
}

function estimateMinutes(rows) {
  const seconds = rows.reduce((total, row, index) => {
    const { unit, sided } = exercises[row.exercise]
    const setSeconds = row.target * (unit === '초' ? 1 : row.repSeconds) * (sided ? 2 : 1)
    const transition = index < rows.length - 1 ? row.transitionRest : 0
    return total + prepSeconds + row.sets * setSeconds + (row.sets - 1) * row.rest + transition
  }, 0)
  return Math.round(seconds / 60)
}

function describe(preset) {
  return `약 ${estimateMinutes(createRows(preset))}분 · 운동 ${preset.exercises.length}개`
}

function showList() {
  selected = null
  preview.hidden = true
  listView.hidden = false
  dialog.setAttribute('aria-labelledby', 'preset-title')
  selectedButton?.focus()
}

function showPreview(preset, button) {
  selected = preset
  selectedButton = button
  previewName.textContent = preset.name
  previewSummary.textContent = `${preset.description} · ${describe(preset)}`
  previewRows.replaceChildren()
  for (const row of createRows(preset)) {
    const name = document.createElement('dt')
    name.textContent = exercises[row.exercise].name
    const goal = document.createElement('dd')
    goal.textContent = `${row.sets}세트 × ${describeTarget(row)}`
    previewRows.append(name, goal)
  }
  listView.hidden = true
  preview.hidden = false
  dialog.setAttribute('aria-labelledby', 'preset-name')
  dialog.scrollTop = 0
  previewName.focus()
}

/**
 * 바로 쓰는 루틴의 목록과 미리보기를 연결합니다.
 * @param {(routine: { name: string, rows: object[] }) => void} onChoose 루틴을 고른 뒤 실행할 함수
 * @returns {void}
 */
export function setupPresets(onChoose) {
  for (const preset of presets) {
    const item = document.createElement('li')
    const button = document.createElement('button')
    button.type = 'button'
    const name = document.createElement('strong')
    name.textContent = preset.name
    const detail = document.createElement('span')
    detail.textContent = describe(preset)
    button.append(name, detail)
    button.addEventListener('click', () => showPreview(preset, button))
    item.append(button)
    items.append(item)
  }
  document.querySelector('#open-presets').addEventListener('click', () => {
    selectedButton = null
    showList()
    dialog.showModal()
  })
  document.querySelector('#preset-back').addEventListener('click', showList)
  document.querySelector('#preset-choose').addEventListener('click', () => {
    const { name } = selected
    const rows = createRows(selected)
    dialog.close()
    onChoose({ name, rows })
  })
  dialog.addEventListener('cancel', (event) => {
    if (preview.hidden || !event.cancelable) return
    event.preventDefault()
    showList()
  })
}
