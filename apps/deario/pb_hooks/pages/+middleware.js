/**
 * API 경로 여부를 판단합니다.
 * @param {string} pathname 확인할 경로
 * @returns {boolean}
 */
function isApiPath(pathname) {
  return pathname.startsWith('/api/')
}

/**
 * xapi 경로 여부를 판단합니다.
 * @param {string} pathname 확인할 경로
 * @returns {boolean}
 */
function isXapiPath(pathname) {
  return pathname.startsWith('/xapi/')
}

/**
 * HTMX 요청 여부를 판단합니다.
 * @param {Pick<import('pocketpages').PagesRequest, 'header'>} request 요청 객체
 * @returns {boolean}
 */
function isHtmxRequest(request) {
  return String(request.header('HX-Request') || '').toLowerCase() === 'true'
}

/**
 * HTML 표시 문자열을 이스케이프합니다.
 * @param {string} value 표시할 문자열
 * @returns {string}
 */
function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * 오류 페이지 HTML을 반환합니다.
 * @param {string} title 제목
 * @param {string} message 안내 문구
 * @param {string} detail 상세 문구
 * @returns {string}
 */
function renderErrorPage(title, message, detail) {
  const detailHtml = detail
    ? '<pre style="margin-top:16px;white-space:pre-wrap;border-radius:8px;background:#fff7ed;padding:16px;color:#7c2d12;">'
      + escapeHtml(detail)
      + '</pre>'
    : ''

  return (
    '<!doctype html>'
    + '<html lang="ko">'
    + '<head>'
    + '<meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<title>'
    + escapeHtml(title)
    + '</title>'
    + '</head>'
    + '<body style="margin:0;min-height:100vh;background:#f8fafc;color:#0f172a;font-family:system-ui,-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;">'
    + '<main style="box-sizing:border-box;width:min(720px,100%);margin:0 auto;padding:48px 20px;">'
    + '<p style="margin:0 0 10px;font-size:12px;font-weight:700;letter-spacing:.12em;color:#64748b;text-transform:uppercase;">deario</p>'
    + '<h1 style="margin:0;font-size:28px;line-height:1.25;">'
    + escapeHtml(title)
    + '</h1>'
    + '<p style="margin:14px 0 0;font-size:16px;line-height:1.7;color:#475569;">'
    + escapeHtml(message)
    + '</p>'
    + '<p style="margin:24px 0 0;"><a href="/" style="color:#0f172a;font-weight:700;text-decoration:none;">홈으로 이동</a></p>'
    + detailHtml
    + '</main>'
    + '</body>'
    + '</html>'
  )
}

/**
 * 로그인하지 않아도 열 수 있는 경로인지 판단합니다.
 * @param {string} pathname 확인할 경로
 * @returns {boolean}
 */
function isPublicPath(pathname) {
  return (
    ['/privacy', '/sign-in', '/sign-up'].indexOf(pathname) !== -1
    || pathname.startsWith('/xapi/auth/')
    || pathname.startsWith('/assets/')
  )
}

// 앱이 잠겨 있어도 열 수 있는 주소입니다.
const UNLOCKED_PATHS = ['/app-lock', '/xapi/app-lock/unlock', '/api/app-lock/lock']

/** @type {PocketPagesNextMiddlewareFunc} */
module.exports = function ({ dbg, env, error, request, redirect, resolve, response }, next) {
  const pathname = String(request.url.pathname || '').replace(/(.)\/+$/, '$1')
  const appEnv = String(env('APP_ENV') || 'development').trim()
  const isDevelopment = appEnv === 'development'
  const fallbackMessage = '처리 중 문제가 발생했습니다. 잠시 후 다시 시도해 주세요.'

  try {
    // 일기 화면이 브라우저 캐시에 남지 않게 합니다.
    if (request.auth) response.header('Cache-Control', 'no-store')

    /** @type {{ status: number, message: string, redirectTo: string } | null} */
    let denied = null
    if (!isPublicPath(pathname)) {
      if (!request.auth) {
        denied = { status: 401, message: '로그인이 필요합니다.', redirectTo: '/sign-in' }
      } else if (request.auth.get('deario_enabled') !== true) {
        // 첫 화면은 승인 대기 안내를 보여 줍니다.
        if (pathname !== '/') denied = { status: 403, message: '관리자의 사용 승인이 필요합니다.', redirectTo: '/' }
      } else if (UNLOCKED_PATHS.indexOf(pathname) === -1 && resolve('app-lock-service').isLocked($app, request)) {
        denied = { status: 423, message: '앱이 잠겨 있습니다.', redirectTo: '/app-lock' }
      }
    }

    if (denied) {
      dbg('deario/access:denied', { pathname: pathname, status: denied.status, redirectTo: denied.redirectTo })
      if (isApiPath(pathname)) return response.json(denied.status, { ok: false, message: denied.message })
      if (isHtmxRequest(request)) return resolve('htmx-response').sendRedirect(response, denied.redirectTo)
      return redirect(denied.redirectTo, { status: 303 })
    }

    next()
  } catch (exception) {
    const errorMessage = String(exception && exception.message ? exception.message : exception)

    error('deario/global-error-boundary:caught', {
      pathname: pathname,
      method: String(request.method || ''),
      error: errorMessage,
    })

    if (isApiPath(pathname)) {
      return response.json(500, {
        ok: false,
        message: isDevelopment ? errorMessage : fallbackMessage,
      })
    }

    if (isXapiPath(pathname)) {
      if (isHtmxRequest(request)) {
        return resolve('htmx-response').sendError(response, fallbackMessage)
      }

      dbg('deario/global-error-boundary:redirect', {
        status: 303,
        redirectTo: '/',
        message: fallbackMessage,
      })
      return redirect('/', {
        status: 303,
        message: fallbackMessage,
      })
    }

    return response.html(
      500,
      renderErrorPage('페이지를 불러오지 못했습니다.', fallbackMessage, isDevelopment ? errorMessage : '')
    )
  }
}
