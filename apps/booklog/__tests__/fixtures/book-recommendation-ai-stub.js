/* global module */
module.exports = {
  createAiClient: function () {
    return {
      vercelAiGatewayDecision: function () {
        throw new Error('Recommendations must not call a decision model')
      },
      vercelAiGateway: function (request) {
        const input = JSON.parse(request.input)
        if (!input.verifiedBooks) {
          if (request.model !== 'openai/gpt-5-mini') throw new Error('Unexpected suggestion model')
          const shown = input.excludedBooks || []
          if (shown.length && input.readerPreference !== '짧고 몰입감 있는 소설') throw new Error('Changed preference')
          const indexes = shown.length === 0 ? [1, 2, 3] : shown.length === 3 ? [2, 4, 5, 6, 7, 8] : [1, 4, 9]
          return {
            ok: true,
            json: {
              suggestions: indexes.map(function (index) {
                return { title: '발견한 책 ' + index, author: '추천 저자 ' + index }
              }),
            },
          }
        }
        if (request.model !== 'google/gemini-2.5-flash') throw new Error('Unexpected explanation model')
        if (input.readerPreference === '최종 선정 실패') return { ok: false, statusCode: 503 }
        return {
          ok: true,
          json: {
            recommendations: input.verifiedBooks.map(function (book) {
              return { id: book.id, reason: '소개를 바탕으로 고른 책이에요. <script>window.injected = true</script>' }
            }),
          },
        }
      },
    }
  },
}
