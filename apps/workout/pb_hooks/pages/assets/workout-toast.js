const pageToast = document.querySelector('#toast')
const backupToast = document.querySelector('#backup-toast')
const backupDialog = document.querySelector('#backup-dialog')
let timeout

function clearToast() {
  clearTimeout(timeout)
  pageToast.textContent = ''
  backupToast.textContent = ''
}

backupDialog.addEventListener('close', clearToast)

/**
 * 현재 화면 위에 일시적인 처리 결과를 알립니다.
 * @param {string} message 안내 문구
 * @returns {void}
 */
export function showToast(message) {
  clearToast()
  const toast = backupDialog.open ? backupToast : pageToast
  toast.textContent = message
  timeout = setTimeout(clearToast, 4000)
}
