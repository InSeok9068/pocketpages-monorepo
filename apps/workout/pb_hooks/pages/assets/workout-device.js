const cues = { demo: [660], start: [880], rest: [440], switch: [880, 880], complete: [660, 880, 1100] }

let audio = null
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

/**
 * 화면을 켜 두고 소리를 준비합니다. 사용자 클릭 안에서 호출합니다.
 * @returns {void}
 */
export function startDevice() {
  keepAwake = true
  requestWakeLock()
  audio ??= new AudioContext()
  audio.resume().catch(() => {})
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
  audio?.suspend().catch(() => {})
}

/**
 * 단계 전환 소리를 재생합니다.
 * @param {'demo' | 'start' | 'rest' | 'switch' | 'complete'} name 전환할 단계
 * @returns {Promise<void>}
 */
export async function playCue(name) {
  if (!audio) return
  try {
    await audio.resume()
  } catch {
    return
  }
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
