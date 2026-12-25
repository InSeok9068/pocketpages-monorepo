import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import vm from 'node:vm'

const serviceRoot = fileURLToPath(new URL('../', import.meta.url))
const require = createRequire(new URL('../package.json', import.meta.url))
const testRequire = createRequire(import.meta.url)
globalThis.__hooks = serviceRoot + 'pb_hooks'

function createService(options = {}) {
  const context = { module: { exports: {} }, require, __hooks: serviceRoot + 'pb_hooks' }
  vm.runInNewContext(
    readFileSync(new URL('../pb_hooks/pages/_private/epub-book-metadata-service.js', import.meta.url), 'utf8'),
    context
  )
  const detailRequests = []
  const searchRequests = []
  const service = context.module.exports.create({
    data4libraryService: options.data4libraryService || {
      searchBooks(_config, query) {
        searchRequests.push(query)
        if (options.unavailable) throw new Error('context deadline exceeded')
        const docs = options.docs || []
        return { numFound: docs.length, docs, raw: {} }
      },
      getBookDetail(_config, input) {
        detailRequests.push(input.isbn13)
        if (options.unavailable) throw new Error('context deadline exceeded')
        return { book: null }
      },
    },
    toBytes() {},
    dbg() {},
    info() {},
    warn() {},
    apiKey: 'test',
  })
  return { service, detailRequests, searchRequests }
}

function parseOpf(service, metadataXml) {
  return service.parseEpubMetadata(
    service.parseXmlDocument(
      '<package version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf"><metadata>'
        + metadataXml
        + '</metadata></package>'
    )
  )
}

test('Plain OPF title, creator, publisher, language and a single identifier are read', () => {
  const { service } = createService()
  const metadata = parseOpf(
    service,
    '<dc:title>최강록의 요리 노트</dc:title><dc:creator>최강록</dc:creator><dc:publisher>출판사 클</dc:publisher>'
      + '<dc:language>ko</dc:language><dc:identifier>9791192512433</dc:identifier>'
  )
  assert.equal(metadata.title, '최강록의 요리 노트')
  assert.equal(metadata.author, '최강록')
  assert.equal(metadata.publisher, '출판사 클')
  assert.equal(metadata.languageCode, 'ko')
  assert.equal(metadata.isbn13, '9791192512433')
})

test('OPF values with attributes or repeated elements keep working', () => {
  const { service } = createService()
  const metadata = parseOpf(
    service,
    '<dc:title id="t">불편한 편의점</dc:title><dc:creator opf:role="aut">김호연</dc:creator>'
      + '<dc:language>ko</dc:language><dc:language>KO</dc:language>'
      + '<dc:identifier id="bookid">urn:uuid:29d919dd-24f5-4384-be78-b447c9dc299b</dc:identifier>'
      + '<dc:identifier opf:scheme="ISBN">979-11-6157-119-5</dc:identifier>'
  )
  assert.equal(metadata.title, '불편한 편의점')
  assert.equal(metadata.author, '김호연')
  assert.equal(metadata.languageCode, 'ko')
  assert.equal(metadata.isbn13, '9791161571195')
})

test('A translator creator is skipped when choosing the author', () => {
  const { service } = createService()
  const metadata = parseOpf(
    service,
    '<dc:title>코스모스</dc:title><dc:creator opf:role="trl">홍승수</dc:creator><dc:creator opf:role="aut">칼 세이건</dc:creator>'
  )
  assert.equal(metadata.author, '칼 세이건')
  const translatorOnly = parseOpf(service, '<dc:title>번역서</dc:title><dc:creator opf:role="trl">홍승수</dc:creator>')
  assert.equal(translatorOnly.author, '')
})

test('Primary author names drop role labels found in real EPUB creators', () => {
  const { service } = createService()
  const cases = {
    '하시구치 유키오 저 / 구수진 역': '하시구치 유키오',
    '지은이 | 이시한 지음': '이시한',
    '게일 가젤 지음│손현선 옮김': '게일 가젤',
    '데일 카네기 지음 | 임상훈 옮김': '데일 카네기',
    '김호연': '김호연',
    '알랭 드 보통': '알랭 드 보통',
    '데이비드 A. 케슬러': '데이비드 A. 케슬러',
    '폴커 키츠, 마누엘 투쉬': '폴커 키츠, 마누엘 투쉬',
  }
  for (const [input, expected] of Object.entries(cases)) {
    assert.equal(service.extractPrimaryAuthorName(input), expected, input)
  }
})

test('ISBN candidates with a wrong check digit or placeholder digits are ignored', () => {
  const { service, detailRequests } = createService()
  const metadata = parseOpf(
    service,
    '<dc:title>체크섬</dc:title><dc:identifier opf:scheme="ISBN">979-11-6157-119-6</dc:identifier>'
      + '<dc:identifier opf:scheme="ISBN">000-00-000-0000-0 (00000)</dc:identifier>'
  )
  assert.equal(metadata.isbn13, '')
  const entries = {
    'OPS/copyright.xhtml': new TextEncoder().encode(
      '<html><body><p>종이책 ISBN 979-11-6157-118-9 03810</p><p>전자책 ISBN 979-11-6157-119-5 05810</p></body></html>'
    ),
  }
  service.resolveBookLookup(
    metadata,
    entries,
    [{ id: 'c', href: 'copyright.xhtml', mediaType: 'application/xhtml+xml' }],
    'OPS/book.opf',
    Object.keys(entries),
    'book.epub'
  )
  assert.deepEqual(detailRequests, ['9791161571195'])
})

function lookupWithIsbnPage(service, isbns) {
  const metadata = parseOpf(service, '<dc:title>광고가 많은 책</dc:title><dc:creator>저자</dc:creator>')
  const entries = {
    'OPS/copyright.xhtml': new TextEncoder().encode(
      '<html><body>'
        + isbns
          .map(function (isbn) {
            return '<p>ISBN ' + isbn + '</p>'
          })
          .join('')
        + '</body></html>'
    ),
  }
  return service.resolveBookLookup(
    metadata,
    entries,
    [{ id: 'c', href: 'copyright.xhtml', mediaType: 'application/xhtml+xml' }],
    'OPS/book.opf',
    Object.keys(entries),
    'book.epub'
  )
}

const MANY_ISBNS = [
  '9788960001008',
  '9788960001015',
  '9788960001022',
  '9788960001039',
  '9788960001046',
  '9788960001053',
  '9788960001060',
]

test('Only the first five ISBN candidates are looked up', () => {
  const { service, detailRequests } = createService()
  lookupWithIsbnPage(service, MANY_ISBNS)
  assert.equal(detailRequests.length, 5)
})

test('Once the book API times out, remaining ISBN lookups and title searches are skipped', () => {
  const { service, detailRequests, searchRequests } = createService({ unavailable: true })
  const lookup = lookupWithIsbnPage(service, MANY_ISBNS)
  assert.equal(detailRequests.length, 1, 'one timeout is enough to stop waiting on the API')
  assert.equal(searchRequests.length, 0)
  assert.equal(lookup.detailResult, null)
  assert.equal(service.loadBookDetailByIsbn13('9788960001008'), null)
  assert.equal(detailRequests.length, 1)
})

test('A data4library network error never carries the API key', () => {
  const context = {
    module: { exports: {} },
    require: (name) => (name === 'pocketpages' ? { globalApi: { dbg() {} } } : require(name)),
    $http: {
      send(options) {
        throw new Error('Get "' + options.url + '": context deadline exceeded')
      },
    },
  }
  vm.runInNewContext(
    readFileSync(new URL('../pb_hooks/pages/_private/data4library-service.js', import.meta.url), 'utf8'),
    context
  )
  assert.throws(
    () => context.module.exports.searchBooks({ apiKey: 'SECRET-KEY/1' }, { keyword: '책' }),
    (error) => /요청에 실패했습니다/.test(error.message) && !/SECRET-KEY/.test(error.message)
  )
})

test('A data4library error sent with status 200 is a failure, not an empty result', () => {
  const context = {
    module: { exports: {} },
    require: (name) => (name === 'pocketpages' ? { globalApi: { dbg() {} } } : require(name)),
    $http: {
      send() {
        return { statusCode: 200, json: { response: { error: 'SECRET-KEY/1 일일 호출 한도를 초과했습니다.' } } }
      },
    },
  }
  vm.runInNewContext(
    readFileSync(new URL('../pb_hooks/pages/_private/data4library-service.js', import.meta.url), 'utf8'),
    context
  )
  assert.throws(
    () => context.module.exports.getHotTrendBooks({ apiKey: 'SECRET-KEY/1' }, { searchDt: '2026-10-21' }),
    (error) => /API 오류: \[REDACTED\] 일일 호출 한도/.test(error.message) && !/SECRET-KEY/.test(error.message)
  )
})

test('An ISBN the book API does not know is an empty detail, so the remaining ISBNs and the title search still run', () => {
  const requestedPaths = []
  const context = {
    module: { exports: {} },
    require: (name) => (name === 'pocketpages' ? { globalApi: { dbg() {} } } : require(name)),
    $http: {
      send(options) {
        requestedPaths.push(new URL(options.url).pathname.split('/').pop())
        const response = options.url.includes('/srchDtlList')
          ? { errCode: 'isbnMpngErr', error: 'ISBN에 해당하는 도서가 없습니다.' }
          : { numFound: 1, docs: [{ doc: { bookname: '광고가 많은 책', authors: '저자', isbn13: '9788960001008' } }] }
        return { statusCode: 200, json: { response } }
      },
    },
  }
  vm.runInNewContext(
    readFileSync(new URL('../pb_hooks/pages/_private/data4library-service.js', import.meta.url), 'utf8'),
    context
  )
  const { service } = createService({ data4libraryService: context.module.exports })
  const result = lookupWithIsbnPage(service, ['979-11-6157-118-8', '979-11-6157-119-5'])
  assert.deepEqual(requestedPaths, ['srchDtlList', 'srchDtlList', 'srchBooks'])
  assert.equal(result.selectedDoc.isbn13, '9788960001008')
})

function lookupWithRightsPage(service, creator, rightsText, title = '데일 카네기 자기관리론') {
  const entries = { 'OPS/rights.xhtml': new TextEncoder().encode('<html><body>' + rightsText + '</body></html>') }
  return service.resolveBookLookup(
    parseOpf(service, '<dc:title>' + title + '</dc:title><dc:creator>' + creator + '</dc:creator>'),
    entries,
    [{ id: 'c', href: 'rights.xhtml', mediaType: 'application/xhtml+xml' }],
    'OPS/book.opf',
    Object.keys(entries),
    'book.epub'
  )
}

test('The edition by the same translator and publisher wins over one that lists only the author', () => {
  const plain = {
    bookname: '데일 카네기 자기관리론',
    authors: '데일 카네기',
    publisher: '도훈출판사',
    isbn13: '9791185254548',
  }
  const wanted = {
    bookname: '데일 카네기 자기관리론 ',
    authors: '데일 카네기 지음 ;임상훈 옮김',
    publisher: '현대지성',
    isbn13: '9791191280333',
  }
  const englishNotice = '<p>No part may be reproduced without permission in writing from the publisher.</p>'
  for (const [creator, rights, score] of [
    ['데일 카네기 지음 | 임상훈 옮김', '<p>펴낸곳 (주)현대지성</p><p>출판등록 제406호</p>' + englishNotice, 240],
    ['데일 카네기', '<p>펴낸곳 | (주)현대지성</p><p>출판등록 | 제406호</p>', 215],
    ['데일 카네기', '<p>옮긴이 · 임상훈</p><p>펴낸이 · 박명곤</p>', 220],
    ['데일 카네기 저 / 임상훈 역', englishNotice, 220],
  ]) {
    const { service } = createService({ docs: [plain, wanted] })
    const result = lookupWithRightsPage(service, creator, rights)
    assert.equal(result.selectedDoc.isbn13, wanted.isbn13, creator + ' ' + rights)
    assert.equal(result.matchedScore, score, creator + ' ' + rights)
  }
})

test('A subtitle or author role in the catalog does not lose to a rarely borrowed bare entry', () => {
  const pick = (title, creator, rights, docs) => {
    const { service } = createService({ docs })
    return lookupWithRightsPage(service, creator, rights, title).selectedDoc.isbn13
  }
  const doc = (bookname, authors, publisher, isbn13) => ({ bookname, authors, publisher, isbn13 })

  // 검색 결과는 대출이 많은 순서로 옵니다.
  for (const popularTitle of [
    '모순 :양귀자 장편소설 ',
    '모순:양귀자 장편소설',
    '모순 =Contradiction',
    '모순 - 양귀자 장편소설',
  ]) {
    assert.equal(
      pick('모순', '양귀자', '', [
        doc(popularTitle, '지은이: 양귀자', '쓰다', '9788998441012'),
        doc('모순', '양귀자', '살림', '9789788985570'),
      ]),
      '9788998441012',
      popularTitle
    )
  }
  assert.equal(
    pick('모순', '양귀자', '', [
      doc('모순 [오디오북]', '양귀자', '오디언', '9788963206981'),
      doc('모순', '양귀자', '살림', '9789788985570'),
    ]),
    '9789788985570',
    'an audiobook label is not a subtitle'
  )
  assert.equal(
    pick('습관의 힘: 개정판', '저자', '', [
      doc('습관의 힘 :어린이판', '저자', '가', '9788960000001'),
      doc('습관의 힘 :개정판', '저자', '나', '9788960000002'),
    ]),
    '9788960000002',
    'when the EPUB names a subtitle, the same subtitle wins'
  )
  assert.equal(
    pick('워런 버핏의 주주 서한', '워런 버핏', '<p>펴낸곳 에프엔미디어</p>', [
      doc('워런 버핏의 주주 서한 :직접 쓴 유일한 책', '워런 버핏 지음 ;이건 옮김', '서울문화사', '9788926396780'),
      doc('워런 버핏의 주주 서한 ', '워런 버핏 원저 ;이건 편역', '에프엔미디어', '9791188754649'),
    ]),
    '9791188754649'
  )
})

test('Sentences in the body are not mistaken for a publisher or translator', () => {
  const { service, searchRequests } = createService()
  lookupWithRightsPage(
    service,
    '저자',
    '<p>그는 다른 출판사 에서 수년간 일했다. 책을 옮김, 1986년 대학을 졸업했다.</p><p>from the publisher.</p>',
    '본문만 있는 책'
  )
  assert.deepEqual(
    [...new Set(searchRequests.map((query) => query.keyword || query.title))],
    ['본문만 있는 책', '본문만 있는 책 저자', '저자', 'book'],
    'only the title, author and file name are searched, never a phrase from the body'
  )
})

test('Unpacked EPUB text is limited to 16MB per file and 200MB per book', () => {
  const { createTextEntrySizeGuard } = testRequire('../pb_hooks/pages/_private/epub-reading-metrics.js')
  const MB = 1024 * 1024

  const realBook = createTextEntrySizeGuard()
  realBook('OPS/footnote.xhtml', 234 * 1024)
  realBook('OPS/chapter.xhtml', 16 * MB)

  assert.throws(() => createTextEntrySizeGuard()('OPS/huge.xhtml', 16 * MB + 1), {
    userMessage: '압축을 푼 본문 크기가 너무 커서 처리할 수 없는 EPUB입니다.',
  })

  const manyFiles = createTextEntrySizeGuard()
  for (let index = 0; index < 12; index += 1) manyFiles('OPS/part' + index + '.xhtml', 16 * MB)
  assert.throws(() => manyFiles('OPS/part12.xhtml', 16 * MB), /total/)
})

test('Page counts read body files whose manifest paths are percent-encoded, as well as names containing a literal %', () => {
  const { buildReadingMetricsFromBytes } = testRequire('../pb_hooks/pages/_private/epub-reading-metrics.js')
  const { zipSync, strToU8 } = require('fflate')
  const paragraph = '<p>' + '한글 본문 문장입니다. '.repeat(120) + '</p>'
  const chapter = (title) =>
    strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>' + title + '</h1>' + paragraph + '</body></html>')

  function epubWith(hrefs, names) {
    return zipSync({
      'mimetype': strToU8('application/epub+zip'),
      'META-INF/container.xml': strToU8(
        '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
      ),
      'OEBPS/content.opf': strToU8(
        '<package xmlns="http://www.idpf.org/2007/opf" version="2.0"><metadata/><manifest>'
          + '<item id="ncx" href="'
          + hrefs.toc
          + '" media-type="application/x-dtbncx+xml"/>'
          + '<item id="c1" href="'
          + hrefs.first
          + '" media-type="application/xhtml+xml"/>'
          + '<item id="c2" href="'
          + hrefs.second
          + '" media-type="application/xhtml+xml"/>'
          + '</manifest><spine toc="ncx"><itemref idref="c1"/><itemref idref="c2"/></spine></package>'
      ),
      ['OEBPS/' + names.toc]: strToU8(
        '<ncx><navMap><navPoint id="n1"><navLabel><text>1</text></navLabel></navPoint><navPoint id="n2"><navLabel><text>2</text></navLabel></navPoint></navMap></ncx>'
      ),
      ['OEBPS/' + names.first]: chapter('첫 장'),
      ['OEBPS/' + names.second]: chapter('둘째 장'),
    })
  }

  const plain = buildReadingMetricsFromBytes(
    epubWith(
      { toc: 'toc.ncx', first: 'Text/one.xhtml', second: 'Text/two.xhtml' },
      { toc: 'toc.ncx', first: 'Text/one.xhtml', second: 'Text/two.xhtml' }
    )
  )
  assert.ok(plain.estimatedPageCount > 1)

  const encoded = buildReadingMetricsFromBytes(
    epubWith(
      {
        toc: '%EB%AA%A9%EC%B0%A8.ncx',
        first: 'Text/%EC%B2%AB%20%EC%9E%A5.xhtml#start',
        second: 'Text/100%.xhtml',
      },
      { toc: '목차.ncx', first: 'Text/첫 장.xhtml', second: 'Text/100%.xhtml' }
    )
  )
  assert.equal(encoded.textCharCount, plain.textCharCount, 'both body files are read')
  assert.equal(encoded.estimatedPageCount, plain.estimatedPageCount)
})

test('Standard DRM markers are detected, while font obfuscation alone is a normal EPUB', () => {
  const { service } = createService()
  const { strToU8 } = require('fflate')
  const encryption = (items) =>
    strToU8(
      '<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">'
        + items
          .map(
            (item) =>
              '<enc:EncryptedData><enc:EncryptionMethod Algorithm="'
              + item.algorithm
              + '"/><enc:CipherData><enc:CipherReference URI="'
              + item.uri
              + '"/></enc:CipherData></enc:EncryptedData>'
          )
          .join('')
        + '</encryption>'
    )
  const check = (entries) => ({ ...service.detectEpubDrm(entries, Object.keys(entries)) })

  assert.deepEqual(check({ 'OPS/c1.xhtml': strToU8('<html/>') }), { isProtected: false, reason: '' })
  assert.equal(
    check({
      'META-INF/encryption.xml': encryption([
        { algorithm: 'http://www.idpf.org/2008/embedding', uri: 'OPS/fonts/a.otf' },
        { algorithm: 'http://ns.adobe.com/pdf/enc#RC', uri: 'OPS/fonts/b.ttf' },
      ]),
    }).isProtected,
    false,
    'font obfuscation from IDPF or Adobe is not DRM'
  )
  assert.deepEqual(
    check({
      'META-INF/encryption.xml': encryption([
        { algorithm: 'http://www.idpf.org/2008/embedding', uri: 'OPS/fonts/a.otf' },
        { algorithm: 'http://www.w3.org/2001/04/xmlenc#aes256-cbc', uri: 'OPS/c1.xhtml' },
      ]),
    }),
    { isProtected: true, reason: 'http://www.w3.org/2001/04/xmlenc#aes256-cbc' }
  )
  assert.equal(check({ 'META-INF/rights.xml': strToU8('<rights/>') }).reason, 'META-INF/rights.xml', 'Adobe ADEPT')
  assert.equal(check({ 'META-INF/license.lcpl': strToU8('{}') }).reason, 'META-INF/license.lcpl', 'Readium LCP')
  assert.equal(check({ 'META-INF/sinf.xml': strToU8('<sinf/>') }).reason, 'META-INF/sinf.xml', 'Apple FairPlay')
})
