/**
 * manifest 응답의 MIME 타입을 지정하는 플러그인을 반환합니다.
 * @returns {{ name: string, onRequest: (context: { request: any, response: any }) => void }}
 */
function createManifestPlugin() {
  return {
    name: 'workout-manifest',
    onRequest: function ({ request, response }) {
      // 정적 파일의 MIME 판정은 운영체제마다 다를 수 있다.
      if (/^\/assets\/manifest(?:\.[a-f0-9]{64})?\.webmanifest$/.test(request.url.pathname || '')) {
        response.header('Content-Type', 'application/manifest+json')
      }
    },
  }
}

module.exports = { default: createManifestPlugin }
