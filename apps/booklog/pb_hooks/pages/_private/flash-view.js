/**
 * 플래시 문구가 성공 안내인지 판단합니다.
 * @param {string} message 플래시 문구
 * @returns {boolean} 성공 안내 여부
 */
function isSuccessFlash(message) {
  const text = String(message || '').trim()

  if (!text || /못했|실패|오류/.test(text)) {
    return false
  }

  return /((했|렸|되었)습니다|완료|되어 있습니다)(\.|$)/.test(text)
}

module.exports = {
  isSuccessFlash,
}
