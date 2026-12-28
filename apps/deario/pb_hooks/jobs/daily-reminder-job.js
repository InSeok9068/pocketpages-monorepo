const { createOneSignalClient } = require('@pocketpages/onesignal')
const { dateutil } = require('@pocketpages/utils')

/**
 * 지금 시각에 알림을 받기로 한 사용자에게 일기 알림을 보냅니다.
 */
function run() {
  if (!String(process.env.ONESIGNAL_APPID || '').trim() || !String(process.env.ONESIGNAL_APIKEY || '').trim()) return

  const settings = $app.findRecordsByFilter(
    'user_settings',
    'push_enabled = true && push_time = {:now} && user_id.deario_enabled = true',
    '',
    0,
    0,
    {
      now: dateutil.formatDate(new Date(), 'HH:mm'),
    }
  )
  if (settings.length === 0) return

  const result = createOneSignalClient().createNotification({
    include_aliases: {
      external_id: settings.map(function (setting) {
        return String(setting.get('user_id'))
      }),
    },
    target_channel: 'push',
    headings: { en: '매일 알림' },
    contents: { en: '오늘 하루는 어땠나요?' },
  })

  if (!result.ok && !result.noSubscribedRecipients) {
    throw new Error('OneSignal 발송 실패: ' + result.statusCode + ' ' + result.errorMessage)
  }
  $app.logger().info('jobs/daily-reminder:sent', 'targetCount', settings.length)
}

module.exports = {
  run,
}
