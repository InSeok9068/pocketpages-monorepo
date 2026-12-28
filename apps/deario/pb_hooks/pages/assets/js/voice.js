/* global showInfo */
;(function () {
  const MAX_BYTES = 4 * 1024 * 1024
  const formats = ['audio/webm', 'audio/mp4', 'audio/ogg']
  let active

  document.addEventListener('click', (event) => {
    const button = event.target.closest?.('[data-deario-voice-toggle]')
    if (!button) return
    if (active) {
      if (active.button === button) active.stop?.()
      return
    }
    record(button)
  })

  document.addEventListener('htmx:beforeCleanupElement', (event) => {
    if (active && event.detail.elt === active.button) active.cancel()
  })
  window.addEventListener('pagehide', () => active?.cancel())

  async function record(button) {
    const main = button.closest('#diary-main')
    const date = main?.dataset.dearioDate
    const textarea = main?.querySelector("#diary textarea[name='content']")
    if (!date || !textarea) return
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      showInfo('이 환경에서는 녹음을 지원하지 않습니다.')
      return
    }

    const session = { button, cancel: finish }
    active = session
    button.setAttribute('aria-busy', 'true')
    let stream, recorder
    const chunks = []
    let size = 0

    function current() {
      return (
        active === session
        && main.isConnected
        && main.dataset.dearioDate === date
        && main.contains(button)
        && main.contains(textarea)
      )
    }

    function release() {
      stream?.getTracks().forEach((track) => track.stop())
      stream = null
    }

    function finish() {
      release()
      if (active !== session) return
      active = null
      if (recorder) recorder.onstop = recorder.ondataavailable = recorder.onerror = null
      setButtonRecording(button, false)
      button.removeAttribute('aria-busy')
    }

    try {
      const mimeType = formats.find((type) => MediaRecorder.isTypeSupported?.(type))
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      })
      if (!current()) return finish()
      recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream)
      recorder.ondataavailable = ({ data }) => {
        if (!data.size) return
        size += data.size
        if (size > MAX_BYTES) {
          finish()
          showInfo('녹음은 4MB까지 가능합니다. 더 짧게 녹음해 주세요.')
          return
        }
        chunks.push(data)
      }
      recorder.onerror = () => {
        finish()
        showInfo('녹음에 실패했습니다.')
      }
      recorder.onstop = async () => {
        release()
        session.stop = null
        setButtonRecording(button, false)
        try {
          if (!current()) return
          const type = (recorder.mimeType || chunks[0]?.type || mimeType || '').split(';')[0]
          if (!size || !formats.includes(type)) {
            showInfo('녹음 내용이 없거나 지원하지 않는 음성 형식입니다.')
            return
          }
          const { text } = await window.dearioPost(
            '/api/diary/transcribe',
            JSON.stringify({ mimeType: type, data: await toBase64(new Blob(chunks, { type })) }),
            { headers: { 'Content-Type': 'application/json' } }
          )
          if (!current()) return
          textarea.value += (textarea.value ? '\n' : '') + text
          textarea.dispatchEvent(new Event('input', { bubbles: true }))
        } catch {
          if (current()) showInfo('음성 인식에 실패했습니다.')
        } finally {
          finish()
        }
      }
      recorder.start(1000)
      session.stop = () => {
        session.stop = null
        try {
          recorder.stop()
          release()
        } catch {
          finish()
          showInfo('녹음을 종료하지 못했습니다.')
        }
      }
      setButtonRecording(button, true)
    } catch (err) {
      const notify = current()
      finish()
      if (notify)
        showInfo(err.name === 'NotAllowedError' ? '마이크 사용 권한을 허용해 주세요.' : '녹음을 시작하지 못했습니다.')
    }
  }

  function toBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result.split(',', 2)[1])
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(blob)
    })
  }

  function setButtonRecording(button, recording) {
    button.classList.toggle('primary', recording)
    button.setAttribute('aria-label', recording ? '녹음 중지' : '음성으로 입력')
  }
})()
