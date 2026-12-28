const COLLECTION = 'user_settings'
const DEFAULT_RANDOM_RANGE = 365

/**
 * 사용자 설정을 찾습니다. 없으면 저장하지 않은 기본 설정을 만듭니다.
 * @param {any} app PocketBase 앱 또는 트랜잭션
 * @param {string} userId 사용자 id
 * @returns {any} 사용자 설정 Record
 */
function loadSettings(app, userId) {
  const records = app.findRecordsByFilter(COLLECTION, 'user_id = {:userId}', '', 1, 0, { userId: userId })
  if (records[0]) return records[0]

  const settings = new Record(app.findCollectionByNameOrId(COLLECTION))
  settings.set('user_id', userId)
  settings.set('random_range', DEFAULT_RANDOM_RANGE)
  return settings
}

/**
 * 알림과 랜덤 기간을 저장합니다.
 * @param {any} app PocketBase 앱
 * @param {string} userId 사용자 id
 * @param {{ pushEnabled: boolean, pushTime: string, randomRange: number }} input 저장할 값
 */
function saveSettings(app, userId, input) {
  app.runInTransaction(function (txApp) {
    const settings = loadSettings(txApp, userId)
    settings.set('push_enabled', input.pushEnabled)
    settings.set('push_time', input.pushTime)
    settings.set('random_range', input.randomRange)
    txApp.save(settings)
  })
}

module.exports = {
  DEFAULT_RANDOM_RANGE,
  loadSettings,
  saveSettings,
}
