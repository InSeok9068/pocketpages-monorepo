module.exports = function (api) {
  const appEnv = String(api.env('APP_ENV') || 'development').trim()
  const isDevelopment = appEnv === 'development'

  return {
    plugins: [
      'pocketpages-plugin-ejs',
      {
        fn: function () {
          return {
            name: 'workout-manifest',
            onRequest: function ({ request, response }) {
              // 정적 파일의 MIME 판정은 운영체제마다 다를 수 있다.
              if (/^\/assets\/manifest(?:\.[a-f0-9]{64})?\.webmanifest$/.test(request.url.pathname || '')) {
                response.header('Content-Type', 'application/manifest+json')
              }
            },
          }
        },
      },
    ],
    debug: isDevelopment,
  }
}
