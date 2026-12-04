const SpeechRecognition = globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition
const toggle = document.querySelector('#speech-toggle')
const status = document.querySelector('#speech-status')
const debugSpeech = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
const preferenceKey = 'workout-speech'
const listeningMessage = '듣는 중 · 정지 / 시작 / 다음 · 음성이 브라우저 서비스로 전송될 수 있어요.'
const errorMessages = {
  'not-allowed': '음성 제어를 쓰려면 마이크를 허용해 주세요.',
  'service-not-allowed': '이 브라우저에서 음성 인식 서비스를 사용할 수 없어요.',
  'audio-capture': '마이크 입력을 받을 수 없어요. 컴퓨터의 마이크 연결과 입력 설정을 확인해 주세요.',
  'language-not-supported': '이 브라우저에서는 한국어 음성 인식을 사용할 수 없어요.',
  'network': '음성 인식 서비스에 연결할 수 없어요. 인터넷 연결을 확인해 주세요.',
}
let enabled = false
let recognition = null
let restartTimer = null
let startTimer = null
let resumeOnVisible = false
let onCommand

function setEnabled(value) {
  enabled = value
  toggle.setAttribute('aria-pressed', String(value))
  try {
    localStorage.setItem(preferenceKey, value ? 'on' : 'off')
  } catch {
    // 저장소를 쓸 수 없어도 현재 페이지에서는 선택을 유지합니다.
  }
}

function stopListening(message = '') {
  clearTimeout(restartTimer)
  clearTimeout(startTimer)
  const current = recognition
  recognition = null
  delete toggle.dataset.listening
  status.textContent = message
  current?.abort()
}

function startListening() {
  if (!enabled || recognition || toggle.hidden || document.hidden) return
  let current
  let startedAt = 0
  let quickDisconnects = 0

  function start() {
    status.textContent = '마이크 연결 중 · 음성이 브라우저 서비스로 전송될 수 있어요.'
    startedAt = Date.now()
    startTimer = setTimeout(() => {
      if (recognition === current) {
        stopListening('음성 인식이 시작되지 않았어요. 마이크 권한과 인터넷 연결을 확인해 주세요.')
      }
    }, 10000)
    try {
      current.start()
    } catch {
      stopListening('음성 제어를 시작하지 못했어요. 타이머 버튼을 사용해 주세요.')
    }
  }

  try {
    current = new SpeechRecognition()
  } catch {
    status.textContent = '이 브라우저에서는 음성 제어를 시작할 수 없어요.'
    return
  }
  recognition = current
  current.lang = 'ko-KR'
  current.continuous = true
  current.interimResults = false
  current.onstart = () => {
    if (recognition !== current) return
    clearTimeout(startTimer)
    toggle.dataset.listening = ''
    status.textContent = listeningMessage
  }
  current.onresult = (event) => {
    if (recognition !== current || document.hidden) return
    for (let index = event.resultIndex; index < event.results.length; index += 1) {
      const result = event.results[index]
      if (!result.isFinal) continue
      const { transcript } = result[0]
      const command = transcript
        .trim()
        .replace(/[.!?。！？]+$/, '')
        .trimEnd()
      const matchedCommand = command === '정지' || command === '시작' || command === '다음' ? command : null
      if (debugSpeech) console.info('[workout:speech] result', { transcript, matchedCommand })
      if (matchedCommand) {
        if (status.textContent !== listeningMessage) status.textContent = listeningMessage
        onCommand(matchedCommand)
        if (recognition !== current) return
      } else {
        const message = '듣는 중 · 정지, 시작 또는 다음만 말해 주세요.'
        if (status.textContent !== message) status.textContent = message
      }
    }
  }
  current.onerror = (event) => {
    if (recognition !== current) return
    if (debugSpeech) console.info('[workout:speech] error', event.error)
    if (event.error === 'no-speech') return
    stopListening(errorMessages[event.error] ?? '음성 인식이 중단됐어요. 타이머 버튼을 사용해 주세요.')
  }
  current.onend = () => {
    if (recognition !== current || document.hidden) return
    clearTimeout(startTimer)
    delete toggle.dataset.listening
    quickDisconnects = Date.now() - startedAt < 2000 ? quickDisconnects + 1 : 0
    if (quickDisconnects >= 3) {
      stopListening('음성 인식 연결이 끊겼어요. 마이크 버튼을 눌러 다시 켤 수 있어요.')
      return
    }
    status.textContent = '음성 제어를 다시 연결하는 중이에요.'
    restartTimer = setTimeout(() => {
      if (recognition === current && !document.hidden) start()
    }, 600)
  }
  start()
}

/**
 * 운동 화면에서 음성 제어를 표시하거나 마이크를 끕니다.
 * @param {boolean} visible 운동 진행 여부
 */
export function setSpeechControlVisible(visible) {
  toggle.hidden = !visible || !globalThis.isSecureContext || !SpeechRecognition
  if (toggle.hidden) {
    resumeOnVisible = false
    stopListening()
  } else startListening()
}

/**
 * 마이크 버튼과 음성 명령을 연결합니다.
 * @param {(command: '정지' | '시작' | '다음') => void} handleCommand 인식된 운동 명령
 */
export function setupSpeech(handleCommand) {
  onCommand = handleCommand
  try {
    enabled = localStorage.getItem(preferenceKey) === 'on'
  } catch {
    enabled = false
  }
  toggle.setAttribute('aria-pressed', String(enabled))
  toggle.addEventListener('click', () => {
    if (toggle.hidden) return
    setEnabled(!enabled)
    if (enabled) startListening()
    else stopListening('음성 제어가 꺼졌어요.')
  })
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (!recognition) return
      resumeOnVisible = true
      stopListening('화면이 보이지 않아 듣기를 멈췄어요.')
    } else if (resumeOnVisible) {
      resumeOnVisible = false
      startListening()
    }
  })
  window.addEventListener('pagehide', () => {
    resumeOnVisible = false
    stopListening()
  })
}
