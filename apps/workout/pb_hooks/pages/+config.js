module.exports = function (api) {
  const appEnv = String(api.env('APP_ENV') || 'development').trim()
  const isDevelopment = appEnv === 'development'

  return {
    // 함수를 직접 넣으면 여러 JSVM이 동시에 공유해 요청이 깨지므로 경로 문자열로 등록한다.
    plugins: ['pocketpages-plugin-ejs', `${__hooks}/pages/_private/manifest-plugin.js`],
    debug: isDevelopment,
  }
}
