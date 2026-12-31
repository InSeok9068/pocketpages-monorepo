/* global htmx, marked, showError, showInfo */
;(function () {
  let displayedDiaryDate
  let swipeStart

  const entry = document.currentScript
  const assets = new Map()

  // 같은 기능을 연속으로 열면 요청을 공유하고, 실패한 파일만 다음에 재시도한다.
  window.dearioLoadAsset = function (url) {
    if (assets.has(url)) return assets.get(url)
    const loading = new Promise((resolve, reject) => {
      const css = url.endsWith('.css')
      const node = document.createElement(css ? 'link' : 'script')
      if (css) {
        node.rel = 'stylesheet'
        node.href = url
      } else {
        node.src = url
      }
      node.onload = () => resolve()
      node.onerror = () => {
        assets.delete(url)
        node.remove()
        reject(new Error('기능을 불러오지 못했습니다.'))
      }
      // 달력 기본 스타일보다 Deario의 화면별 스타일이 뒤에 오도록 한다.
      entry.before(node)
    })
    assets.set(url, loading)
    return loading
  }

  const DATA_DOT_CLASS = 'diary-data-dot'
  const AI_FEEDBACK_DIALOG = '#ai-feedback-dialog'

  document.addEventListener('submit', handleLogoutSubmit)
  document.addEventListener('submit', handleAiFeedbackSubmit)
  document.addEventListener('click', handleAiFeedbackDelete)

  document.addEventListener('htmx:beforeRequest', handleAiFeedbackStart)
  document.addEventListener('htmx:afterRequest', handleImageLoadFailure)
  document.addEventListener('htmx:afterOnLoad', handleHtmxAfterOnLoad)
  document.addEventListener('htmx:afterSwap', handleHtmxAfterSwap)
  document.addEventListener('htmx:afterSettle', handleDiaryDaySettled)
  document.addEventListener('DOMContentLoaded', () => {
    const main = document.getElementById('diary-main')
    if (!main) return
    displayedDiaryDate = main.dataset.dearioDate

    // 모바일 새로고침 직후 100dvh가 실제 보이는 영역보다 클 수 있다.
    const viewport = window.visualViewport
    if (!viewport) return
    function fitDiary() {
      if (viewport.scale !== 1 || isEditingText()) return
      // 키보드가 올라온 동안에는 입력창이 눌리지 않게 기존 높이를 유지한다.
      if (document.documentElement.clientHeight - viewport.height > 150) return
      const height = Math.min(viewport.height, window.innerHeight)
      if (height > 0) document.body.style.setProperty('--diary-visible-height', `${height}px`)
    }
    fitDiary()
    window.addEventListener('pageshow', fitDiary)
    window.addEventListener('resize', fitDiary)
    viewport.addEventListener('resize', fitDiary)
  })
  document.addEventListener('DOMContentLoaded', () => {
    const input = document.querySelector('[data-deario-diary-input]:enabled:not([readonly])')
    if (!input || document.activeElement !== document.body || location.hash) return

    // 첫 포커스만으로는 편집으로 보지 않아, 바로 날짜를 넘길 수 있다.
    input.focus({ preventScroll: true })
    if (document.activeElement !== input) return
    input.setSelectionRange(input.value.length, input.value.length)
    input.dataset.initialFocus = ''
    for (const event of ['click', 'keydown', 'input', 'blur']) {
      input.addEventListener(event, () => delete input.dataset.initialFocus, { once: true })
    }
  })
  document.addEventListener('DOMContentLoaded', initDialogLoading)

  function isEditingText() {
    return document.activeElement?.matches('textarea:not([data-initial-focus]), input, [contenteditable]')
  }

  // 저장이 끝난 뒤에만 로그아웃합니다.
  async function handleLogoutSubmit(event) {
    const form = event.target.closest?.('[data-deario-logout]')
    const editor = window.dearioEditor
    if (!form || !editor) return

    event.preventDefault()
    if (!(await editor.flush())) return
    if (editor.busy()) {
      showInfo('진행 중인 작업이 끝난 뒤 로그아웃해 주세요.')
      return
    }
    form.submit()
  }

  const dialogObserver = new MutationObserver((changes) => {
    for (const { target: dialog } of changes) {
      if (!dialog.open) continue
      const loader = dialog.querySelector('[data-deario-initial-load]')
      if (loader) htmx.trigger(loader, 'deario:dialog-open')
    }
  })

  function initDialogLoading() {
    dialogObserver.disconnect()
    for (const dialog of document.querySelectorAll('dialog[data-deario-load-on-open]')) {
      dialogObserver.observe(dialog, {
        attributes: true,
        attributeFilter: ['open'],
      })
    }
  }

  // 기다리는 동안 메뉴가 글을 가리지 않게 닫고, 무엇을 하는지 알려 줍니다.
  function handleAiFeedbackStart(event) {
    const { elt } = event.detail
    const menu = elt.closest?.('#ai-feedback')
    if (!menu) return

    if (elt.dataset.dearioAiWait) showInfo(elt.dataset.dearioAiWait, 5000)
  }

  function handleImageLoadFailure(event) {
    const source = htmxSourceElement(event)
    if (!source.matches?.('#diary-image-content[data-deario-initial-load]') || isHtmxSuccessful(event)) return

    source.querySelector('p').textContent = '이미지를 불러오지 못했습니다. 닫았다가 다시 열어 주세요.'
  }

  function handleHtmxAfterOnLoad(event) {
    if (!isHtmxSuccessful(event)) return

    if (htmxSourceElement(event).closest?.('[data-deario-after="ai-feedback:show"]')) {
      showAiFeedback()
    }
  }

  function handleDiaryDaySettled(event) {
    if (event.target.id !== 'diary-main') return

    const date = event.target.dataset.dearioDate
    const dateChanged = displayedDiaryDate && date && date !== displayedDiaryDate
    displayedDiaryDate = date
    if (dateChanged && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const chip = event.target.querySelector('[data-deario-date-chip]')
      chip?.animate?.(
        [{ backgroundColor: 'var(--primary-container)' }, { backgroundColor: getComputedStyle(chip).backgroundColor }],
        { duration: 320, easing: 'ease-out' }
      )
    }

    initDialogLoading()
    for (const id of ['calendar-dialog', 'diary-list-dialog', 'search-dialog']) {
      document.getElementById(id)?.close()
    }
  }

  function handleHtmxAfterSwap(event) {
    const target = event.detail.target
    if (target?.id === 'diary-main') return
    if (target?.id === 'diary-image-content' || target?.querySelector?.('#diary-image-content')) {
      syncDiaryImageState()
      const content = document.getElementById('diary-image-content')
      if (!content || content.hasAttribute('data-deario-initial-load')) return
      const dialog = content.closest('dialog')
      for (const control of dialog.querySelectorAll("#diary-image-file, #diary-image-form [type='submit']")) {
        control.disabled = false
      }
    }
  }

  function isHtmxSuccessful(event) {
    const { xhr, successful } = event.detail
    return successful && !xhr.getResponseHeader('HX-Redirect') && xhr.getResponseHeader('HX-Reswap') !== 'none'
  }

  function htmxSourceElement(event) {
    return event.detail.elt || event.detail.requestConfig?.elt || event.target
  }

  // 날짜 이동으로 메뉴가 교체되므로 미지원 브라우저에서만 문서에 위임한다.
  if (!('showPopover' in HTMLElement.prototype)) {
    function setMenuOpen(open) {
      document.getElementById('ai-feedback')?.toggleAttribute('data-open', open)
      document.getElementById('ai-feedback-action')?.setAttribute('aria-expanded', String(open))
    }
    document.addEventListener('click', (event) => {
      const trigger = event.target.closest('#ai-feedback-action')
      if (trigger) setMenuOpen(trigger.getAttribute('aria-expanded') !== 'true')
      else if (document.querySelector('#ai-feedback[data-open]')) setMenuOpen(false)
    })
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !document.querySelector('#ai-feedback[data-open]')) return
      setMenuOpen(false)
      document.getElementById('ai-feedback-action').focus()
    })
  } else if (!CSS.supports('position-area: top span-left')) {
    function positionMenu() {
      const menu = document.querySelector('#ai-feedback:popover-open')
      if (!menu) return
      const rect = document.getElementById('ai-feedback-action').getBoundingClientRect()
      menu.style.setProperty('--menu-right', document.documentElement.clientWidth - rect.right + 'px')
      menu.style.setProperty('--menu-bottom', window.innerHeight - rect.top + 'px')
    }
    document.addEventListener('toggle', positionMenu, true)
    window.addEventListener('resize', positionMenu)
    window.addEventListener('scroll', positionMenu)
  }

  async function showAiFeedback() {
    const mdEl = document.getElementById('ai-feedback-markdown')
    document.querySelector(AI_FEEDBACK_DIALOG)?.showModal()
    if (!mdEl?.textContent) return
    try {
      await window.dearioLoadAsset(entry.dataset.marked)
      if (mdEl.isConnected) mdEl.replaceChildren(renderFeedback(marked.lexer(mdEl.textContent)))
    } catch {
      // 서식 처리가 실패해도 서버가 이스케이프한 원문은 읽을 수 있다.
      if (mdEl.isConnected) mdEl.style.whiteSpace = 'pre-wrap'
    }
  }

  // AI 응답은 서식만 허용하고 HTML, 외부 링크와 이미지는 실행 가능한 DOM으로 만들지 않는다.
  function renderFeedback(tokens) {
    const tags = new Map([
      ['paragraph', 'p'],
      ['strong', 'strong'],
      ['em', 'em'],
      ['del', 'del'],
      ['br', 'br'],
      ['heading', 'h5'],
      ['blockquote', 'blockquote'],
      ['codespan', 'code'],
      ['code', 'pre'],
      ['list_item', 'li'],
    ])
    const result = document.createDocumentFragment()
    for (const token of tokens) {
      if (token.type === 'space') continue
      const tag = token.type === 'list' ? (token.ordered ? 'ol' : 'ul') : tags.get(token.type)
      const children = token.items || token.tokens
      const content = children ? renderFeedback(children) : token.text || token.raw
      if (!tag) {
        result.append(content)
        continue
      }
      const el = document.createElement(tag)
      if (tag !== 'br') el.append(content)
      result.append(el)
    }
    return result
  }

  async function handleAiFeedbackSubmit(event) {
    const form = event.target
    if (form.id !== 'ai-feedback-form') return
    event.preventDefault()

    const data = new FormData(form)
    const image = form.querySelector('#ai-image-result img')
    await runAiFeedbackAction(form, event.submitter, async () => {
      if (image) {
        const blob = await (await fetch(image.src)).blob()
        data.append('ai-image', blob, `diary.${blob.type.split('/')[1]}`)
      }
      return { url: form.action, data, hasData: true, message: '저장 되었습니다.' }
    })
  }

  async function handleAiFeedbackDelete(event) {
    const button = event.target.closest?.('[data-deario-ai-delete]')
    if (!button || !confirm('저장된 일기요정을 삭제할까요?')) return

    const data = new FormData()
    data.append('date', button.form.elements.date.value)
    await runAiFeedbackAction(button.form, button, async () => ({
      url: '/api/diary/ai-delete',
      data,
      hasData: false,
      message: '삭제되었습니다.',
    }))
  }

  async function runAiFeedbackAction(form, button, prepare) {
    if (form.hasAttribute('aria-busy')) return
    form.setAttribute('aria-busy', 'true')
    button.disabled = true
    try {
      // 방금 쓴 일기에 결과를 저장할 수 있도록 본문을 먼저 저장합니다.
      if (!(await window.dearioEditor.flush())) return
      const { url, data, hasData, message } = await prepare()
      await postForm(url, data)
      if (!form.isConnected) return
      setAiFeedbackDataState(hasData)
      if (!hasData) document.getElementById('ai-feedback-content').replaceChildren()
      document.querySelector(AI_FEEDBACK_DIALOG)?.close()
      showInfo(message)
    } catch (err) {
      showError(err.userMessage || '요청을 처리하지 못했습니다.')
    } finally {
      button.disabled = false
      form.removeAttribute('aria-busy')
    }
  }

  function setAiFeedbackDataState(hasData) {
    setDiaryDataDot('#ai-feedback-action', hasData)

    const deleteAction = document.getElementById('ai-feedback-delete-action')
    if (deleteAction) {
      deleteAction.hidden = !hasData
    }
  }

  function syncDiaryImageState() {
    const content = document.getElementById('diary-image-content')
    if (!content) return

    setDiaryDataDot('#diary-image-action', Boolean(content.querySelector('img')))
  }

  function setDiaryDataDot(selector, hasData) {
    const action = document.querySelector(selector)
    if (!action) return

    action.classList.toggle(DATA_DOT_CLASS, hasData)
  }

  // JSON API에 폼을 보내고, 로그인이나 잠금이 필요하면 해당 화면으로 옮깁니다.
  async function postForm(url, body, options) {
    const response = await fetch(url, { method: 'POST', body, ...options })
    const result = await response.json().catch(() => null)
    if (response.status === 401) location.assign('/sign-in')
    if (response.status === 423) location.assign('/app-lock')
    if (!response.ok || !result?.ok) {
      throw Object.assign(new Error(`요청 실패: ${response.status}`), { userMessage: result?.message })
    }
    return result
  }
  window.dearioPost = postForm

  // 글을 선택하거나 커서를 이동하는 동작은 날짜 전환으로 처리하지 않는다.
  document.addEventListener(
    'touchstart',
    (event) => {
      swipeStart = null
      if (event.touches.length !== 1 || !event.target.closest('#diary-editor')) return
      if (event.target.closest('input, button, a') || isEditingText()) return
      const inDiary = event.target.matches('[data-deario-diary-input]')
      if (event.target.matches('textarea') && !inDiary) return
      const touch = event.touches[0]
      swipeStart = { x: touch.clientX, y: touch.clientY, time: event.timeStamp, inDiary }
    },
    { passive: true }
  )
  document.addEventListener(
    'touchmove',
    (event) => {
      if (swipeStart?.inDiary && Math.abs(event.touches[0].clientY - swipeStart.y) > 24) swipeStart = null
    },
    { passive: true }
  )
  document.addEventListener('touchcancel', () => {
    swipeStart = null
  })
  document.addEventListener(
    'touchend',
    (event) => {
      const start = swipeStart
      swipeStart = null
      if (!start || event.timeStamp - start.time > 450) return
      const touch = event.changedTouches[0]
      const dx = touch.clientX - start.x
      const dy = Math.abs(touch.clientY - start.y)
      if (start.inDiary) {
        if (Math.abs(dx) < 90 || dy > 24 || isEditingText()) return
      } else if (Math.abs(dx) < 60 || Math.abs(dx) < dy * 2) return
      document.getElementById(dx < 0 ? 'next-day' : 'prev-day')?.click()
    },
    { passive: true }
  )
})()
