import { defaultRepSeconds, describeRoutineDuration, describeTarget, exercises } from './workout-exercises.js'
const presets = [
  {
    name: '전신 A',
    description: '스쿼트·푸시업·로우 중심 · B와 번갈아 주 3회',
    exercises: ['squat', 'push-up', 'dumbbell-row', 'glute-bridge', 'plank'],
  },
  {
    name: '전신 B',
    description: '데드리프트·숄더프레스·랫풀다운 중심 · A와 번갈아 주 3회',
    exercises: ['romanian-deadlift', 'shoulder-press', 'band-lat-pulldown', 'reverse-lunge', 'dead-bug'],
  },
  {
    name: '보조 운동',
    description: '어깨·팔·코어 · 쉬는 날 가볍게',
    exercises: ['lateral-raise', 'band-pull-apart', 'dumbbell-curl', 'side-plank', 'band-knee-raise'],
  },
  {
    name: '미니멀 전신 7분',
    description: '핵심 4동작 1세트 · 시간 없는 날 A/B 대신',
    exercises: ['squat', 'push-up', 'dumbbell-row', 'plank'],
    sets: 1,
  },
  {
    name: '쿨다운 스트레칭',
    description: '하체·고관절·가슴 순서로 천천히',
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

function describe(preset) {
  return `${describeRoutineDuration(createRows(preset))} · 운동 ${preset.exercises.length}개`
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
