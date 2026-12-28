// 운영 환경에서만 예약 작업을 등록합니다. 사용자가 고른 시각에 맞추려고 매분 확인합니다.
if (String(process.env.APP_ENV || '').trim() === 'production') {
  cronAdd('deario-daily-reminder', '* * * * *', function () {
    try {
      require(__hooks + '/jobs/daily-reminder-job.js').run()
    } catch (exception) {
      $app
        .logger()
        .error(
          'jobs/daily-reminder:failed',
          'error',
          String(exception && exception.message ? exception.message : exception)
        )
    }
  })
}
