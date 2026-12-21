import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import vm from 'node:vm'

const require = createRequire(new URL('../package.json', import.meta.url))
const hooks = fileURLToPath(new URL('../pb_hooks', import.meta.url))
function load(name) {
  const context = { module: { exports: {} }, require, __hooks: hooks }
  vm.runInNewContext(
    readFileSync(new URL('../pb_hooks/pages/_private/' + name + '.js', import.meta.url), 'utf8'),
    context
  )
  return context.module.exports
}
const data = load('book-recommendation-data')
const service = load('book-recommendation-service')
const suggestionModel = 'openai/gpt-5-mini'
const model = 'google/gemini-2.5-flash'
const record = (fields) => ({ get: (key) => fields[key] })
function candidate(id, extra = {}) {
  return {
    id,
    bookId: '',
    isbn13: '9788972754190',
    title: id,
    author: '저자',
    description: '도서 설명',
    className: '소설',
    pageCount: 0,
    coverUrl: '',
    href: 'https://data4library.kr/bookV?seq=1',
    source: 'discovery',
    ...extra,
  }
}

test('GPT-5 mini proposes titles through Gateway, discarding invented ISBNs, duplicates and invalid entries', () => {
  const ai = {
    vercelAiGatewayDecision: () => assert.fail('No decision call'),
    vercelAiGateway(request) {
      assert.equal(request.model, suggestionModel)
      assert.equal(request.reasoning_effort, 'minimal')
      assert.equal(request.tool_choice, 'required')
      assert.equal(request.tools.length, 1)
      assert.equal(request.tools[0].type, 'vercel:perplexity_search')
      assert.equal(request.tools[0].config.query, '추리소설 한국어판 도서 추천 제목 저자 출판사')
      assert.equal(request.tools[0].config.max_results, 8)
      assert.match(request.instructions, /10~12권/)
      assert.deepEqual(JSON.parse(request.input), { readerPreference: '추리소설' })
      return {
        ok: true,
        json: {
          suggestions: [
            null,
            { title: '책' },
            { title: '', author: '저자' },
            { title: '악의', author: '히가시노 게이고', isbn13: 'invented', href: 'javascript:alert(1)' },
            { title: '악의 ', author: '히가시노 게이고' },
            ...Array.from({ length: 12 }, (_, index) => ({ title: '책 ' + index, author: '저자' })),
          ],
        },
      }
    },
  }
  const suggestions = service.suggestBooks(ai, suggestionModel, '추리소설')
  assert.equal(suggestions.length, 12)
  assert.equal(suggestions[11].title, '책 10')
  assert.deepEqual({ ...suggestions[0] }, { title: '악의', author: '히가시노 게이고' })
  assert.throws(
    () => service.suggestBooks({ vercelAiGateway: () => ({ ok: false }) }, suggestionModel, 'test'),
    /suggestions failed/
  )
})

test('최종 추천 권수는 검색 후보를 제한하지 않고 원작 권수는 유지한다', () => {
  const preference = '시리즈 2권 제외하고 소설 다섯 권만 추천해 줘'
  const ai = {
    vercelAiGateway(request) {
      const input = JSON.parse(request.input)
      if (input.verifiedBooks) {
        assert.equal(input.readerPreference, preference)
        return { ok: true, json: { recommendations: [] } }
      }
      assert.equal(input.readerPreference, '시리즈 2권 제외하고 소설 추천해 줘')
      assert.ok(request.tools[0].config.query.startsWith(input.readerPreference))
      return { ok: true, json: { suggestions: [] } }
    },
  }
  service.suggestBooks(ai, suggestionModel, preference)
  service.recommendBooks(ai, model, preference, [candidate('book0')])
})

test('최종 추천과 장애 시 참고 후보 모두 최대 5권이며 더 적게 요청하면 그 권수를 지킨다', () => {
  const candidates = Array.from({ length: 12 }, (_, i) => candidate('book' + i))
  const recommendations = candidates.slice(0, 5).map(({ id }) => ({ id, reason: '추천 이유' }))
  const ai = { vercelAiGateway: () => ({ ok: true, json: { recommendations } }) }
  const failed = { vercelAiGateway: () => ({ ok: false }) }
  for (const [preference, limit] of [
    ['추리소설', 5],
    ['소설 5권 추천', 5],
    ['네 권만 골라 줘', 4],
    ['소설 2권만', 2],
  ]) {
    const result = service.recommendBooks(ai, model, preference, candidates)
    assert.equal(result.explanationAvailable, true)
    assert.equal(result.books.length, limit)
    assert.equal(service.recommendBooks(failed, model, preference, candidates).books.length, limit)
  }
})

test('추가 추천은 제목·저자만 AI에 알리고 앞서 표시한 ISBN과 다른 판본까지 제외한다', () => {
  const shown = [{ title: '고래', author: '천명관', isbn13: 'shown-isbn' }]
  const ai = {
    vercelAiGateway(request) {
      assert.deepEqual(JSON.parse(request.input).excludedBooks, [{ title: '고래', author: '천명관' }])
      assert.ok(!request.tools[0].config.query.includes('고래'))
      return { ok: true, json: { suggestions: [] } }
    },
  }
  service.suggestBooks(ai, suggestionModel, '한국 소설', shown)
  const books = data.buildCandidates(
    { books: [], excludedKeys: [] },
    [
      candidate('same', { isbn13: 'shown-isbn' }),
      candidate('edition', { title: '고래 (기념판)', author: '천명관' }),
      candidate('new', { title: '새 책', isbn13: 'new-isbn' }),
    ],
    shown
  )
  assert.deepEqual(
    Array.from(books, (book) => book.title),
    ['새 책']
  )
})

test('검색 장애만 도구 없이 한 번 대체하고 인증·잔액·호출 한도 오류는 재시도하지 않는다', () => {
  for (const statusCode of [503, 401, 402, 403, 429]) {
    const calls = []
    const ai = {
      vercelAiGateway(request) {
        calls.push(request)
        if (calls.length === 1) return { ok: false, statusCode }
        return { ok: true, json: { suggestions: [{ title: '고래', author: '천명관' }] } }
      },
    }
    if (statusCode === 503) {
      assert.equal(service.suggestBooks(ai, suggestionModel, '한국 소설')[0].title, '고래')
      assert.equal(calls.length, 2)
      assert.equal(calls[1].tools, undefined)
      assert.equal(calls[1].tool_choice, undefined)
      assert.equal(calls[1].timeoutSeconds, 10)
    } else {
      assert.throws(() => service.suggestBooks(ai, suggestionModel, '한국 소설'), /suggestions failed/)
      assert.equal(calls.length, 1)
    }
  }
})

test('Search verifies both title and author and a valid catalog ISBN, never a model-supplied ISBN', () => {
  const suggestion = { title: '악의', author: '히가시노 게이고', isbn13: 'invented' }
  const valid = {
    bookname: '악의 :장편소설',
    authors: '히가시노 게이고 [지음] ;양윤옥 옮김',
    isbn13: '9788972754190',
    description: '&lt;p&gt;추리 &amp; 모험&lt;/p&gt;',
    bookImageURL: 'javascript:bad',
    bookDtlUrl: 'javascript:bad',
  }
  const api = {
    searchBooks(_config, input) {
      assert.equal(input.title, '악의')
      return {
        docs: [
          { ...valid, authors: '다른 저자' },
          { ...valid, bookname: '다른 책' },
          { ...valid, isbn13: '9788972754191' },
          valid,
        ],
      }
    },
  }
  const book = data.findSuggestedBook(api, { apiKey: 'test', timeout: 4 }, suggestion)
  assert.equal(book.isbn13, '9788972754190')
  assert.equal(book.title, '악의')
  assert.equal(book.subtitle, '장편소설')
  assert.equal(book.author, '히가시노 게이고')
  assert.equal(book.description, '추리 & 모험')
  assert.equal(book.coverUrl, '')
  assert.ok(book.href.startsWith('https://search.naver.com/'))
  assert.equal(
    data.findSuggestedBook({ searchBooks: () => ({ docs: [{ ...valid, authors: '다른 저자' }] }) }, {}, suggestion),
    null
  )
})

test('동명 도서가 많으면 저자로 좁혀 특별판을 찾되 조회 기한을 지킨다', () => {
  const calls = []
  const api = {
    searchBooks(_config, input) {
      calls.push(input.author)
      assert.equal(input.title, '고래')
      if (!input.author) return { numFound: 934, docs: [] }
      return {
        docs: [{ bookname: '고래 (문학동네 30주년 기념 특별판)', authors: '천명관 지음', isbn13: '9788972754190' }],
      }
    },
  }
  const suggestion = { title: '고래', author: '천명관' }
  const config = { timeout: 4 }
  assert.equal(data.findSuggestedBook(api, config, suggestion).author, '천명관')
  assert.deepEqual(calls, [undefined, '천명관'])
  assert.throws(() => data.findSuggestedBook(api, config, suggestion, Date.now()), /deadline/)
  assert.equal(calls.length, 3)
})

test('중간 이니셜과 공저자는 허용하되 이름 일부, 역자, 다른 권은 일치하지 않는다', () => {
  function match(author, authors, bookname = '제목') {
    const docs = [{ bookname, authors, isbn13: '9788972754190' }]
    return data.findSuggestedBook({ searchBooks: () => ({ docs, numFound: 1 }) }, {}, { title: '제목', author })
  }
  assert.ok(match('로버트 B. 치알디니', '로버트 치알디니 지음'))
  assert.ok(match('한강', '다른 저자, 한강 지음 ; 김역자 옮김'))
  assert.equal(match('한강', '김한강'), null)
  assert.equal(match('한강', '김작가 지음 ; 한강 옮김'), null)
  assert.equal(match('한강', '한강', '제목 (2권)'), null)
  assert.equal(match('김초엽', '김초엽, 그린이: 최인호').author, '김초엽')
})

test('판본과 ISBN이 달라도 완독·중단 도서를 제외하고 소장 도서는 연결한다', () => {
  const shelf = data.loadShelfData(
    {
      findRecordsByFilter: () => ['queued', 'finished', 'dropped'].map((status) => record({ status, book_id: status })),
      findRecordsByIds: () => [
        record({ id: 'queued', title: '고래 (기념판)', author: '천명관' }),
        record({ id: 'finished', title: '설득의 심리학 (개정판)', author: '로버트 B. 치알디니' }),
        record({ id: 'dropped', title: '악의', author: '히가시노 게이고' }),
      ],
    },
    'me'
  )
  const books = data.buildCandidates(shelf, [
    candidate('a', { title: '고래', author: '천명관', isbn13: 'a' }),
    candidate('b', { title: '설득의 심리학', author: '로버트 치알디니', isbn13: 'b' }),
    candidate('c', { title: '악의 (특별판)', author: '히가시노 게이고', isbn13: 'c' }),
    candidate('d', { title: '고래 (개정판)', author: '천명관', isbn13: 'd' }),
  ])
  assert.deepEqual(
    Array.from(books, (book) => book.bookId),
    ['queued']
  )
})

test('Shelf metadata only excludes finished books and connects owned books without restricting discovery', () => {
  const db = {
    findRecordsByFilter(collection, filter, _sort, _limit, _offset, bindings) {
      assert.equal(collection, 'book_shelves')
      assert.equal(filter, 'user_id = {:userId}')
      assert.equal(bindings.userId, 'current-user')
      return [record({ book_id: 'owned', status: 'queued' }), record({ book_id: 'finished', status: 'finished' })]
    },
    findRecordsByIds(collection, ids) {
      assert.equal(collection, 'books')
      assert.deepEqual(Array.from(ids), ['owned', 'finished'])
      return [
        record({ id: 'owned', title: '읽을 책', author: '저자', isbn13: 'owned-isbn' }),
        record({ id: 'finished', title: '완독 책', author: '저자', isbn13: 'finished-isbn' }),
      ]
    },
  }
  const shelf = data.loadShelfData(db, 'current-user')
  const result = data.buildCandidates(shelf, [
    candidate('owned', { title: '읽을 책', isbn13: 'owned-isbn' }),
    candidate('finished', { title: '완독 책', isbn13: 'finished-isbn' }),
    candidate('another-edition', { title: '완독 책', isbn13: 'other-isbn' }),
    candidate('new', { title: '새 책', isbn13: 'new-isbn' }),
    candidate('new', { title: '새 책', isbn13: 'new-isbn' }),
  ])
  assert.deepEqual(
    Array.from(result, (book) => book.title),
    ['읽을 책', '새 책']
  )
  assert.equal(result[0].href, '/books/owned?from=/')
  assert.equal(result[0].source, 'shelf')
  assert.equal(result[1].source, 'discovery')
})

test('Gemini chooses and explains only verified IDs while canonical titles, ISBNs and URLs stay server-owned', () => {
  const candidates = [candidate('book0'), candidate('book1')]
  const result = service.recommendBooks(
    {
      vercelAiGatewayDecision: () => assert.fail('No decision call'),
      vercelAiGateway(request) {
        assert.equal(request.model, model)
        assert.equal(request.reasoning_effort, 'none')
        assert.equal(request.tools, undefined)
        assert.deepEqual(
          JSON.parse(request.input).verifiedBooks.map((book) => book.id),
          ['book0', 'book1']
        )
        return {
          ok: true,
          json: {
            recommendations: [{ id: 'book1', reason: '선택 이유', title: 'Invented title', href: 'javascript:bad' }],
          },
        }
      },
    },
    model,
    'test',
    candidates
  )
  assert.equal(result.books.length, 1)
  assert.equal(result.books[0].title, 'book1')
  assert.equal(result.books[0].href, candidates[1].href)
  assert.equal(result.books[0].reason, '선택 이유')
  assert.equal(result.explanationAvailable, true)
})

test('정확한 쪽수 제한과 단순 분량 선호를 구분한다', () => {
  assert.ok(service.requiresExactPages('2023년 이후 국내 출간된 250쪽 이하의 한국 장편소설만 추천해 줘.'))
  assert.ok(service.requiresExactPages('반드시 300 페이지 미만'))
  for (const preference of ['짧은 소설', '약 250쪽', '가급적 250쪽 이하', '250쪽 이하면 좋겠어요']) {
    assert.equal(service.requiresExactPages(preference), false)
  }
})

test('출간 연도 범위를 최종 AI와 장애 시 참고 후보 모두에 적용한다', () => {
  const candidates = ['', '2001', '2020', '2022', '2025'].map((publicationYear, index) =>
    candidate('book' + index, { publicationYear })
  )
  for (const [preference, years] of [
    ['2025년 이후 출간만', ['2025']],
    ['2020년부터 2022년까지 국내에 출간', ['2020', '2022']],
    ['2022년 출간작만', ['2022']],
    ['2020년 이전에 출판된 책', ['2001', '2020']],
    ['2022년에 출간된 책', ['2022']],
    ['2001년 이후의 역사를 다룬 소설', ['', '2001', '2020', '2022', '2025']],
  ]) {
    const ai = {
      vercelAiGateway(request) {
        assert.deepEqual(
          JSON.parse(request.input).verifiedBooks.map((book) => book.publicationYear),
          years
        )
        return { ok: false }
      },
    }
    const fallback = service.recommendBooks(ai, model, preference, candidates)
    assert.equal(fallback.explanationAvailable, false)
    assert.deepEqual(
      fallback.books.map((book) => book.publicationYear),
      years
    )
  }
  const ai = { vercelAiGateway: () => assert.fail('조건에 맞는 후보 없음') }
  assert.equal(service.recommendBooks(ai, model, '2026년 이후 출간', candidates).books.length, 0)
})

test('특정 내용이 없어야 한다면 소개에 실제로 있는 부정 근거만 허용하고 장애 시 임의로 채우지 않는다', () => {
  const preference = '살인 사건이 없는 일상 미스터리'
  const candidates = [
    candidate('book0', { description: '살인 사건이 없는 일상의 수수께끼' }),
    candidate('book1', { description: '부담 없는 가벼운 유머 미스터리' }),
    candidate('book2', { description: '여형사와 집사의 추리극' }),
  ]
  const recommendations = [
    { id: 'book0', reason: '추천', evidence: '살인 사건이 없는 일상' },
    { id: 'book1', reason: '분위기만 일치', evidence: '부담 없는 가벼운 유머 미스터리' },
    { id: 'book2', reason: '원문에 없는 근거', evidence: '살인 사건이 없는 일상' },
  ]
  const ai = { vercelAiGateway: () => ({ ok: true, json: { recommendations } }) }
  const result = service.recommendBooks(ai, model, preference, candidates)
  assert.deepEqual(
    Array.from(result.books, (book) => book.id),
    ['book0']
  )
  assert.equal(service.recommendBooks(ai, model, '부담 없는 미스터리', candidates).books.length, 3)
  const failed = service.recommendBooks({ vercelAiGateway: () => ({ ok: false }) }, model, preference, candidates)
  assert.equal(failed.books.length, 0)
})

test('Invalid final output falls back to verified suggestions, while an explicit empty selection is respected', () => {
  for (const result of [
    { ok: false },
    { ok: true, json: {} },
    { ok: true, json: { recommendations: [{ id: 'invented', reason: 'fake' }] } },
    {
      ok: true,
      json: {
        recommendations: [
          { id: 'book0', reason: 'a' },
          { id: 'book0', reason: 'b' },
        ],
      },
    },
  ]) {
    const fallback = service.recommendBooks({ vercelAiGateway: () => result }, model, 'test', [candidate('book0')])
    assert.equal(fallback.books[0].reason, '책 소개: 도서 설명')
    assert.equal(fallback.explanationAvailable, false)
  }
  assert.equal(
    service.recommendBooks({ vercelAiGateway: () => ({ ok: true, json: { recommendations: [] } }) }, model, 'test', [
      candidate('book0'),
    ]).books.length,
    0
  )
  assert.equal(
    service.recommendBooks({ vercelAiGateway: () => assert.fail('No call for empty input') }, model, 'test', []).books
      .length,
    0
  )
})
