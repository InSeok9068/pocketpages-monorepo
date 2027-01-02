const SpeechRecognition = globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition
const toggle = document.querySelector('#speech-toggle')
const intro = document.querySelector('#speech-intro')
const nativePopover = typeof intro.showPopover === 'function'
const status = document.querySelector('#speech-status')

const preferenceKey = 'workout-speech'
const listeningMessage = '듣는 중 · 정지 / 시작 / 이전 / 다음 · 음성이 브라우저 서비스로 전송될 수 있어요.'
const commands = new Map()
const phrases = {
  정지: [
    '정지해',
    '정지해 줘',
    '정지요',
    '중지',
    '일시 정지',
    '일시 정지해',
    '멈춰',
    '멈춰 줘',
    '멈춤',
    '잠깐 멈춰',
    '점지',
    '일시 점지',
  ],
  시작: [
    '시작해',
    '시작해 줘',
    '시작요',
    '다시 시작',
    '다시 시작해',
    '재시작',
    '재개',
    '계속',
    '계속해',
    '계속하기',
    '계속해 줘',
    '시잠',
    '시잔',
    '다시 시잠',
    '다시 시잔',
  ],
  이전: ['이전으로', '이전으로 가', '이전 단계', '이전 단계로', '이전 단계로 가', '뒤로', '돌아가'],
  다음: ['다음으로', '다음으로 가', '다음 단계', '다음 단계로', '다음 단계로 가', '넘어가', '다움', '다움 단계'],
}

function commandKey(phrase) {
  return phrase
    .normalize()
    .replace(/\s+/g, '')
    .replace(/[,.!?…、。！？]+$/, '')
}

for (const [command, aliases] of Object.entries(phrases)) {
  for (const phrase of [command, ...aliases]) commands.set(commandKey(phrase), command)
}
const errorMessages = {
  'not-allowed': '음성 제어를 쓰려면 마이크를 허용해 주세요.',
  'service-not-allowed': '이 브라우저에서 음성 인식 서비스를 사용할 수 없어요.',
  'audio-capture': '마이크 입력을 받을 수 없어요.',
  'aborted': '마이크 연결이 중단됐어요.',
  'timeout': '음성 인식이 시작되지 않았어요.',
  'start-failed': '음성 제어를 시작하지 못했어요.',
  'end': '음성 인식 연결이 끊겼어요.',
  'language-not-supported': '이 브라우저에서는 한국어 음성 인식을 사용할 수 없어요.',
  'network': '음성 인식 서비스에 연결할 수 없어요. 인터넷 연결을 확인해 주세요.',
}
let enabled = false
let recognition = null
let restartTimer = null
let startTimer = null
const retryButton = document.querySelector('#speech-retry')
const diagnostics = document.querySelector('#speech-diagnostics')
const retryDelays = [600, 1000, 2000, 5000, 10000, 30000]
let failures = 0
let blocked = false
let lastError = ''
let lastTiming = ''
let onCommand

function introIsOpen() {
  return nativePopover ? intro.matches(':popover-open') : !intro.hidden
}

function syncIntroExpanded() {
  toggle.setAttribute('aria-expanded', String(introIsOpen()))
}

function setIntroOpen(open) {
  if (open === introIsOpen()) return
  if (nativePopover) {
    if (open) intro.showPopover({ source: toggle })
    else intro.hidePopover()
  } else {
    intro.hidden = !open
    syncIntroExpanded()
  }
}

function setEnabled(value) {
  enabled = value
  toggle.setAttribute('aria-pressed', String(value))
  try {
    localStorage.setItem(preferenceKey, value ? 'on' : 'off')
  } catch {
    // 저장소를 쓸 수 없어도 현재 페이지에서는 선택을 유지합니다.
  }
}

function showDiagnostics() {
  diagnostics.textContent = [lastError, lastTiming].filter(Boolean).join(' · ')
  diagnostics.hidden = !diagnostics.textContent
}

function disconnect() {
  clearTimeout(restartTimer)
  clearTimeout(startTimer)
  const current = recognition
  recognition = null
  delete toggle.dataset.listening
  delete toggle.dataset.retrying
  current?.abort()
}

function stopListening(message = '') {
  disconnect()
  retryButton.hidden = true
  status.classList.add('visually-hidden')
  status.textContent = message
}

function reconnect(reason) {
  disconnect()
  const normalEnd = reason === 'end' && failures === 0
  blocked = !['end', 'network', 'audio-capture', 'aborted', 'timeout', 'start-failed'].includes(reason)
  const delay = blocked ? undefined : retryDelays[failures++]
  if (!normalEnd) {
    lastError = `최근 중단: ${reason}`
    showDiagnostics()
    const message = errorMessages[reason] ?? '음성 인식이 중단됐어요.'
    const text = delay === undefined ? message : `${message} 자동으로 다시 연결하고 있어요.`
    if (status.textContent !== text) status.textContent = text
  }
  if (delay === undefined) {
    setIntroOpen(false)
    status.classList.remove('visually-hidden')
    retryButton.hidden = false
    return
  }
  if (!normalEnd) toggle.dataset.retrying = ''
  restartTimer = setTimeout(startListening, delay)
}

function startListening() {
  if (!enabled || recognition || blocked || toggle.hidden || document.hidden) return
  clearTimeout(restartTimer)
  if (!failures) stopListening('마이크 연결 중 · 음성이 브라우저 서비스로 전송될 수 있어요.')
  let current
  try {
    current = new SpeechRecognition()
  } catch {
    reconnect('unsupported')
    return
  }
  recognition = current
  current.lang = 'ko-KR'
  current.continuous = true
  current.interimResults = true
  let startedAt = null
  let speechAt = null
  const handled = new Set()
  current.onspeechstart = () => {
    speechAt = performance.now()
  }
  current.onstart = () => {
    if (recognition !== current) return
    clearTimeout(startTimer)
    startedAt = performance.now()
    delete toggle.dataset.retrying
    toggle.dataset.listening = ''
    if (status.textContent !== listeningMessage) status.textContent = listeningMessage
  }
  current.onresult = (event) => {
    if (recognition !== current || document.hidden) return
    for (const index of handled) {
      if (index >= event.results.length) handled.delete(index)
    }
    for (let index = event.resultIndex; index < event.results.length; index += 1) {
      const result = event.results[index]
      // 같은 인덱스의 중간 결과가 수정되거나 확정돼도 한 번만 실행합니다.
      if (handled.has(index)) {
        if (result.isFinal) handled.delete(index)
        continue
      }
      const matchedCommand = commands.get(commandKey(result[0].transcript))
      if (matchedCommand) {
        if (!result.isFinal) handled.add(index)
        failures = 0
        const elapsed = speechAt === null ? '' : ` ${Math.round(performance.now() - speechAt)}ms`
        lastTiming = `최근 인식: ${result.isFinal ? '최종' : '중간'}${elapsed}`
        speechAt = null
        showDiagnostics()
        if (status.textContent !== listeningMessage) status.textContent = listeningMessage
        onCommand(matchedCommand)
        if (recognition !== current) return
      } else if (result.isFinal) {
        speechAt = null
        const message = '듣는 중 · 정지, 시작, 이전 또는 다음만 말해 주세요.'
        if (status.textContent !== message) status.textContent = message
      }
    }
  }
  current.onerror = (event) => {
    if (recognition !== current || event.error === 'no-speech') return
    if (startedAt !== null && performance.now() - startedAt >= 10000) failures = 0
    reconnect(event.error)
  }
  current.onend = () => {
    if (recognition !== current || document.hidden) return
    recognition = null
    if (startedAt !== null && performance.now() - startedAt >= 10000) failures = 0
    reconnect('end')
  }
  startTimer = setTimeout(() => {
    if (recognition === current) reconnect('timeout')
  }, 10000)
  try {
    current.start()
  } catch (error) {
    if (recognition === current)
      reconnect(['NotAllowedError', 'SecurityError'].includes(error.name) ? 'not-allowed' : 'start-failed')
  }
}

function restartListening() {
  failures = 0
  blocked = false
  startListening()
}

/**
 * 운동 화면에서 음성 제어를 표시하거나 마이크를 끕니다.
 * @param {boolean} visible 운동 진행 여부
 */
export function setSpeechControlVisible(visible) {
  toggle.hidden = !visible || !globalThis.isSecureContext || !SpeechRecognition
  if (toggle.hidden) {
    setIntroOpen(false)
    stopListening()
  } else if (enabled && blocked) {
    status.textContent = '음성 제어를 다시 연결해 주세요.'
    status.classList.remove('visually-hidden')
    retryButton.hidden = false
  } else restartListening()
}

/**
 * 마이크 버튼과 음성 명령을 연결합니다.
 * @param {(command: '정지' | '시작' | '이전' | '다음') => void} handleCommand 인식된 운동 명령
 */
export function setupSpeech(handleCommand) {
  onCommand = handleCommand
  try {
    enabled = localStorage.getItem(preferenceKey) === 'on'
  } catch {
    // 저장소를 쓸 수 없으면 첫 사용으로 시작합니다.
  }
  if (nativePopover) {
    intro.hidden = false
    intro.addEventListener('toggle', syncIntroExpanded)
  } else {
    intro.removeAttribute('popover')
    document.addEventListener('click', (event) => {
      if (!intro.contains(event.target) && !toggle.contains(event.target)) setIntroOpen(false)
    })
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !introIsOpen()) return
      event.preventDefault()
      setIntroOpen(false)
      toggle.focus()
    })
  }
  syncIntroExpanded()
  toggle.setAttribute('aria-pressed', String(enabled))
  toggle.addEventListener('click', () => {
    if (toggle.hidden) return
    setEnabled(!enabled)
    setIntroOpen(enabled)
    if (enabled) restartListening()
    else stopListening('음성 제어가 꺼졌어요.')
  })
  toggle.addEventListener('contextmenu', (event) => {
    event.preventDefault()
    setIntroOpen(true)
  })
  retryButton.addEventListener('click', () => {
    toggle.focus()
    restartListening()
  })
  function restore() {
    if (enabled && !blocked && !recognition && !toggle.hidden && !document.hidden) restartListening()
  }
  function suspend() {
    setIntroOpen(false)
    if (enabled && !blocked) stopListening('화면이 보이지 않아 듣기를 멈췄어요.')
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) suspend()
    else restore()
  })
  window.addEventListener('online', restore)
  window.addEventListener('pagehide', suspend)
  window.addEventListener('pageshow', restore)
}
