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
import { parseRow } from './workout-backup.js'
import { activeDaysAtCompletion } from './workout-records.js'
import { setSpeechControlVisible, setupSpeech } from './workout-speech.js'
import { addRecord } from './workout-store.js'
import { showToast } from './workout-toast.js'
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
const sessionBar = document.querySelector('#session-bar')
const percentLabel = document.querySelector('#session-percent')
const summary = document.querySelector('#session-summary')
const weekLabel = document.querySelector('#session-week')
const nextPreview = document.querySelector('#session-next')
const playbackButton = document.querySelector('#demo-playback')
const pauseButton = document.querySelector('#pause-timer')
const action = document.querySelector('#phase-action')
const previousButton = document.querySelector('#previous-phase')
const endButton = document.querySelector('#end-session')
const voiceButton = document.querySelector('#voice-toggle')
const endDialog = document.querySelector('#end-session-dialog')
const skipButton = document.querySelector('#skip-exercise')
const dialogTitle = document.querySelector('#end-session-title')
const dialogDescription = document.querySelector('#end-session-description')
const confirmButton = endDialog.querySelector('[value="end"]')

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

const checkpointKey = 'workout-session-v1'
let restoring = null
let lastSavedAt = 0
let totalSets = 0
let doneSets = 0
let completedSets = []
// 같은 세트 수라도 시범, 휴식, 운동 중 어느 단계에서 건너뛰었는지는 다를 수 있습니다.
let skippedFrom = []

/** 중단된 운동을 지웁니다. */
export function discardSession() {
  try {
    localStorage.removeItem(checkpointKey)
  } catch {
    // 저장소가 차단돼도 운동은 진행할 수 있습니다.
  }
}

/**
 * 저장 당시와 운동 구성이 같은 경우에만 이어합니다.
 * @param {object[]} routines 현재 루틴 목록
 * @returns {object|null} 이어할 단계와 루틴
 */
export function readSession(routines) {
  try {
    const saved = JSON.parse(localStorage.getItem(checkpointKey))
    if (!saved) return null
    const entry = routines.find((item) => item.id === saved.id && !item.checkOnly)
    const row = entry?.rows[saved.exerciseIndex]
    const age = Date.now() - saved.savedAt
    if (
      row
      && Number.isInteger(saved.exerciseIndex)
      && JSON.stringify(entry.rows) === saved.rows
      && (saved.completedSets === undefined
        || (Array.isArray(saved.completedSets)
          && saved.completedSets.length === saved.exerciseIndex
          && saved.completedSets.every(
            (count, index) => Number.isInteger(count) && count >= 0 && count <= entry.rows[index].sets
          )))
      && Number.isInteger(saved.set)
      && saved.set >= 1
      && saved.set <= row.sets
      && ['demo', 'set', 'rest'].includes(saved.phase)
      && (saved.phase !== 'rest' || saved.exerciseIndex > 0 || saved.set > 1)
      && Number.isFinite(saved.elapsed)
      && saved.elapsed >= 0
      && Number.isFinite(saved.remaining)
      && saved.remaining >= 0
      && age >= 0
      && age < 12 * 60 * 60 * 1000
    )
      return { ...saved, entry }
  } catch {
    // 이전 버전의 손상된 상태는 복구하지 않습니다.
  }
  discardSession()
  return null
}

function saveSession() {
  if (session.hidden || !activeRoutine || session.dataset.phase === 'complete') return
  const now = Date.now()
  lastSavedAt = now
  try {
    localStorage.setItem(
      checkpointKey,
      JSON.stringify({
        id: activeRoutine.id,
        rows: JSON.stringify(routine),
        exerciseIndex,
        completedSets,
        skippedFrom,
        set,
        phase: session.dataset.phase,
        playback: Boolean(demo.dataset.playback),
        savedAt: now,
        elapsed: now - startedAt,
        remaining: pausedMs ?? (timer === null ? 0 : Math.max(0, deadline - now)),
      })
    )
  } catch {
    // 운동 기록은 별도의 IndexedDB에 저장합니다.
  }
}

function updateProgress(fraction = 0) {
  const percent = doneSets === totalSets ? 100 : Math.min(99, Math.floor(((doneSets + fraction) / totalSets) * 100))
  const text = doneSets === totalSets ? '100%' : `${totalSets - doneSets}세트 남음 · ${percent}%`
  if (percentLabel.textContent === text) return
  sessionBar.value = percent
  percentLabel.textContent = text
}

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
  previousButton.hidden = phase === 'complete' || (phase === 'demo' && exerciseIndex === 0)
  skipButton.hidden = phase === 'complete' || (phase === 'rest' && set === 1)
  const previousSets = completedSets.reduce((sum, count) => sum + count, 0)
  doneSets = previousSets + set - 1
  totalSets = routine.slice(exerciseIndex).reduce((sum, row) => sum + row.sets, previousSets)
  updateProgress()
  summary.hidden = phase !== 'complete'
  weekLabel.hidden = true
  nextPreview.hidden = true
  title.textContent = heading
  instruction.textContent = detail
  elapsedLabel.hidden = phase !== 'complete'
  progress.textContent =
    exerciseIndex < routine.length
      ? `운동 ${exerciseIndex + 1}/${routine.length} · 세트 ${set}/${routine[exerciseIndex].sets}`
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
  previousButton.disabled = true
  actionTimer = setTimeout(() => {
    action.removeAttribute('aria-disabled')
    previousButton.disabled = false
  }, actionDelay)
  title.focus()
  title.parentElement.scrollTop = 0
}

function countdown(seconds, done, onTick) {
  deadline = Date.now() + seconds * 1000
  timerBox.hidden = false
  timerToggle.hidden = session.dataset.phase === 'demo'
  pauseButton.hidden = false
  tick = () => {
    const remainingMs = pausedMs ?? Math.max(0, deadline - Date.now())
    if (session.dataset.phase === 'set') updateProgress(1 - remainingMs / (seconds * 1000))
    if (remainingMs > 0 && Date.now() - lastSavedAt >= 10000) saveSession()
    const remaining = Math.ceil(remainingMs / 1000)
    ring.style.strokeDashoffset = 100 - remainingMs / seconds / 10
    const text = `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`
    if (clock.textContent !== text) clock.textContent = text
    if (remaining === 0) done()
    else onTick?.(seconds - remaining)
  }
  if (restoring) {
    pausedMs = Math.max(1, Math.min(restoring.remaining, seconds * 1000))
    showPaused(true)
    tick()
  } else {
    runTimer()
  }
}

function runTimer() {
  timer = setInterval(tick, 200)
  saveSession()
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
  saveSession()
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
  if (restoring?.playback) {
    demo.dataset.playback = 'paused'
    playbackButton.textContent = '시범 이어서 재생'
    instruction.textContent = `${exercise.cue} 준비되면 운동 시작을 눌러 주세요.`
    saveSession()
  } else {
    countdown(prepSeconds, showSet)
    if (!restoring) playCue('demo', row.exercise)
  }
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
  if (!restoring) playCue('start')
  if (timed || pace) {
    const sideSeconds = getSetSideSeconds(row)
    repProgress.hidden = timed && !exercise.sided
    let side = 0
    countdown(sideSeconds * sides, finishSet, (elapsed) => {
      const currentSide = Math.floor(elapsed / sideSeconds)
      if (currentSide !== side) {
        side = currentSide
        if (!restoring) playCue('switch')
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
    saveSession()
  }
}

function previousPhase() {
  if (session.hidden || endDialog.open || previousButton.hidden || previousButton.disabled) return
  stopVoice()
  const phase = session.dataset.phase
  if (phase === 'set') {
    if (set === 1) return showDemo()
    if (routine[exerciseIndex].rest > 0) return showRest()
  }
  if (set > 1) {
    set -= 1
    return showSet()
  }

  const row = routine[exerciseIndex - 1]
  const count = completedSets.at(-1)
  if (phase === 'demo' && count === row.sets && (row.transitionRest ?? row.rest) > 0) return showRest()

  exerciseIndex -= 1
  completedSets.pop()
  const skippedPhase = skippedFrom.pop()
  set = Math.min(count + 1, row.sets)
  if (count < row.sets) {
    if (!count && skippedPhase !== 'set') return showDemo()
    if (count && skippedPhase === 'rest' && row.rest > 0) return showRest()
  }
  showSet()
}

function finishSet() {
  const row = routine[exerciseIndex]
  const nextExercise = set === row.sets
  if (!nextExercise) {
    set += 1
    showRest()
    return
  }
  advanceExercise(row.sets)
}

const pendingPrefix = 'workout-completion:'
const pending = new Map()
const pendingPanel = document.querySelector('#pending-completions')
const retryAll = document.querySelector('#retry-completions')
const retryCurrent = document.querySelector('#retry-completion')
let currentCompletion = null

function showPending() {
  const count = pending.size
  pendingPanel.hidden = !count
  pendingPanel.querySelector('p').textContent = count ? `아직 저장하지 못한 운동 기록이 ${count}개 있어요.` : ''
  retryAll.disabled = Array.from(pending.values()).some((item) => item.saving)
}

function loadPending() {
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(pendingPrefix)) continue
      try {
        const { id, name, rows, elapsedSeconds, completedAt } = JSON.parse(localStorage.getItem(key))
        if (
          key !== pendingPrefix + completedAt
          || !Number.isSafeInteger(completedAt)
          || !Number.isFinite(new Date(completedAt).getTime())
          || !Number.isSafeInteger(id)
          || id < 1
          || typeof name !== 'string'
          || !name.trim()
          || !Number.isSafeInteger(elapsedSeconds)
          || elapsedSeconds < 0
          || !Array.isArray(rows)
          || !rows.length
        )
          continue
        pending.set(completedAt, { id, name, rows: rows.map(parseRow), elapsedSeconds, completedAt })
      } catch {
        // 손상된 항목이 다른 완료 기록의 복구를 막지 않도록 합니다.
      }
    }
  } catch {
    // 임시 저장소가 차단되면 현재 화면에서만 재시도할 수 있습니다.
  }
  showPending()
}

function forgetCompletion(completedAt) {
  pending.delete(completedAt)
  try {
    localStorage.removeItem(pendingPrefix + completedAt)
  } catch {
    // 임시본이 남아도 재시도 시 저장된 기록을 중복 추가하지 않습니다.
  }
}

/** 백업 교체 전 데이터에 속하는 미저장 기록을 정리합니다. */
export function clearPendingCompletions() {
  for (const completedAt of pending.keys()) forgetCompletion(completedAt)
  showPending()
}

async function saveCompletion(item, retry) {
  if (!item || item.saving || !pending.has(item.completedAt)) return
  item.saving = true
  retryAll.disabled = true
  if (item === currentCompletion) retryCurrent.disabled = true
  const { completedAt, elapsedSeconds } = item
  try {
    await addRecord(item, elapsedSeconds, completedAt, retry)
  } catch {
    item.saving = false
    showPending()
    if (item === currentCompletion) {
      instruction.textContent = '운동을 마쳤지만 기록을 저장하지 못했어요.'
      retryCurrent.hidden = false
      retryCurrent.disabled = false
    }
    onSaveError()
    return
  }
  forgetCompletion(completedAt)
  showPending()
  if (item === currentCompletion) {
    discardSession()
    retryCurrent.hidden = true
    instruction.textContent = item.name
    weekLabel.textContent = `이번 주 ${activeDaysAtCompletion(completedAt)}일째 운동했어요.`
    weekLabel.hidden = false
    if (retry) action.focus()
  }
  onSaved()
  if (retry && !pending.size) showToast('운동 기록을 저장했어요.')
}

function advanceExercise(count) {
  const skipped = count < routine[exerciseIndex].sets
  skippedFrom.push(skipped ? session.dataset.phase : null)
  completedSets.push(count)
  exerciseIndex += 1
  set = 1
  if (exerciseIndex === routine.length) {
    const rows = routine.map((row, index) => ({ ...row, sets: completedSets[index] })).filter((row) => row.sets > 0)
    if (!rows.length) {
      closeSession()
      showToast('완료한 세트가 없어 기록하지 않았어요.')
      return
    }
    const completedAt = Date.now()
    const elapsedSeconds = Math.max(0, Math.floor((completedAt - startedAt) / 1000))
    elapsedLabel.textContent = `실제 소요 시간 ${formatElapsedDuration(elapsedSeconds)}`
    endButton.hidden = true
    setSpeechControlVisible(false)
    currentCompletion = { id: activeRoutine.id, name: activeRoutine.name, rows, elapsedSeconds, completedAt }
    pending.set(completedAt, currentCompletion)
    try {
      localStorage.setItem(pendingPrefix + completedAt, JSON.stringify(currentCompletion))
      discardSession()
    } catch {
      // 임시본을 쓸 수 없으면 기존 이어하기 지점을 저장 완료까지 유지합니다.
    }
    const partial = routine.some((row, index) => row.sets !== completedSets[index])
    showPhase('complete', partial ? '운동 완료' : '루틴 완료', activeRoutine.name, '운동 목록으로', closeSession)
    summary.textContent = `운동 ${rows.length}개 · 총 ${totalSets}세트`
    playCue('complete')
    allowScreenSleep()
    saveCompletion(currentCompletion, false)
    return
  }

  if (skipped) showDemo()
  else showRest()
}

function showRest() {
  const nextExercise = set === 1
  const row = routine[nextExercise ? exerciseIndex - 1 : exerciseIndex]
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
  if (!restoring) playCue('rest')
}

function closeSession() {
  currentCompletion = null
  retryCurrent.hidden = true
  activeRoutine = null
  discardSession()
  onClose()
}

/** 운동 완료 화면은 닫고, 진행 중인 운동은 종료 여부를 묻습니다. */
export function requestSessionClose() {
  if (session.hidden || endDialog.open) return
  if (session.dataset.phase === 'complete') {
    closeSession()
    return
  }
  askToEnd(false)
}

function askToEnd(skip) {
  const row = routine[exerciseIndex]
  dialogTitle.textContent = skip ? `${exercises[row.exercise].name} 건너뛸까요?` : '운동을 끝낼까요?'
  if (!skip) dialogDescription.textContent = '지금 끝내면 이번 운동은 기록되지 않아요.'
  else if (exerciseIndex === routine.length - 1) {
    dialogDescription.textContent = doneSets
      ? `마지막 운동이에요. 완료한 ${doneSets}세트만 기록하고 끝내요.`
      : '완료한 세트가 없어 기록 없이 운동을 끝내요.'
  } else {
    const next = exercises[routine[exerciseIndex + 1].exercise].name
    dialogDescription.textContent = `${set > 1 ? `완료한 ${set - 1}세트는 남겨요. ` : ''}남은 ${row.sets - set + 1}세트를 건너뛰고 ${next} 운동으로 넘어가요.`
  }
  confirmButton.value = skip ? 'skip' : 'end'
  confirmButton.textContent = skip ? '건너뛰기' : '끝내기'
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
 * 루틴을 시작하거나 저장된 단계에서 일시정지 상태로 복원합니다.
 * @param {object} entry 진행할 루틴
 * @param {object} [saved] 중단된 운동 상태
 * @returns {void}
 */
export function startSession(entry, saved) {
  restoring = saved
  startedAt = Date.now() - (saved?.elapsed ?? 0)
  routine = entry.rows
  activeRoutine = entry
  exerciseIndex = saved?.exerciseIndex ?? 0
  completedSets = saved?.completedSets ?? routine.slice(0, exerciseIndex).map((row) => row.sets)
  skippedFrom = completedSets.map((_, index) => saved?.skippedFrom?.[index] ?? null)
  set = saved?.set ?? 1
  session.hidden = false
  endButton.hidden = false
  setSpeechControlVisible(true)
  voiceButton.hidden = !startDevice(routine.map((row) => row.exercise))
  watchBack()
  if (saved?.phase === 'set') showSet()
  else if (saved?.phase === 'rest') showRest()
  else showDemo()
  restoring = null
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
  window.addEventListener('pagehide', saveSession)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) saveSession()
  })
  onClose = handleClose
  onSaved = handleSaved
  onSaveError = handleSaveError
  loadPending()
  retryCurrent.addEventListener('click', () => saveCompletion(currentCompletion, true))
  retryAll.addEventListener('click', async () => {
    for (const item of [...pending.values()]) await saveCompletion(item, true)
  })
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
    saveSession()
  })
  function performPhaseAction() {
    if (session.hidden || endDialog.open || action.hasAttribute('aria-disabled')) return
    nextAction?.()
  }
  action.addEventListener('click', performPhaseAction)
  previousButton.addEventListener('click', previousPhase)
  for (const button of [pauseButton, timerToggle]) {
    button.addEventListener('click', () => {
      if (!pauseTimer()) resumeTimer()
    })
  }
  setupSpeech((command) => {
    if (session.hidden || endDialog.open || session.dataset.phase === 'complete') return
    if (command === '이전') {
      previousPhase()
    } else if (command === '다음') {
      performPhaseAction()
    } else if (!pauseButton.hidden && !timerBox.hidden) {
      if (command === '정지') pauseTimer()
      else resumeTimer()
    }
  })
  skipButton.addEventListener('click', () => askToEnd(true))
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
    if (endDialog.returnValue === 'skip') {
      advanceExercise(set - 1)
      return
    }
    if (pausedByDialog) resumeTimer()
    pausedByDialog = false
  })
}
