/* global Alpine, htmx, showError, showInfo */
;(function () {
  const indicators = {
    saved: ['check', '저장됨'],
    dirty: ['edit', '변경 사항 저장'],
    saving: ['sync', '저장 중'],
    error: ['cloud_off', '저장 실패, 다시 시도'],
  }
  document.addEventListener('alpine:init', () => {
    Alpine.store('save', {
      status: 'saved',
      get icon() {
        return indicators[this.status][0]
      },
      get label() {
        return indicators[this.status][1]
      },
    })
  })

  const pending = new Set()
  let composing
  let saving
  let timer
  let saveDeadline

  function hasChanges() {
    return pending.size > 0 || Boolean(saving || composing)
  }

  async function save(form) {
    try {
      const result = await window.dearioPost(form.action, new FormData(form), {
        signal: AbortSignal.timeout(15000),
      })
      if (form.id === 'diary') {
        if (!result?.version) throw new Error('저장 버전 누락')
        form.elements.version.value = result.version
      }
      return true
    } catch (err) {
      const message = err.userMessage || '저장하지 못했습니다. 저장 아이콘을 눌러 다시 시도해 주세요.'
      showError(message + ' 저장 전 페이지를 닫으면 변경 내용이 사라질 수 있습니다.')
      return false
    }
  }

  async function drain() {
    const state = Alpine.store('save')
    // 전송 중 다시 편집한 폼은 새 버전을 받은 뒤 최신 내용으로 한 번 더 보낸다.
    while (pending.size) {
      const form = pending.values().next().value
      // 이전 요청이 끝나도 조합 중인 글은 화면이 숨겨질 때만 전송한다.
      if (composing?.form === form && !document.hidden) {
        state.status = 'dirty'
        return false
      }
      pending.delete(form)
      if (form.id === 'diary') {
        clearTimeout(timer)
        saveDeadline = undefined
      }
      state.status = 'saving'
      if (!(await save(form))) {
        pending.add(form)
        state.status = 'error'
        return false
      }
    }
    state.status = composing ? 'dirty' : 'saved'
    return !composing
  }

  function flush() {
    clearTimeout(timer)
    if (saving) return saving
    if (!pending.size) return Promise.resolve(!composing)
    saving = drain().finally(() => {
      saving = null
    })
    return saving
  }

  document.addEventListener('compositionstart', ({ target }) => {
    if (!target.matches?.('[data-deario-diary-input]')) return
    composing = target
  })

  function queueInput({ target }) {
    if (!target.matches?.('[data-deario-diary-input]')) return
    pending.add(target.form)
    Alpine.store('save').status = 'dirty'
    clearTimeout(timer)
    if (document.hidden) return flush()
    // 조합 중에도 첫 입력 기준 5초를 유지하고, 조합이 끝나야 저장한다.
    const now = performance.now()
    saveDeadline ??= now + 5000
    if (target !== composing) timer = setTimeout(flush, Math.max(0, Math.min(500, saveDeadline - now)))
  }

  document.addEventListener('input', queueInput)
  document.addEventListener('compositionend', (event) => {
    if (event.target !== composing) return
    composing = null
    queueInput(event)
  })

  function busy() {
    return document.querySelector(
      '#diary-main [aria-busy="true"], #diary-main :is([hx-post], .htmx-indicator).htmx-request'
    )
  }

  // 날짜 링크는 새 탭에서도 열리는 주소를 쓰고, 화면 안에서는 일기 조각만 받습니다.
  function partialUrl(url) {
    const { pathname, search } = new URL(url, location.href)
    return pathname === '/' ? `/xapi/diary/day${search}` : pathname
  }

  async function navigate(url, source) {
    const main = document.getElementById('diary-main')
    if (!(await flush()) || hasChanges() || !main.isConnected) return
    if (busy()) {
      showInfo('진행 중인 작업이 끝난 뒤 이동해 주세요.')
      return
    }
    if (source) {
      htmx.ajax('GET', partialUrl(url), { source, target: main, swap: 'outerHTML' }).catch(() => {
        showError('일기를 불러오지 못했습니다.')
      })
    } else {
      location.assign(url)
    }
  }

  document.addEventListener('click', (event) => {
    const button = event.target.closest?.('#diary-mood button')
    if (button) {
      const mood = button.form.elements.mood
      mood.value = mood.value === button.value ? '0' : button.value
      mood.dispatchEvent(new Event('input', { bubbles: true }))
      pending.add(button.form)
      flush()
      return
    }
    if (event.target.closest?.('[data-deario-save]')) return flush()
    if (
      event.defaultPrevented
      || event.button !== 0
      || event.ctrlKey
      || event.metaKey
      || event.shiftKey
      || event.altKey
    )
      return
    const link = event.target.closest?.('a[href]')
    if (!link || link.target || link.hasAttribute('download') || link.dataset.ui) return
    const partial = link.hasAttribute('data-deario-date-link')
    if (!partial && !hasChanges() && !busy()) return
    event.preventDefault()
    navigate(link.href, partial ? link : null)
  })

  // 날짜 요청을 보낸 뒤 응답이 오기 전에 입력을 시작한 경우도 보호한다.
  document.addEventListener('htmx:beforeSwap', (event) => {
    if (event.detail.target?.id !== 'diary-main' || (!hasChanges() && !busy())) return
    event.preventDefault()
    showInfo('현재 작업이 끝난 뒤 다시 이동해 주세요.')
  })
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) flush()
  })
  // 연결이 끊겨 저장하지 못한 글은 다시 연결되면 바로 저장합니다.
  window.addEventListener('online', flush)
  window.addEventListener('beforeunload', (event) => {
    if (!hasChanges() && !busy()) return
    event.preventDefault()
    event.returnValue = true
  })
  window.dearioEditor = { flush, hasChanges, navigate, busy }
})()
