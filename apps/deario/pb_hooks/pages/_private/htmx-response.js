/**
 * 화면을 바꾸지 않고 오류 알림만 띄웁니다.
 * @param {{ header: (name: string, value: string) => any, html: (status: number, html: string) => any }} response 응답 객체
 * @param {string} message 오류 문구
 */
function sendError(response, message) {
  // 응답 헤더에는 ASCII만 쓸 수 있어 한글을 이스케이프합니다.
  const trigger = JSON.stringify({ 'deario:error': { message: message } }).replace(
    /[^\x20-\x7e]/g,
    function (character) {
      return '\\u' + ('0000' + character.charCodeAt(0).toString(16)).slice(-4)
    }
  )
  response.header('HX-Trigger', trigger)
  response.header('HX-Reswap', 'none')
  response.html(200, '')
}

/**
 * HTMX 요청을 보낸 화면 전체를 다른 주소로 옮깁니다.
 * @param {{ header: (name: string, value: string) => any, html: (status: number, html: string) => any }} response 응답 객체
 * @param {string} path 이동할 주소
 */
function sendRedirect(response, path) {
  response.header('HX-Redirect', path)
  response.html(200, '')
}

module.exports = {
  sendError,
  sendRedirect,
}
