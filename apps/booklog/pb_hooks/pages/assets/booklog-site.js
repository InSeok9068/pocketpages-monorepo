;(function () {
  function initSiteMenuFallback() {
    if ('popover' in window.HTMLElement.prototype) return

    var menu = document.getElementById('booklog-site-menu')
    var button = document.querySelector('button[popovertarget="booklog-site-menu"]')
    if (!menu || !button) return

    function setOpen(open) {
      menu.toggleAttribute('data-fallback-open', open)
      button.setAttribute('aria-expanded', String(open))
    }

    button.setAttribute('aria-controls', menu.id)
    setOpen(false)
    button.addEventListener('click', function () {
      setOpen(!menu.hasAttribute('data-fallback-open'))
    })
    document.addEventListener('click', function (event) {
      if (!button.contains(event.target) && !menu.contains(event.target)) setOpen(false)
    })
    document.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape' || event.defaultPrevented || !menu.hasAttribute('data-fallback-open')) return
      var restoreFocus = menu.contains(document.activeElement)
      setOpen(false)
      if (restoreFocus) button.focus()
    })
  }

  initSiteMenuFallback()

  document.querySelectorAll('[data-audio-recommendation]').forEach(function (button) {
    var form = button.form
    var voice = form.elements.voice
    var style = form.elements.style
    var status = form.querySelector('[role="status"]')
    var pending = null
    var fallback = '추천을 받지 못했습니다. 직접 선택해 주세요.'

    function clearRecommendation() {
      if (pending) pending.abort()
      status.textContent = ''
    }

    voice.addEventListener('input', clearRecommendation)
    style.addEventListener('input', clearRecommendation)
    form.closest('dialog').addEventListener('close', clearRecommendation)
    button.addEventListener('click', async function () {
      if (pending) return
      pending = new AbortController()
      button.disabled = true
      status.textContent = '책 소개와 분위기에 맞는 낭독을 고르고 있어요.'
      try {
        var response = await fetch('/api/books/audio-recommendation', {
          method: 'POST',
          body: new URLSearchParams({ bookId: form.elements.bookId.value, fileId: form.elements.fileId.value }),
          signal: pending.signal,
        })
        var result = await response.json()
        if (pending.signal.aborted) return
        if (!response.ok || !result.ok) {
          status.textContent = result.message || fallback
          return
        }
        if (
          !Array.from(voice.options).some((option) => option.value === result.voice)
          || !Array.from(style.options).some((option) => option.value === result.style)
        ) {
          status.textContent = fallback
          return
        }
        voice.value = result.voice
        style.value = result.style
        style.dispatchEvent(new Event('change'))
        status.textContent = result.reason
      } catch (_exception) {
        if (!pending.signal.aborted) status.textContent = fallback
      } finally {
        pending = null
        button.disabled = false
      }
    })
  })

  function syncBookLinks() {
    if (!['/library', '/reviews', '/highlights'].includes(window.location.pathname)) return

    var from = window.location.pathname + window.location.search

    document.querySelectorAll('a[data-book-detail]').forEach(function (link) {
      var url = new URL(link.href)
      url.searchParams.set('from', from)
      link.href = url.pathname + url.search + url.hash
    })
  }

  syncBookLinks()
  document.addEventListener('htmx:afterSettle', syncBookLinks)

  var review = document.querySelector('textarea[data-review-draft-key]')

  if (review) {
    var key = review.getAttribute('data-review-draft-key')
    var savedText = review.defaultValue.trim()

    try {
      var draft = JSON.parse(window.localStorage.getItem(key) || 'null')

      if (draft && draft.savedText === savedText && draft.text.trim() !== savedText) {
        review.value = draft.text
      } else {
        window.localStorage.removeItem(key)
      }
    } catch (exception) {}

    review.addEventListener('input', function () {
      try {
        if (review.value.trim() === savedText) {
          window.localStorage.removeItem(key)
        } else {
          window.localStorage.setItem(key, JSON.stringify({ savedText: savedText, text: review.value }))
        }
      } catch (exception) {}
    })
  }

  function revealBookSection() {
    var id = window.location.hash.slice(1)

    if (['book-review', 'book-highlights', 'book-audio'].indexOf(id) < 0 && !/^highlight-[a-z0-9]+$/.test(id)) return

    var target = document.getElementById(id)
    if (!target) return

    target.scrollIntoView({ block: 'start' })
    target.classList.add('booklog-linked-section')
    window.setTimeout(function () {
      target.classList.remove('booklog-linked-section')
    }, 1800)
  }

  window.addEventListener('hashchange', revealBookSection)
  revealBookSection()

  // HTMX는 실패한 응답을 화면에 넣지 않아, 안내가 없으면 눌러도 아무 일이 없거나 로딩 표시가 계속 돕니다.
  function clearRequestError(element) {
    var next = element.nextElementSibling

    if (next && next.classList.contains('booklog-request-error')) next.remove()
  }

  function showRequestError(element) {
    var notice = document.createElement('p')

    notice.className = 'booklog-request-error'
    notice.setAttribute('role', 'alert')
    notice.textContent = element.getAttribute('data-request-error')

    // 처음 열 때 불러오는 영역은 다시 시도할 버튼이 없으므로 로딩 표시를 안내로 바꿉니다.
    if (element.getAttribute('hx-trigger') === 'load') {
      element.replaceChildren(notice)
      return
    }

    clearRequestError(element)
    element.insertAdjacentElement('afterend', notice)
  }

  document.addEventListener('htmx:beforeRequest', function (event) {
    var element = event.detail.elt

    if (element && element.hasAttribute('data-request-error')) clearRequestError(element)
  })

  document.addEventListener('htmx:afterRequest', function (event) {
    var element = event.detail.elt

    if (!element || !element.hasAttribute('data-request-error') || event.detail.successful) return
    showRequestError(element)
  })
})()
