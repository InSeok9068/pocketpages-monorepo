const cues = { demo: [660], start: [880], rest: [440], switch: [880, 880], complete: [660, 880, 1100] }
const voiceNames = ['start', 'switch', 'rest', 'complete']
const voices = new Map()

let voiceOn
let voice = null
let voiceTurn = 0
let audio = null
let audioSession = 0
let wakeLock = null
let keepAwake = false

async function requestWakeLock() {
  if (!keepAwake || document.visibilityState !== 'visible' || !navigator.wakeLock) return
  try {
    const lock = await navigator.wakeLock.request('screen')
    if (!keepAwake || (wakeLock && !wakeLock.released)) await lock.release()
    else wakeLock = lock
  } catch {
    return
  }
}

async function loadVoice(name) {
  try {
    const response = await fetch(import.meta.resolve(`/assets/voice/${name}.mp3`))
    return await audio.decodeAudioData(await response.arrayBuffer())
  } catch {
    voices.delete(name)
    return null
  }
}

/**
 * 재생 중이거나 준비 중인 음성 안내를 멈춥니다.
 * @returns {void}
 */
export function stopVoice() {
  voiceTurn += 1
  voice?.stop()
  voice = null
}

async function playVoice(name, startAt) {
  stopVoice()
  const turn = voiceTurn
  const buffer = isVoiceOn() && (await voices.get(name))
  if (!buffer || turn !== voiceTurn) return
  voice = new AudioBufferSourceNode(audio, { buffer })
  voice.connect(audio.destination)
  voice.start(Math.max(startAt, audio.currentTime))
}

/**
 * 음성 안내를 켜 두었는지 확인합니다.
 * @returns {boolean}
 */
export function isVoiceOn() {
  if (voiceOn === undefined) {
    try {
      voiceOn = localStorage.getItem('workout-voice') !== 'off'
    } catch {
      voiceOn = true
    }
  }
  return voiceOn
}

/**
 * 음성 안내를 켜거나 끄고 선택을 기억합니다.
 * @param {boolean} on 켤지 여부
 * @returns {void}
 */
export function setVoiceOn(on) {
  voiceOn = on
  if (!on) stopVoice()
  try {
    localStorage.setItem('workout-voice', on ? 'on' : 'off')
  } catch {
    // 설정을 저장할 수 없어도 열린 앱에서는 선택을 유지합니다.
  }
}

/**
 * 화면을 켜 두고 소리를 준비합니다. 사용자 클릭 안에서 호출합니다.
 * @param {string[]} exerciseIds 이름을 음성으로 안내할 운동 id
 * @returns {boolean} 오디오 사용 여부
 */
export function startDevice(exerciseIds) {
  keepAwake = true
  requestWakeLock()
  try {
    if (!globalThis.AudioContext) return false
    audio ??= new AudioContext()
    audio.resume().catch(() => {})
  } catch {
    return false
  }
  for (const name of [...voiceNames, ...exerciseIds]) {
    if (!voices.has(name)) voices.set(name, loadVoice(name))
  }
  return true
}

/**
 * 화면이 다시 꺼질 수 있게 합니다.
 * @returns {void}
 */
export function allowScreenSleep() {
  keepAwake = false
  wakeLock?.release().catch(() => {})
  wakeLock = null
}

/**
 * 화면 유지와 소리를 모두 끝냅니다.
 * @returns {void}
 */
export function stopDevice() {
  allowScreenSleep()
  audioSession += 1
  stopVoice()
  audio?.suspend().catch(() => {})
}

/**
 * 단계 전환 소리를 재생하고 음성 안내가 있으면 이어서 재생합니다.
 * @param {'demo' | 'start' | 'rest' | 'switch' | 'complete'} name 전환할 단계
 * @param {string} [voiceName] 이어서 재생할 음성. 없으면 단계 이름과 같은 음성
 * @returns {Promise<void>}
 */
export async function playCue(name, voiceName = name) {
  if (!audio) return
  const startedIn = audioSession
  try {
    await audio.resume()
  } catch {
    return
  }
  if (startedIn !== audioSession) return
  playVoice(voiceName, audio.currentTime + cues[name].length * 0.2 + 0.05)
  cues[name].forEach((frequency, index) => {
    const startAt = audio.currentTime + index * 0.2
    const endAt = startAt + 0.18
    const tone = new OscillatorNode(audio, { frequency })
    const volume = new GainNode(audio, { gain: 0 })
    volume.gain.setValueAtTime(0, startAt)
    volume.gain.linearRampToValueAtTime(0.4, startAt + 0.01)
    volume.gain.setValueAtTime(0.4, endAt - 0.04)
    volume.gain.linearRampToValueAtTime(0, endAt)
    tone.connect(volume).connect(audio.destination)
    tone.start(startAt)
    tone.stop(endAt)
  })
}

document.addEventListener('visibilitychange', requestWakeLock)
