/* global Alpine */
/* exported closeModal, showError, showInfo, showModal */
const appFontFamilies = {
  pretendard: '"Pretendard Variable", Pretendard, "Noto Sans KR", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif',
  noto_sans_kr: '"Noto Sans KR", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif',
  nanum_square_round: '"NanumSquareRound", "Noto Sans KR", sans-serif',
  gowun_dodum: '"Gowun Dodum", "Noto Sans KR", sans-serif',
  gmarket_sans: '"GmarketSans", "Noto Sans KR", sans-serif',
  noto_serif_kr: '"Noto Serif KR", "AppleMyungjo", Batang, serif',
  gowun_batang: '"Gowun Batang", "Noto Serif KR", serif',
  hahmlet: '"Hahmlet", "Gowun Batang", serif',
}
const fontSources = {
  pretendard: 'https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable.min.css',
  noto_sans_kr: 'Noto+Sans+KR:wght@100..900',
  noto_serif_kr: 'Noto+Serif+KR:wght@100..900',
  gowun_dodum: 'Gowun+Dodum',
  gowun_batang: 'Gowun+Batang:wght@400;700',
  hahmlet: 'Hahmlet:wght@100..900',
}
const appearance = readAppearance()

function readAppearance() {
  const settings = { font: 'pretendard', mode: 'light', color: '#805c43' }
  try {
    const font = localStorage.getItem('font')
    const mode = localStorage.getItem('theme')
    const color = localStorage.getItem('themeColor')
    if (Object.hasOwn(appFontFamilies, font)) settings.font = font
    if (mode === 'light' || mode === 'dark') settings.mode = mode
    if (/^#[0-9a-f]{6}$/i.test(color)) settings.color = color
  } catch {
    // 저장소 접근이 제한된 브라우저에서는 기본 모양을 사용합니다.
  }
  return settings
}

function saveAppearance(key, value) {
  try {
    localStorage.setItem(key, value)
  } catch {
    // 저장할 수 없어도 현재 화면에는 적용됩니다.
  }
}

function applyFont(font) {
  const fontFamily = appFontFamilies[font] || appFontFamilies.pretendard
  const style = document.documentElement.style
  style.setProperty('--font-family', fontFamily)
  const source = fontSources[font]
  if (!source || document.getElementById('font-' + font)) return
  const link = document.createElement('link')
  link.id = 'font-' + font
  link.rel = 'stylesheet'
  link.href = font === 'pretendard' ? source : `https://fonts.googleapis.com/css2?family=${source}&display=swap`
  document.head.append(link)
}

function applyColor(color) {
  const root = document.documentElement
  root.toggleAttribute('data-custom-color', color.toLowerCase() !== '#805c43')
  root.style.setProperty('--accent', color)
}

function applyMode(mode) {
  document.documentElement.dataset.theme = mode
}

function applyFlatpickrTheme(mode) {
  if (!document.getElementById('calendar-picker')) return
  const link = document.getElementById('flatpickr-dark')
  if (mode !== 'dark') {
    link?.remove()
  } else if (!link) {
    const stylesheet = document.createElement('link')
    stylesheet.id = 'flatpickr-dark'
    stylesheet.rel = 'stylesheet'
    stylesheet.href = '/assets/vendor/flatpickr-4.6.13-dark.css'
    document.head.append(stylesheet)
  }
}

applyFont(appearance.font)
applyMode(appearance.mode)
applyColor(appearance.color)

document.addEventListener('alpine:init', () => {
  Alpine.store('snackbar', {
    visible: false,
    message: '',
    type: 'primary',
    queue: [],
    isShowing: false,
    async show(message, type, duration = 3000) {
      this.queue.push({ message, type, duration })
      if (this.isShowing) return

      this.isShowing = true
      while (this.queue.length > 0) {
        const next = this.queue.shift()
        // 모달 바깥의 요소는 비활성화되므로 안내도 열린 창 안에 표시한다.
        const dialog = document.querySelector('dialog[open]')
        if (dialog) {
          const notice = document.createElement('div')
          notice.className = 'snackbar ' + next.type
          notice.setAttribute('role', 'status')
          dialog.prepend(notice)
          notice.textContent = next.message
          setTimeout(() => notice.remove(), next.duration)
          dialog.addEventListener('close', () => notice.remove(), { once: true })
          continue
        }
        this.message = next.message
        this.type = next.type
        this.visible = true
        await new Promise((resolve) => setTimeout(resolve, next.duration))
        this.visible = false
        await new Promise((resolve) => setTimeout(resolve, 120))
      }
      this.isShowing = false
    },
  })

  Alpine.store('font', {
    value: appearance.font,
    set(font) {
      this.value = font
      applyFont(font)
      saveAppearance('font', font)
    },
  })

  Alpine.store('theme', {
    value: appearance.mode,
    color: appearance.color,
    init() {
      applyFlatpickrTheme(this.value)
    },
    set(mode) {
      this.value = mode
      applyMode(mode)
      applyFlatpickrTheme(mode)
      saveAppearance('theme', mode)
    },
    setColor(color) {
      this.color = color
      applyColor(color)
      saveAppearance('themeColor', color)
    },
    toggle() {
      this.set(this.value === 'dark' ? 'light' : 'dark')
    },
  })
})

// 폼을 저장하고 이동한 뒤 받은 안내를 스낵바로 보여 줍니다.
document.addEventListener('alpine:initialized', () => {
  const flash = document.querySelector('[data-deario-flash]')
  const authEmail = sessionStorage.getItem(AUTH_EMAIL_KEY)
  sessionStorage.removeItem(AUTH_EMAIL_KEY)
  if (!flash) return

  restoreAuthEmail(authEmail)

  showInfo(flash.textContent)
  flash.remove()
  const url = new URL(location.href)
  url.searchParams.delete('__flash')
  history.replaceState(history.state, '', url)
})

// 로그인이나 가입에 실패해 돌아왔을 때 입력한 이메일을 되살립니다.
const AUTH_EMAIL_KEY = 'deario_auth_email'
document.addEventListener('submit', (event) => {
  if (event.target.matches('[data-deario-auth-form]')) {
    sessionStorage.setItem(AUTH_EMAIL_KEY, event.target.elements.email.value)
  }
})
function restoreAuthEmail(email) {
  const form = document.querySelector('[data-deario-auth-form]')
  if (!form || !email) return
  form.elements.email.value = email
  form.elements.password.focus()
}

document.addEventListener('deario:error', (event) => showError(event.detail.message))
document.addEventListener('htmx:sendError', () => showError('서버에 연결하지 못했습니다.'))
document.addEventListener('htmx:responseError', () => showError('요청을 처리하지 못했습니다.'))

function showInfo(message, duration) {
  return Alpine.store('snackbar').show(message, 'primary', duration)
}

function showError(message, duration) {
  return Alpine.store('snackbar').show(message, 'error', duration)
}

document.addEventListener('click', (event) => {
  const trigger = event.target.closest('[data-ui]')
  if (!trigger || event.defaultPrevented) return
  const dialog = document.querySelector(trigger.dataset.ui)
  if (!(dialog instanceof HTMLDialogElement)) return
  event.preventDefault()
  if (dialog.open) dialog.close()
  else {
    dialog.setAttribute('closedby', 'any')
    dialog.showModal()
  }
})

function showModal(selector) {
  document.querySelector(selector)?.showModal()
}

function closeModal(selector) {
  document.querySelector(selector)?.close()
}
