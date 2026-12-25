/* global onBootstrap, routerAdd, require, $app, $os, $filesystem, $security, __hooks, Record */
onBootstrap(function (event) {
  event.next()
  $app.importCollectionsByMarshaledJSON($os.readFile(__hooks + '/test-schema.json'), false)

  const { dateutil } = require('@pocketpages/utils')
  const user = new Record($app.findCollectionByNameOrId('users'))
  user.set('id', 'user00000000001')
  user.set('email', 'reader@example.com')
  user.set('password', 'test-password-1234')
  user.set('verified', true)
  user.set('booklog_enabled', true)
  $app.save(user)

  for (let index = 1; index <= 55; index += 1) {
    const suffix = ('00000000000' + index).slice(-11)
    const book = new Record($app.findCollectionByNameOrId('books'))
    book.set('id', 'book' + suffix)
    book.set('title', '테스트 책 ' + index)
    book.set('author', index === 55 ? '' : '저자 ' + ('00' + (56 - index)).slice(-2))
    $app.save(book)

    const shelf = new Record($app.findCollectionByNameOrId('book_shelves'))
    shelf.set('user_id', user.id)
    shelf.set('book_id', book.id)
    shelf.set('status', 'reading')
    $app.save(shelf)
    $app
      .db()
      .newQuery('UPDATE book_shelves SET created = {:created} WHERE id = {:id}')
      .bind({ created: dateutil.toDbDateTime(dateutil.addDays('2026-01-01', index)), id: shelf.id })
      .execute()

    const review = new Record($app.findCollectionByNameOrId('book_reviews'))
    review.set('user_id', user.id)
    review.set('book_id', book.id)
    review.set('review_text', '저장된 감상평 ' + index)
    review.set('visibility', 'private')
    review.set('reviewed_at', new Date(Date.UTC(2026, 0, index)).toISOString())
    $app.save(review)

    const highlight = new Record($app.findCollectionByNameOrId('book_highlights'))
    highlight.set('id', 'quote' + ('0000000000' + index).slice(-10))
    highlight.set('user_id', user.id)
    highlight.set('book_id', 'book00000000001')
    highlight.set('quote_text', '저장된 문구 ' + index)
    if (index === 1 || index === 54) highlight.set('note_text', '메모 <b>' + index + '</b>\n둘째 줄')
    highlight.set('highlighted_at', new Date(Date.UTC(2026, 0, index)).toISOString())
    $app.save(highlight)
  }

  const otherBookHighlight = new Record($app.findCollectionByNameOrId('book_highlights'))
  otherBookHighlight.set('id', 'otherquote00001')
  otherBookHighlight.set('user_id', user.id)
  otherBookHighlight.set('book_id', 'book00000000002')
  otherBookHighlight.set('quote_text', '다른 책의 문구')
  otherBookHighlight.set('highlighted_at', new Date(Date.UTC(2026, 2, 1)).toISOString())
  $app.save(otherBookHighlight)

  // 홈은 읽는 중인 책부터 50권만 보여 주므로, 이 완독 책은 홈 목록 밖에 있습니다.
  const finishedBook = new Record($app.findCollectionByNameOrId('books'))
  finishedBook.set('id', 'finishedbook001')
  finishedBook.set('title', '완독한 책')
  finishedBook.set('isbn13', '9791100000001')
  $app.save(finishedBook)

  const otherBook = new Record($app.findCollectionByNameOrId('books'))
  otherBook.set('id', 'notonshelf00001')
  otherBook.set('title', '도서함에 없는 책')
  otherBook.set('isbn13', '9791100000002')
  $app.save(otherBook)
  const finishedShelf = new Record($app.findCollectionByNameOrId('book_shelves'))
  finishedShelf.set('user_id', user.id)
  finishedShelf.set('book_id', finishedBook.id)
  finishedShelf.set('status', 'finished')
  $app.save(finishedShelf)

  // 한꺼번에 옮겨 온 기록처럼 모든 감상평과 문구의 시각이 같은 독자입니다. 더 보기에서 중복·누락이 없는지 봅니다.
  const tiedUser = new Record($app.findCollectionByNameOrId('users'))
  tiedUser.set('id', 'tieduser0000001')
  tiedUser.set('email', 'tied@example.com')
  tiedUser.set('password', 'test-password-1234')
  tiedUser.set('verified', true)
  tiedUser.set('booklog_enabled', true)
  $app.save(tiedUser)
  for (let index = 1; index <= 55; index += 1) {
    const bookId = 'book' + ('00000000000' + index).slice(-11)
    const tiedShelf = new Record($app.findCollectionByNameOrId('book_shelves'))
    tiedShelf.set('user_id', tiedUser.id)
    tiedShelf.set('book_id', bookId)
    tiedShelf.set('status', 'reading')
    $app.save(tiedShelf)
    const tiedReview = new Record($app.findCollectionByNameOrId('book_reviews'))
    tiedReview.set('user_id', tiedUser.id)
    tiedReview.set('book_id', bookId)
    tiedReview.set('review_text', '같은 시각 감상평 ' + index)
    tiedReview.set('visibility', 'private')
    tiedReview.set('reviewed_at', '2026-02-01 00:00:00.000Z')
    $app.save(tiedReview)
    const tiedHighlight = new Record($app.findCollectionByNameOrId('book_highlights'))
    tiedHighlight.set('id', 'tiedquote' + ('000000' + index).slice(-6))
    tiedHighlight.set('user_id', tiedUser.id)
    tiedHighlight.set('book_id', bookId)
    tiedHighlight.set('quote_text', '같은 시각 문구 ' + index)
    tiedHighlight.set('highlighted_at', '2026-02-01 00:00:00.000Z')
    $app.save(tiedHighlight)
  }
  for (const table of ['book_reviews', 'book_highlights']) {
    $app
      .db()
      .newQuery('UPDATE ' + table + " SET updated = '2026-02-01 00:00:00.000Z' WHERE user_id = {:userId}")
      .bind({ userId: tiedUser.id })
      .execute()
  }
})

// 이전 버전에서 저장된 '푸시만 켜고 알림 종류는 모두 꺼진' 상태처럼, 화면을 거치지 않은 설정을 만듭니다.
routerAdd('POST', '/_test/settings', function (event) {
  const query = event.request.url.query()
  let record = $app.findRecordsByFilter('user_settings', 'user_id = {:userId}', '', 1, 0, {
    userId: 'user00000000001',
  })[0]
  if (!record) {
    record = new Record($app.findCollectionByNameOrId('user_settings'))
    record.set('user_id', 'user00000000001')
    record.set('preferred_view_mode', 'scrolled')
  }
  record.set('push_enabled', String(query.get('push')) === 'true')
  record.set('reading_reminder_cycle', Number(query.get('reading') || 0) || null)
  record.set('highlight_push_cycle', Number(query.get('highlight') || 0) || null)
  record.set('weekly_reading_nudge_enabled', String(query.get('weekly')) === 'true')
  $app.save(record)
  return event.json(200, { ok: true })
})

routerAdd('GET', '/_test/settings', function (event) {
  const record = $app.findRecordsByFilter('user_settings', 'user_id = {:userId}', '', 1, 0, {
    userId: 'user00000000001',
  })[0]
  return event.json(200, {
    push: !!record.get('push_enabled'),
    reading: record.get('reading_reminder_cycle'),
    highlight: record.get('highlight_push_cycle'),
    weekly: !!record.get('weekly_reading_nudge_enabled'),
  })
})

routerAdd('POST', '/_test/reset-popular-books-cache', function (event) {
  $app.store().set('booklog:popular-books', { version: 1, entries: {} })
  return event.json(200, { ok: true })
})

routerAdd('POST', '/_test/popular-books-job', function (event) {
  return event.json(200, require(__hooks + '/jobs/popular-books-job.js').run())
})

// 이어 읽기 카드가 고르는 책을 바꿔 봅니다. 읽은 시각과 상태, 파일 연결 여부만 바꿉니다.
routerAdd('POST', '/_test/shelf', function (event) {
  const { dateutil } = require('@pocketpages/utils')
  const query = event.request.url.query()
  const bookId = String(query.get('book'))
  const shelf = $app.findFirstRecordByFilter('book_shelves', 'user_id = "user00000000001" && book_id = {:bookId}', {
    bookId: bookId,
  })
  let fileId = ''
  if (String(query.get('file')) === 'true') {
    const file = new Record($app.findCollectionByNameOrId('book_files'))
    file.set('book_id', bookId)
    file.set('stored_file', $filesystem.fileFromBytes([80, 75, 3, 4], 'fixture.epub'))
    file.set('original_name', 'fixture.epub')
    file.set('mime_type', 'application/epub+zip')
    file.set('file_size', 4)
    file.set('file_hash', $security.randomString(32))
    $app.save(file)
    fileId = file.id
  }
  const readAt = String(query.get('readAt') || '')
  shelf.set('book_file_id', fileId)
  shelf.set('status', String(query.get('status') || 'reading'))
  shelf.set('last_read_at', readAt ? dateutil.toDbDateTime(readAt) : '')
  shelf.set('progress_percent', Number(query.get('percent') || 0))
  $app.save(shelf)
  return event.json(200, { ok: true })
})
