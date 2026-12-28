/* global showError */
;(function () {
  const { appId, userId } = document.currentScript.dataset
  window.OneSignalDeferred = window.OneSignalDeferred || []
  window.OneSignalDeferred.push(async (OneSignal) => {
    try {
      await OneSignal.init({ appId })
      await OneSignal.login(userId)
    } catch (err) {
      console.error(err)
    }
  })

  // 알림을 켤 때 이 기기의 권한을 바로 요청합니다.
  document.addEventListener('change', (event) => {
    const toggle = event.target.closest?.('[data-deario-push-toggle]')
    if (!toggle) return
    window.OneSignalDeferred.push(async (OneSignal) => {
      try {
        if (!toggle.checked) return await OneSignal.User.PushSubscription.optOut()
        await OneSignal.User.PushSubscription.optIn()
        if (!OneSignal.Notifications.permission) showError('브라우저 설정에서 알림을 허용해 주세요.')
      } catch (err) {
        console.error(err)
        showError('이 기기에서 알림을 켜지 못했습니다.')
      }
    })
  })
})()
