const TOKEN_PATTERN = /^[0-9a-f]{64}$/

/**
 * 찾기용 값을 저장소 식별자로 바꿉니다.
 * @param {any} token 복구 키에서 만든 찾기용 값
 * @returns {string} 잘못된 값이면 빈 문자열
 */
function toVaultId(token) {
  const value = String(token || '')
  return TOKEN_PATTERN.test(value) ? $security.sha256(value) : ''
}

/**
 * 저장소의 백업을 최신순으로 조회합니다.
 * @param {any} app 조회에 사용할 앱 또는 트랜잭션
 * @param {string} vault 저장소 식별자
 * @returns {any[]}
 */
function findBackups(app, vault) {
  return app.findRecordsByFilter('backups', 'vault = {:vault}', '-created', 0, 0, { vault: vault })
}

module.exports = {
  findBackups,
  toVaultId,
}
