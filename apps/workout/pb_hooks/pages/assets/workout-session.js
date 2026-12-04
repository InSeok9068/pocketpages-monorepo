import {
  allowScreenSleep,
  isVoiceOn,
  playCue,
  setVoiceOn,
  startDevice,
  stopDevice,
  stopVoice,
} from './workout-device.js'
import {
  defaultRepSeconds,
  describeTarget,
  exercises,
  formatElapsedDuration,
  getSetSideSeconds,
  prepSeconds,
} from './workout-exercises.js'
import { setSpeechControlVisible, setupSpeech } from './workout-speech.js'
import { addRecord } from './workout-store.js'
const actionDelay = 400
const session = document.querySelector('#session')
const progress = document.querySelector('#session-progress')
const title = document.querySelector('#phase-title')
const instruction = document.querySelector('#phase-instruction')
const elapsedLabel = document.querySelector('#session-elapsed')
const tips = document.querySelector('#phase-tips')
const focusLabel = document.querySelector('#tip-focus-label')
const focusTip = document.querySelector('#tip-focus')
const cautionTip = document.querySelector('#tip-caution')
const clock = document.querySelector('#session-clock')
const repProgress = document.querySelector('#rep-progress')
const demo = document.querySelector('#demo')
const timerBox = document.querySelector('#session-timer')
const timerToggle = document.querySelector('#timer-toggle')
const timerToggleLabel = timerToggle.firstElementChild
const ring = document.querySelector('#session-ring')
const sessionBar = document.querySelector('#session-bar span')
const nextPreview = document.querySelector('#session-next')
const playbackButton = document.querySelector('#demo-playback')
const pauseButton = document.querySelector('#pause-timer')
const action = document.querySelector('#phase-action')
const endButton = document.querySelector('#end-session')
const voiceButton = document.querySelector('#voice-toggle')
const endDialog = document.querySelector('#end-session-dialog')

let routine = []
let activeRoutine = null
let startedAt = 0
let exerciseIndex = 0
let set = 1
let timer = null
let tick = null
let deadline = 0
let pausedMs = null
let pausedByDialog = false
let actionTimer = null
let nextAction = null
let backWatcher = null
let onClose = null
let onSaved = null
let onSaveError = null

function showNextPreview() {
  const next = routine[exerciseIndex + 1]
  nextPreview.textContent = next
    ? `다음 운동 · ${exercises[next.exercise].name} ${next.sets}세트 × ${describeTarget(next)}`
    : '마지막 운동이에요'
  nextPreview.hidden = false
}

function showPhase(phase, heading, detail, label, callback, exerciseId) {
  resetTimer()
  session.dataset.phase = phase
  const totalSets = routine.reduce((total, row) => total + row.sets, 0)
  const doneSets = routine.slice(0, exerciseIndex).reduce((total, row) => total + row.sets, 0) + set - 1
  sessionBar.style.inlineSize = `${(doneSets / totalSets) * 100}%`
  nextPreview.hidden = true
  title.textContent = heading
  instruction.textContent = detail
  elapsedLabel.hidden = phase !== 'complete'
  progress.textContent =
    exerciseIndex < routine.length
      ? `운동 ${exerciseIndex + 1} / ${routine.length} · 세트 ${set} / ${routine[exerciseIndex].sets}`
      : ''
  tips.hidden = phase !== 'demo' && phase !== 'set'
  if (!tips.hidden) {
    const { focus, caution, group } = exercises[routine[exerciseIndex].exercise]
    focusLabel.textContent = group === '스트레칭' ? '부위' : '자극'
    focusTip.textContent = focus
    focusTip.parentElement.hidden = phase === 'set'
    cautionTip.textContent = caution
  }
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
  action.setAttribute('aria-disabled', 'true')
  clearTimeout(actionTimer)
  actionTimer = setTimeout(() => action.removeAttribute('aria-disabled'), actionDelay)
  title.focus()
  title.parentElement.scrollTop = 0
}

function countdown(seconds, done, onTick) {
  deadline = Date.now() + seconds * 1000
  timerBox.hidden = false
  timerToggle.hidden = session.dataset.phase === 'demo'
  pauseButton.hidden = false
  tick = () => {
    const remainingMs = Math.max(0, deadline - Date.now())
    const remaining = Math.ceil(remainingMs / 1000)
    ring.style.strokeDashoffset = 100 - remainingMs / seconds / 10
    const text = `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`
    if (clock.textContent !== text) clock.textContent = text
    if (remaining === 0) done()
    else onTick?.(seconds - remaining)
  }
  runTimer()
}

function runTimer() {
  timer = setInterval(tick, 200)
  tick()
}

function showPaused(paused) {
  session.toggleAttribute('data-paused', paused)
  const label = paused ? '계속' : '일시정지'
  pauseButton.textContent = label
  timerToggleLabel.textContent = label
  timerToggle.setAttribute('aria-label', `타이머 ${label}`)
}

function resetTimer() {
  clearInterval(timer)
  timer = null
  pausedMs = null
  pausedByDialog = false
  pauseButton.hidden = true
  showPaused(false)
}

function pauseTimer() {
  if (timer === null) return false
  clearInterval(timer)
  timer = null
  pausedMs = Math.max(0, deadline - Date.now())
  stopVoice()
  showPaused(true)
  return true
}

function resumeTimer() {
  if (pausedMs === null) return
  deadline = Date.now() + pausedMs
  pausedMs = null
  showPaused(false)
  runTimer()
}

function showDemo() {
  const row = routine[exerciseIndex]
  const exercise = exercises[row.exercise]
  showPhase(
    'demo',
    `${exercise.name} 시범`,
    `${exercise.cue} ${prepSeconds}초 후 자동 시작해요.`,
    '운동 시작',
    showSet,
    row.exercise
  )
  showNextPreview()
  countdown(prepSeconds, showSet)
  playCue('demo', row.exercise)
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
  const hold = exercise.hold ?? '자세를 유지하세요'
  if (timed) detail = exercise.sided ? `${goal}씩 ${hold}. 소리가 나면 반대쪽으로 바꾸세요.` : `${goal} 동안 ${hold}.`
  else if (pace)
    detail = exercise.sided
      ? `목표 ${goal}씩 · 1회당 ${pace}초. 소리가 나면 반대쪽으로 바꾸세요.`
      : `목표 ${goal} · 1회당 ${pace}초`
  showPhase('set', exercise.name, detail, '세트 완료', finishSet)
  showNextPreview()
  playCue('start')
  if (timed || pace) {
    const sideSeconds = getSetSideSeconds(row)
    repProgress.hidden = timed && !exercise.sided
    let side = 0
    countdown(sideSeconds * sides, finishSet, (elapsed) => {
      const currentSide = Math.floor(elapsed / sideSeconds)
      if (currentSide !== side) {
        side = currentSide
        playCue('switch')
      }
      const label = exercise.sided ? ['첫 번째 쪽', '반대쪽'][side] : '진행 박자'
      const rep = Math.floor((elapsed % sideSeconds) / pace) + 1
      const text = timed ? label : `${label} ${rep} / ${row.target}회`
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
    const completedAt = Date.now()
    const elapsedSeconds = Math.max(0, Math.floor((completedAt - startedAt) / 1000))
    elapsedLabel.textContent = `실제 소요 시간 ${formatElapsedDuration(elapsedSeconds)}`
    endButton.hidden = true
    setSpeechControlVisible(false)
    showPhase('complete', '루틴 완료', '오늘 정한 운동을 모두 마쳤어요.', '운동 목록으로', closeSession)
    playCue('complete')
    allowScreenSleep()
    addRecord(activeRoutine, elapsedSeconds, completedAt).then(onSaved, () => {
      if (nextAction === closeSession && !session.hidden)
        instruction.textContent = '운동을 마쳤지만 기록을 저장하지 못했어요.'
      onSaveError()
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
    `다음: ${nextName} ${set}번째 세트 · ${describeTarget(routine[exerciseIndex])}`,
    '휴식 건너뛰기',
    advance
  )
  countdown(rest, advance)
  playCue('rest')
}

function closeSession() {
  onClose()
}

/** 운동 완료 화면은 닫고, 진행 중인 운동은 종료 여부를 묻습니다. */
export function requestSessionClose() {
  if (session.hidden || endDialog.open) return
  if (session.dataset.phase === 'complete') {
    closeSession()
    return
  }
  endDialog.returnValue = ''
  pausedByDialog = pauseTimer() || pausedByDialog
  endDialog.showModal()
}

function watchBack() {
  if (backWatcher || !('CloseWatcher' in window)) return
  backWatcher = new CloseWatcher()
  backWatcher.onclose = () => {
    backWatcher = null
    requestSessionClose()
  }
}

/**
 * 루틴을 시범부터 진행합니다. 사용자 클릭 안에서 호출합니다.
 * @param {object} entry 진행할 루틴
 * @returns {void}
 */
export function startSession(entry) {
  startedAt = Date.now()
  routine = entry.rows
  activeRoutine = entry
  exerciseIndex = 0
  set = 1
  session.hidden = false
  endButton.hidden = false
  setSpeechControlVisible(true)
  voiceButton.hidden = !startDevice(routine.map((row) => row.exercise))
  watchBack()
  showDemo()
}

/**
 * 진행 중인 타이머와 기기 제어를 멈추고 운동 화면을 닫습니다.
 * @returns {void}
 */
export function stopSession() {
  setSpeechControlVisible(false)
  resetTimer()
  stopDevice()
  session.hidden = true
  endDialog.close()
  backWatcher?.destroy()
  backWatcher = null
}

/**
 * 운동 화면의 버튼과 종료 후 동작을 연결합니다.
 * @param {() => void} handleClose 완료하거나 종료했을 때 실행할 함수
 * @param {() => void} handleSaved 완료 기록을 저장했을 때 실행할 함수
 * @param {() => void} handleSaveError 완료 기록 저장에 실패했을 때 실행할 함수
 * @returns {void}
 */
export function setupSession(handleClose, handleSaved, handleSaveError) {
  onClose = handleClose
  onSaved = handleSaved
  onSaveError = handleSaveError
  playbackButton.addEventListener('click', () => {
    if (!demo.dataset.playback) {
      resetTimer()
      timerBox.hidden = true
      const exercise = exercises[routine[exerciseIndex].exercise]
      instruction.textContent = `${exercise.cue} 준비되면 운동 시작을 눌러 주세요.`
    }
    const pause = demo.dataset.playback === 'playing'
    demo.dataset.playback = pause ? 'paused' : 'playing'
    playbackButton.textContent = pause ? '시범 이어서 재생' : '시범 일시정지'
  })
  function performPhaseAction() {
    if (session.hidden || endDialog.open || action.hasAttribute('aria-disabled')) return
    nextAction?.()
  }
  action.addEventListener('click', performPhaseAction)
  for (const button of [pauseButton, timerToggle]) {
    button.addEventListener('click', () => {
      if (!pauseTimer()) resumeTimer()
    })
  }
  setupSpeech((command) => {
    if (session.hidden || endDialog.open || session.dataset.phase === 'complete') return
    if (command === '다음') {
      performPhaseAction()
    } else if (!timerToggle.hidden && !timerBox.hidden) {
      if (command === '정지') pauseTimer()
      else resumeTimer()
    }
  })
  endButton.addEventListener('click', requestSessionClose)
  voiceButton.setAttribute('aria-pressed', isVoiceOn())
  voiceButton.addEventListener('click', () => {
    setVoiceOn(!isVoiceOn())
    voiceButton.setAttribute('aria-pressed', isVoiceOn())
  })
  endDialog.addEventListener('close', () => {
    if (session.hidden || endDialog.open) return
    if (endDialog.returnValue === 'end') {
      closeSession()
      return
    }
    watchBack()
    if (pausedByDialog) resumeTimer()
    pausedByDialog = false
  })
}
