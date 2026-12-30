;(function () {
  const LOCK_AFTER_MS = 5000
  const RETRY_MS = 5000
  const HIDDEN_AT_KEY = 'deario_app_hidden_at'
  const LOCK_REQUESTED_KEY = 'deario_app_lock_requested'

  if (['/app-lock', '/sign-in'].includes(location.pathname)) {
    sessionStorage.removeItem(HIDDEN_AT_KEY)
    sessionStorage.removeItem(LOCK_REQUESTED_KEY)
    return
  }

  // 이전 설치본의 시작 주소(/)나 새 창에서는 다른 창의 잠금 해제를 이어받지 않는다.
  const started = sessionStorage.getItem('deario_app_started') === '1'
  if (!started && document.currentScript.dataset.unlocked === '1') {
    sessionStorage.setItem(LOCK_REQUESTED_KEY, '1')
  }
  sessionStorage.setItem('deario_app_started', '1')

  let hiddenAt = Number(sessionStorage.getItem(HIDDEN_AT_KEY))
  let blurred = false
  let lockInFlight = false
  let retryTimer

  function scheduleLock() {
    document.body?.classList.add('deario-privacy-mask')
    if (!hiddenAt) {
      hiddenAt = Date.now()
      sessionStorage.setItem(HIDDEN_AT_KEY, String(hiddenAt))
    }
  }

  function lockIfNeededOnReturn() {
    if (document.visibilityState !== 'visible' || lockInFlight) return

    const pending = sessionStorage.getItem(LOCK_REQUESTED_KEY) === '1'
    const expired = hiddenAt && Date.now() - hiddenAt >= LOCK_AFTER_MS
    hiddenAt = 0
    sessionStorage.removeItem(HIDDEN_AT_KEY)

    if (pending || expired) {
      document.body?.classList.add('deario-privacy-mask')
      requestLock()
      return
    }
    if (!blurred) document.body?.classList.remove('deario-privacy-mask')
  }

  async function requestLock() {
    clearTimeout(retryTimer)
    lockInFlight = true
    sessionStorage.setItem(LOCK_REQUESTED_KEY, '1')

    try {
      const response = await fetch('/api/app-lock/lock', {
        method: 'POST',
        credentials: 'same-origin',
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      })
      if (response.status === 401) {
        sessionStorage.removeItem(LOCK_REQUESTED_KEY)
        location.replace('/sign-in')
        return
      }
      const result = response.ok ? await response.json() : null
      if (result?.locked === true) {
        location.replace('/app-lock')
        return
      }
      // 서버가 잠금 비활성화를 확인한 경우에만 본문을 다시 표시한다.
      if (result?.locked === false) {
        sessionStorage.removeItem(LOCK_REQUESTED_KEY)
        lockInFlight = false
        lockIfNeededOnReturn()
        return
      }
    } catch {
      // 잠금 해제 세션이 남아 있으면 /app-lock도 본문으로 돌아가므로 POST를 재시도한다.
    }
    lockInFlight = false
    retryTimer = setTimeout(lockIfNeededOnReturn, RETRY_MS)
  }

  // 최근 앱 미리보기에 대비해 먼저 가리되, 포커스 이탈만으로는 잠금 시간을 재지 않는다.
  window.addEventListener('blur', () => {
    blurred = true
    document.body?.classList.add('deario-privacy-mask')
  })
  window.addEventListener('focus', () => {
    blurred = false
    lockIfNeededOnReturn()
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      scheduleLock()
      return
    }
    lockIfNeededOnReturn()
  })
  window.addEventListener('pagehide', scheduleLock)
  window.addEventListener('pageshow', lockIfNeededOnReturn)
  if (document.visibilityState === 'hidden') scheduleLock()

  // 새로고침 시 head에서 스크립트가 실행되어도 잠금 확인 전에 본문이 보이지 않도록 한다.
  if (hiddenAt || sessionStorage.getItem(LOCK_REQUESTED_KEY)) {
    document.documentElement.hidden = true
    document.addEventListener('DOMContentLoaded', () => {
      document.body.classList.add('deario-privacy-mask')
      document.documentElement.hidden = false
      lockIfNeededOnReturn()
    })
  }
})()
