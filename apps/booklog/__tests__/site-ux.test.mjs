/* global window, document */
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { load } from 'cheerio'
import { chromium, expect } from '@playwright/test'
import { startService } from '@pocketpages/test-support/service-harness'
import { readCookieHeader } from '@pocketpages/test-support/auth-cookie'

const serviceDir = fileURLToPath(new URL('../', import.meta.url))
const appsDir = path.dirname(path.resolve(serviceDir))
const bookPath = '/books/book00000000001'
let fixtureDir
let service
let cookie
let browser

before(async () => {
  fixtureDir = mkdtempSync(path.join(appsDir, '.booklog-site-test-'))
  mkdirSync(path.join(fixtureDir, 'pb_data'))
  cpSync(path.join(serviceDir, 'pb_hooks'), path.join(fixtureDir, 'pb_hooks'), {
    recursive: true,
    filter: (source) => path.basename(source) !== 'jobs.pb.js',
  })
  const configPath = path.join(fixtureDir, 'pb_hooks/pages/+config.js')
  writeFileSync(
    configPath,
    readFileSync(configPath, 'utf8').replace(
      "'pocketpages-plugin-js-sdk'",
      "{ name: 'pocketpages-plugin-js-sdk', host: 'http://127.0.0.1:18095' }"
    )
  )
  const binary = process.platform === 'win32' ? 'pocketbase.exe' : 'pocketbase'
  copyFileSync(path.join(serviceDir, binary), path.join(fixtureDir, binary))
  symlinkSync(realpathSync(path.join(serviceDir, 'node_modules')), path.join(fixtureDir, 'node_modules'), 'junction')
  const schema = JSON.parse(readFileSync(path.join(serviceDir, 'pb_schema.json'), 'utf8')).filter(
    (collection) => collection.name !== '_superusers'
  )
  writeFileSync(path.join(fixtureDir, 'pb_hooks/test-schema.json'), JSON.stringify(schema))
  copyFileSync(
    new URL('./fixtures/site-ux-setup.pb.js', import.meta.url),
    path.join(fixtureDir, 'pb_hooks/test-setup.pb.js')
  )
  writeFileSync(
    path.join(fixtureDir, 'pb_hooks/pages/_private/data4library-service.js'),
    readFileSync(new URL('./fixtures/data4library-stub.js', import.meta.url), 'utf8')
  )
  copyFileSync(
    new URL('./fixtures/book-recommendation-ai-stub.js', import.meta.url),
    path.join(fixtureDir, 'pb_hooks/book-recommendation-ai-stub.js')
  )
  const recommendRoute = path.join(fixtureDir, 'pb_hooks/pages/xapi/books/recommend.ejs')
  writeFileSync(
    recommendRoute,
    readFileSync(recommendRoute, 'utf8').replace(
      "require('@pocketpages/ai')",
      "require(__hooks + '/book-recommendation-ai-stub.js')"
    )
  )
  writeFileSync(
    path.join(fixtureDir, '.env'),
    'APP_ENV=production\nDATA4LIBRARY_APIKEY=test-key\nVERCEL_AI_GATEWAY_API_KEY=test-key\nONESIGNAL_APPID=\nONESIGNAL_API_KEY=\nBOOKLOG_EPUB_SOURCE_URL=https://epub.example.com/\n'
  )
  service = await startService({ serviceName: path.basename(fixtureDir), port: 18095, timeoutMs: 30000 })
  const response = await fetch(service.baseUrl + '/xapi/auth/sign-in', {
    method: 'POST',
    redirect: 'manual',
    body: new URLSearchParams({ email: 'reader@example.com', password: 'test-password-1234' }),
  })
  cookie = readCookieHeader(response.headers)
  assert.equal(response.status, 303)
  assert.ok(cookie)
})

after(async () => {
  if (browser) await browser.close()
  if (service) await service.stop()
  if (fixtureDir) {
    const resolved = realpathSync(fixtureDir)
    assert.equal(path.dirname(resolved), realpathSync(appsDir))
    assert.ok(path.basename(resolved).startsWith('.booklog-site-test-'))
    rmSync(resolved, { recursive: true, force: true })
  }
})

async function html(route) {
  const response = await fetch(service.baseUrl + route, { headers: { Cookie: cookie } })
  const source = await response.text()
  assert.equal(response.status, 200, source.slice(0, 500))
  return load(source)
}

test('인증 폼은 자동완성 용도를 구분하고 도서함 필터는 현재 링크를 표시한다', async () => {
  const response = await fetch(service.baseUrl + '/auth')
  assert.equal(response.status, 200)
  const auth = load(await response.text())
  assert.equal(auth('input[name="email"][autocomplete="username"]').length, 2)
  assert.equal(
    auth('form[action="/xapi/auth/sign-in"] input[name="password"]').attr('autocomplete'),
    'current-password'
  )
  assert.equal(auth('form[action="/xapi/auth/sign-up"] input[autocomplete="new-password"]').length, 2)
  for (const status of ['all', 'queued', 'reading', 'finished']) {
    const library = await html('/library?status=' + status)
    const current = library('#library-filters a[aria-current="true"]')
    assert.equal(current.length, 1)
    assert.equal(new URL(current.attr('href'), service.baseUrl).searchParams.get('status') || 'all', status)
    assert.equal(library('#library-filters [aria-pressed]').length, 0)
  }
})

test('Lists and HTMX fragments link to the selected record and preserve list conditions after a save', async () => {
  for (const [route, from, hash] of [
    [
      '/library?q=테스트&status=reading&sort=title&limit=100',
      '/library?q=테스트&status=reading&sort=title&limit=100',
      '',
    ],
    ['/reviews?q=저장된&limit=60', '/reviews?q=저장된&limit=60', '#book-review'],
    ['/highlights?q=저장된&limit=60', '/highlights?q=저장된&limit=60', '#highlight-'],
    [
      '/xapi/library-more?offset=50&q=테스트&status=reading&sort=title',
      '/library?q=테스트&status=reading&sort=title&limit=100',
      '',
    ],
    ['/xapi/reviews-more?offset=30&q=저장된', '/reviews?q=저장된&limit=60', '#book-review'],
    ['/xapi/highlights-more?offset=30&q=저장된', '/highlights?q=저장된&limit=60', '#highlight-'],
  ]) {
    const $ = await html(route)
    const links = $('a[data-book-detail]')
    assert.ok(links.length > 0, route)
    const url = new URL(links.first().attr('href'), service.baseUrl)
    assert.equal(new URL(url.searchParams.get('from'), service.baseUrl).href, new URL(from, service.baseUrl).href)
    assert.ok(url.hash.startsWith(hash))
    if (hash === '#highlight-') assert.equal(url.hash, '#highlight-' + url.searchParams.get('highlight'))
  }

  const from = '/library?q=테스트&status=reading&sort=title&limit=100'
  let $ = await html(bookPath + '?from=' + encodeURIComponent(from) + '&highlight=quote0000000001')
  assert.equal($('main a').first().attr('href'), from)
  assert.equal($('#highlight-quote0000000001').length, 1, 'an older highlight outside the latest 50 is included')
  assert.equal($('#book-review').length, 1)
  const response = await fetch(service.baseUrl + '/xapi/books/save-review', {
    method: 'POST',
    redirect: 'manual',
    headers: { Cookie: cookie },
    body: new URLSearchParams({ bookId: 'book00000000001', from, reviewText: '저장 후에도 목록 유지' }),
  })
  assert.equal(response.status, 303)
  const redirect = new URL(response.headers.get('location'), service.baseUrl)
  assert.equal(redirect.searchParams.get('from'), from)
  $ = await html(redirect.pathname + redirect.search)
  assert.equal($('main a').first().attr('href'), from)
  assert.equal($('textarea[name=reviewText]').val().trim(), '저장 후에도 목록 유지')

  for (const unsafe of ['//example.com', '/library/../auth', '/library\\evil', '/reviews#other']) {
    $ = await html(bookPath + '?from=' + encodeURIComponent(unsafe))
    assert.equal($('main a').first().attr('href'), '/')
  }
})

test('A book with more than 50 quotes links to a list of only its quotes, which keeps the filter while paging', async () => {
  const bookHighlights = '/highlights?book=book00000000001'
  let $ = await html(bookPath)
  assert.equal($('article[id^="highlight-"]').length, 50)
  assert.equal($(`a[href="${bookHighlights}"]`).last().text().trim(), '이 책 문구 전체 55개 보기')
  assert.equal($('article[x-cloak]').length, 47, 'only the latest three quotes are open at first')
  $ = await html(bookPath + '?highlight=quote0000000040')
  assert.equal($('article[x-cloak]').length, 27, 'the page opens far enough to show the linked quote')
  $ = await html('/books/book00000000002')
  assert.equal($('article[x-cloak]').length, 0, 'a book with few quotes is not folded')
  assert.equal(
    $('a[href="/highlights?book=book00000000002"]').length,
    1,
    'a book with few quotes links to its list only from the heading'
  )

  $ = await html('/highlights')
  assert.ok($('body').text().includes('다른 책의 문구'), 'the unfiltered list shows every book')

  $ = await html(bookHighlights)
  assert.equal($('main a').first().attr('href'), bookPath, 'the back link returns to the book')
  assert.ok($('body').text().includes('의 문구만 보고 있어요.'))
  assert.equal($('a[href="/highlights"]').text().trim(), '전체 문구 보기')
  assert.equal($('input[type=hidden][name=book]').val(), 'book00000000001', 'searching stays within the book')
  let links = $('a[data-book-detail]')
  assert.equal(links.length, 30)
  assert.equal($('.whitespace-pre-line').length, 1, 'only a quote with a memo shows one')
  assert.equal(links.eq(1).find('.whitespace-pre-line').text(), '메모 <b>54</b>\n둘째 줄')
  assert.equal(
    links.eq(1).children().eq(1).find('.whitespace-pre-line').length,
    1,
    'the memo comes right under the quote'
  )
  assert.ok(!$('body').text().includes('다른 책의 문구'))
  const from = new URL(links.first().attr('href'), service.baseUrl).searchParams.get('from')
  assert.equal(from, bookHighlights, 'a quote opened from here comes back to the filtered list')
  const more = $('#highlights-more-control a')
  assert.equal(more.attr('hx-replace-url'), bookHighlights + '&limit=60')

  $ = await html(more.attr('hx-get'))
  links = $('a[data-book-detail]')
  assert.equal(links.length, 25, 'the second page holds the remaining quotes of this book only')
  assert.equal(links.last().find('.whitespace-pre-line').text(), '메모 <b>1</b>\n둘째 줄')
  assert.equal(
    links.last().children().eq(1).find('.whitespace-pre-line').length,
    1,
    'the memo comes right under the quote'
  )
  assert.ok(
    links.toArray().every((link) =>
      $(link)
        .attr('href')
        .startsWith(bookPath + '?')
    )
  )
  assert.equal($('#highlights-more-control').length, 0)

  $ = await html('/highlights?book=' + encodeURIComponent("x' OR 1=1"))
  assert.ok($('body').text().includes('다른 책의 문구'), 'an invalid book filter is ignored')
  assert.ok(!$('body').text().includes('의 문구만 보고 있어요.'))
})

test('List pages and their next-page fragments replace the current history entry', async () => {
  for (const [list, pageSize] of [
    ['library', 50],
    ['highlights', 30],
    ['reviews', 30],
  ]) {
    for (const [route, limit] of [
      ['/' + list, 2 * pageSize],
      ['/xapi/' + list + '-more?offset=1', 2 * pageSize + 1],
    ]) {
      const $ = await html(route)
      const more = $('#' + list + '-more-control a')
      assert.equal(more.length, 1, route)
      assert.equal(more.attr('hx-replace-url'), '/' + list + '?limit=' + limit, route)
      assert.equal(more.attr('href'), more.attr('hx-replace-url'), route)
      assert.equal(more.attr('hx-push-url'), undefined, route)
    }
  }
})

test('Browser restores drafts, clears them after successful saves, updates expanded-list links and reveals records', async () => {
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const context = await browser.newContext()
  await context.route('https://**/*', (route) => route.abort())
  await context.addCookies(
    cookie.split('; ').map((entry) => {
      const separator = entry.indexOf('=')
      return { name: entry.slice(0, separator), value: entry.slice(separator + 1), url: service.baseUrl }
    })
  )
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(service.baseUrl + bookPath)
  const review = page.locator('textarea[name=reviewText]')
  const key = await review.getAttribute('data-review-draft-key')
  await review.fill('아직 저장하지 않은 긴 감상평\n둘째 줄')
  await page.reload()
  assert.equal(await review.inputValue(), '아직 저장하지 않은 긴 감상평\n둘째 줄')

  // A failed server validation must not clear the locally preserved text.
  await page.locator('input[name=bookId]').evaluateAll((inputs) =>
    inputs.forEach((input) => {
      input.value = 'missingbook0001'
    })
  )
  await page.getByRole('button', { name: '감상평 저장', exact: true }).click()
  await page.waitForURL((url) => url.pathname === '/')
  await page.goto(service.baseUrl + bookPath)
  assert.equal(await review.inputValue(), '아직 저장하지 않은 긴 감상평\n둘째 줄')
  await page.getByRole('button', { name: '감상평 저장', exact: true }).click()
  await page.waitForURL((url) => url.pathname === bookPath && url.search.includes('from='))
  await page.waitForFunction((draftKey) => globalThis.localStorage.getItem(draftKey) === null, key)
  assert.equal((await review.inputValue()).trim(), '아직 저장하지 않은 긴 감상평\n둘째 줄')

  const beforeLibrary = page.url()
  await page.goto(service.baseUrl + '/library?q=테스트&status=reading&sort=title')
  await page.getByRole('link', { name: '더 보기', exact: true }).click()
  await page.waitForFunction(() => globalThis.document.querySelectorAll('a[data-book-detail]').length === 55)
  await page.waitForFunction(() =>
    new URL(globalThis.document.querySelector('a[data-book-detail]').href).searchParams
      .get('from')
      .includes('limit=100')
  )
  const expandedLibrary = page.url()
  assert.equal(new URL(expandedLibrary).searchParams.get('limit'), '100')
  await page.reload()
  await expect(page.locator('a[data-book-detail]')).toHaveCount(55)
  await page.goBack()
  await expect(page).toHaveURL(beforeLibrary)
  await page.goForward()
  await expect(page).toHaveURL(expandedLibrary)
  await expect(page.locator('a[data-book-detail]')).toHaveCount(55)

  await page.locator('a[data-book-detail]').first().click()
  await page.getByRole('link', { name: '도서함으로', exact: true }).click()
  assert.equal(new URL(page.url()).searchParams.get('limit'), '100')
  await page.waitForFunction(() => globalThis.document.querySelectorAll('a[data-book-detail]').length === 55)
  assert.equal(await page.locator('a[data-book-detail]').count(), 55)

  await page.goto(service.baseUrl + bookPath + '?highlight=quote0000000001#highlight-quote0000000001')
  assert.equal(
    await page
      .locator('#highlight-quote0000000001')
      .evaluate((element) => element.classList.contains('booklog-linked-section')),
    true
  )
  const position = await page.locator('#highlight-quote0000000001').boundingBox()
  assert.ok(position.y >= 0 && position.y < 720)
  await page.goto(service.baseUrl + '/')
  const filterSheet = page.getByRole('dialog', { name: '도서함 필터', exact: true })
  await page.getByRole('button', { name: '도서함 필터 열기', exact: true }).click()
  await filterSheet.waitFor()
  await page.keyboard.press('Escape')
  await filterSheet.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: '도서함 필터 열기', exact: true }).click()
  await filterSheet.waitFor()
  await page.mouse.click(10, 10)
  await filterSheet.waitFor({ state: 'hidden' })
  const uploadSheet = page.getByRole('dialog', { name: '도서함에 책 넣기', exact: true })
  await page.getByRole('button', { name: '책 추가', exact: true }).click()
  await uploadSheet.waitFor()
  await page.keyboard.press('Escape')
  await uploadSheet.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: '책 추가', exact: true }).click()
  await uploadSheet.getByRole('button', { name: '닫기', exact: true }).click()
  await uploadSheet.waitFor({ state: 'hidden' })
  await page.clock.install()
  await page.evaluate(() => {
    globalThis.HTMLFormElement.prototype.submit = function () {}
  })
  await page.getByRole('button', { name: '책 추가', exact: true }).click()
  await page
    .locator('input[name=epubFile]')
    .setInputFiles({ name: 'test.epub', mimeType: 'application/epub+zip', buffer: Buffer.from('test') })
  await page.getByRole('button', { name: '업로드', exact: true }).click()
  await page.clock.runFor(9000)
  assert.equal(await page.getByRole('heading', { name: '업로드 중입니다', exact: true }).isVisible(), true)
  assert.equal(await page.locator('[x-text="uploadElapsedLabel"]').textContent(), '9초')
  assert.equal(await page.getByText('현재 단계', { exact: true }).count(), 0)
  assert.equal(await page.locator('[x-bind\\:style]').count(), 0)
  assert.deepEqual(errors, [])
  await context.close()
})

test('Holding a highlight card opens its inline editor without treating taps or swipes as edits', async () => {
  const highlightBrowser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const context = await highlightBrowser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    })
    await context.route('https://**/*', (route) => route.abort())
    await context.addCookies(
      cookie.split('; ').map((entry) => {
        const separator = entry.indexOf('=')
        return { name: entry.slice(0, separator), value: entry.slice(separator + 1), url: service.baseUrl }
      })
    )
    const page = await context.newPage()
    await page.goto(service.baseUrl + bookPath + '#highlight-quote0000000055')
    const article = page.locator('#highlight-quote0000000055')
    const card = article.locator('[tabindex="0"]')
    const quote = card.locator('p').first()
    const editor = article.locator('form[action="/xapi/books/update-highlight"]')
    await expect(card).toBeVisible()
    await expect(article.getByRole('button', { name: '인상 깊은 문구 수정' })).toHaveCount(0)
    const originalQuote = (await quote.textContent()).trim()
    await quote.tap()
    await expect(editor).toBeHidden()

    const touch = await context.newCDPSession(page)
    const point = async () => {
      await quote.scrollIntoViewIfNeeded()
      const box = await quote.boundingBox()
      return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) }
    }
    const dispatch = (type, touchPoints) => touch.send('Input.dispatchTouchEvent', { type, touchPoints })
    const start = await point()
    await dispatch('touchStart', [start])
    await dispatch('touchMove', [{ x: start.x, y: start.y - 60 }])
    try {
      // Keep the touch down past the long-press threshold after moving it.
      await page.waitForTimeout(700)
      await expect(editor).toBeHidden()
    } finally {
      await dispatch('touchEnd', [])
    }

    await dispatch('touchStart', [await point()])
    try {
      await expect(editor).toBeVisible()
    } finally {
      await dispatch('touchEnd', [])
    }
    const note = editor.getByRole('textbox', { name: '메모', exact: true })
    await expect(editor.getByText(originalQuote, { exact: true })).toBeVisible()
    await expect(editor.getByRole('textbox')).toHaveCount(1)
    const originalNote = await note.inputValue()
    await note.fill('취소할 메모')
    await editor.getByRole('button', { name: '취소' }).click()
    await expect(editor).toBeHidden()
    await expect(card).toBeFocused()
    await card.press('Enter')
    await expect(note).toBeFocused()
    await expect(note).toHaveValue(originalNote)
    await note.fill('길게 눌러 남긴 메모')
    await editor.getByRole('button', { name: '저장' }).click()
    await expect(article).toContainText('길게 눌러 남긴 메모')
    await expect(quote).toHaveText(originalQuote)
    await expect(editor).toBeHidden()

    await page.goto(service.baseUrl + bookPath)
    await page.getByRole('link', { name: '인상 깊은 문구 55개' }).click()
    await expect(page).toHaveURL(service.baseUrl + '/highlights?book=book00000000001')
    await expect(page.locator('a[data-book-detail]')).toHaveCount(30)
    await page.getByRole('link', { name: '더 보기', exact: true }).click()
    await expect(page.locator('a[data-book-detail]')).toHaveCount(55)
    await page.getByRole('link', { name: '책으로', exact: true }).click()
    await expect(page).toHaveURL(service.baseUrl + bookPath)
    const cards = page.locator('article[id^="highlight-"]:visible')
    const more = page.getByRole('button', { name: '문구 더 보기' })
    const fold = page.getByRole('button', { name: '문구 접기' })
    for (const count of [3, 13, 23, 33, 43]) {
      await expect(cards).toHaveCount(count)
      await expect(fold).toHaveCount(0)
      await more.click()
    }
    await expect(cards).toHaveCount(50)
    await expect(more).toHaveCount(0)
    await expect(page.getByRole('link', { name: '이 책 문구 전체 55개 보기' })).toBeVisible()
    await fold.click()
    await expect(cards).toHaveCount(3)
    await expect(more).toBeInViewport()

    const folded = page.locator('#highlight-quote0000000040')
    await page.goto(service.baseUrl + bookPath + '?highlight=quote0000000040#highlight-quote0000000040')
    await expect(folded).toBeInViewport()
    await folded.locator('[tabindex="0"]').press('Enter')
    await folded.getByRole('textbox', { name: '메모', exact: true }).fill('첫 줄\n둘째 줄')
    await folded.getByRole('button', { name: '저장' }).click()
    await expect(folded).toContainText('내 메모')
    await expect(folded).toBeInViewport()
    assert.equal(new URL(page.url()).hash, '#highlight-quote0000000040')
  } finally {
    await highlightBrowser.close()
  }
})

test('Only popular exposes recommendations and its mobile dialog submits safely and restores focus', async () => {
  const recommendationBrowser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const context = await recommendationBrowser.newContext({ viewport: { width: 360, height: 800 } })
    await context.route('https://**/*', (route) => route.abort())
    await context.addCookies(
      cookie.split('; ').map((entry) => {
        const separator = entry.indexOf('=')
        return { name: entry.slice(0, separator), value: entry.slice(separator + 1), url: service.baseUrl }
      })
    )
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(service.baseUrl + '/')
    assert.equal(await page.getByRole('button', { name: 'AI 책 추천 열기' }).count(), 0)
    assert.equal(await page.locator('#book-recommendation-dialog').count(), 0)
    await page.goto(service.baseUrl + '/popular?tab=steady')
    const trigger = page.getByRole('button', { name: 'AI 책 추천 열기' })
    await trigger.click()
    const dialog = page.getByRole('dialog', { name: '어떤 책을 읽을까요?' })
    await dialog.waitFor({ state: 'visible' })
    assert.equal(await dialog.locator('form').getAttribute('hx-post'), '/xapi/books/recommend')
    assert.equal(await dialog.locator('input[name=from]').inputValue(), '/popular?tab=steady')
    assert.equal(await page.locator('#book-recommendation-dialog').count(), 1)
    const preference = dialog.getByLabel('읽고 싶은 책')
    await expect(preference).toHaveAccessibleDescription(/AI와 웹 검색에 쓰이니/)
    await preference.fill('2023년 이후 국내 출간된 250쪽 이하의 한국 장편소설만 추천해 줘.')
    await dialog.getByRole('button', { name: '책 골라보기', exact: true }).click()
    await dialog.getByText(/정확한 쪽수를 확인할 수 없어요/).waitFor()
    assert.equal(await page.locator('[data-recommended-book]').count(), 0)
    await preference.fill('짧고 몰입감 있는 소설')
    assert.equal(await dialog.locator('select[name=source]').count(), 0)
    await dialog.getByRole('button', { name: '책 골라보기', exact: true }).click()
    await page.locator('[data-recommended-book]').first().waitFor()
    assert.equal(await page.locator('[data-recommended-book]').count(), 3)
    assert.ok((await dialog.textContent()).includes('<script>window.injected = true</script>'))
    assert.equal(await page.evaluate(() => window.injected), undefined)
    assert.equal(await dialog.locator('#book-recommendation-results script').count(), 0)
    assert.ok(
      (await dialog.getByRole('link', { name: '도서 정보 찾기' }).first().getAttribute('href')).startsWith(
        'https://data4library.kr/'
      )
    )
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false)
    const more = dialog.getByRole('button', { name: '다른 책 더 골라보기' })
    const token = await dialog.locator('input[name=continuation]').inputValue()
    const signIn = await fetch(service.baseUrl + '/xapi/auth/sign-in', {
      method: 'POST',
      redirect: 'manual',
      body: new URLSearchParams({ email: 'tied@example.com', password: 'test-password-1234' }),
    })
    const continueWith = (session) =>
      fetch(service.baseUrl + '/xapi/books/recommend', {
        method: 'POST',
        headers: { 'Cookie': session, 'HX-Request': 'true' },
        body: new URLSearchParams({ continuation: token }),
      })
    assert.match(await (await continueWith(readCookieHeader(signIn.headers))).text(), /이전 추천이 만료/)
    await preference.fill('새로운 조건')
    await more.click()
    const titles = dialog.locator('[data-recommended-book] h3')
    await expect(titles).toHaveCount(8)
    assert.match(await (await continueWith(cookie)).text(), /이전 추천이 만료/)
    await more.click()
    await expect(titles).toHaveCount(9)
    await more.click()
    await dialog.getByText(/같은 조건에 맞는 다른 책을 더 찾지 못했어요/).waitFor()
    await expect(more).toHaveCount(0)
    await expect(titles).toHaveText(Array.from({ length: 9 }, (_, index) => '발견한 책 ' + (index + 1)))
    await dialog.getByRole('button', { name: '책 골라보기', exact: true }).click()
    await dialog.getByText('이미 책을 고르고 있어요. 잠시 후 다시 시도해 주세요.').waitFor()
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(await trigger.evaluate((element) => element === document.activeElement), true)
    assert.deepEqual(errors, [])
    await context.close()
  } finally {
    await recommendationBrowser.close()
  }
})

test('Popular header and first card align with the library at mobile and desktop sizes', async () => {
  const headerBrowser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const context = await headerBrowser.newContext()
    await context.route('https://**/*', (route) => route.abort())
    await context.addCookies(
      cookie.split('; ').map((entry) => {
        const separator = entry.indexOf('=')
        return { name: entry.slice(0, separator), value: entry.slice(separator + 1), url: service.baseUrl }
      })
    )
    const page = await context.newPage()
    for (const viewport of [
      { width: 375, height: 667 },
      { width: 1280, height: 900 },
    ]) {
      await page.setViewportSize(viewport)
      const layouts = []
      for (const route of ['/library', '/popular']) {
        await page.goto(service.baseUrl + route)
        layouts.push({
          title: await page.getByRole('heading', { level: 1 }).boundingBox(),
          back: await page.getByRole('link', { name: '메인으로', exact: true }).boundingBox(),
          card: await page.locator('main > section > section').first().boundingBox(),
        })
      }
      for (const [element, properties] of [
        ['title', ['x', 'y', 'height']],
        ['back', ['x', 'y', 'width', 'height']],
        ['card', ['x', 'y', 'width']],
      ]) {
        for (const property of properties) {
          assert.ok(
            Math.abs(layouts[0][element][property] - layouts[1][element][property]) < 1,
            viewport.width + 'px: ' + element + '.' + property + ': ' + JSON.stringify(layouts)
          )
        }
      }
    }
    await context.close()
  } finally {
    await headerBrowser.close()
  }
})

test('Recommendation endpoint labels unranked books as candidates and preserves the catalog description', async () => {
  const signIn = await fetch(service.baseUrl + '/xapi/auth/sign-in', {
    method: 'POST',
    redirect: 'manual',
    body: new URLSearchParams({ email: 'tied@example.com', password: 'test-password-1234' }),
  })
  const response = await fetch(service.baseUrl + '/xapi/books/recommend', {
    method: 'POST',
    headers: { 'Cookie': readCookieHeader(signIn.headers), 'HX-Request': 'true' },
    body: new URLSearchParams({ preference: '최종 선정 실패' }),
  })
  assert.equal(response.status, 200)
  const page = load(await response.text())
  assert.match(page.root().text(), /참고할 만한 책 3권/)
  assert.doesNotMatch(page.root().text(), /지금 읽어볼 만한 책/)
  assert.match(page('[data-recommended-book]').first().text(), /책 소개: 새로 발견한 책의 출간 소개/)
})

test('Recommendation endpoint rejects unauthenticated requests, wrong methods and invalid preference lengths', async () => {
  const unauthenticated = await fetch(service.baseUrl + '/xapi/books/recommend', {
    method: 'POST',
    headers: { 'HX-Request': 'true' },
    body: new URLSearchParams({ preference: 'test' }),
  })
  assert.equal(unauthenticated.status, 401)
  const wrongMethod = await fetch(service.baseUrl + '/xapi/books/recommend', { headers: { Cookie: cookie } })
  assert.equal(wrongMethod.status, 405)
  for (const preference of ['', '가'.repeat(501)]) {
    const response = await fetch(service.baseUrl + '/xapi/books/recommend', {
      method: 'POST',
      headers: { Cookie: cookie },
      body: new URLSearchParams({ preference }),
    })
    assert.equal(response.status, 200)
    assert.ok((await response.text()).includes('500자 이내'))
  }
})

test('도서함의 추가일·저자 정렬은 더 보기와 전체 목록에서 같은 순서와 링크 조건을 유지한다', async () => {
  for (const sort of ['added', 'author']) {
    const route = '/library?q=테스트&status=reading&sort=' + sort
    const first = await html(route)
    const more = await html('/xapi/library-more?offset=50&q=테스트&status=reading&sort=' + sort)
    const full = await html(route + '&limit=100')
    const bookIds = ($) =>
      $('a[data-book-detail]')
        .toArray()
        .map((link) => new URL($(link).attr('href'), service.baseUrl).pathname)
    const expected = Array.from({ length: sort === 'added' ? 55 : 54 }, (_, index) =>
      sort === 'added' ? 55 - index : 54 - index
    )
    if (sort === 'author') expected.push(55)
    assert.deepEqual(
      bookIds(full),
      expected.map((number) => '/books/book' + String(number).padStart(11, '0'))
    )
    assert.deepEqual([...bookIds(first), ...bookIds(more)], bookIds(full))
    assert.equal(first('select[name="sort"]').val(), sort)
    assert.deepEqual(
      first('select[name="sort"] option')
        .toArray()
        .map((option) => first(option).text().trim()),
      ['최근 읽은 순', '최근 추가한 순', '제목순', '저자순']
    )
    assert.match(first('#library-more-control a').attr('hx-get'), new RegExp('sort=' + sort))
    const detailUrl = new URL(more('a[data-book-detail]').first().attr('href'), service.baseUrl)
    assert.equal(decodeURI(detailUrl.searchParams.get('from')), route + '&limit=100')
  }
  const fallback = await html('/library?sort=unknown')
  assert.equal(fallback('select[name="sort"]').val(), 'recent')
})

test('상단 메뉴는 자바스크립트 없이 열리고 Esc 또는 바깥 터치로 닫힌다', async () => {
  const menuBrowser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const context = await menuBrowser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      javaScriptEnabled: false,
      reducedMotion: 'reduce',
    })
    await context.route('https://**/*', (route) => route.abort())
    await context.addCookies(
      cookie.split('; ').map((entry) => {
        const separator = entry.indexOf('=')
        return { name: entry.slice(0, separator), value: entry.slice(separator + 1), url: service.baseUrl }
      })
    )
    const page = await context.newPage()
    await page.goto(service.baseUrl + '/library')
    const button = page.getByRole('button', { name: '메뉴', exact: true })
    const menu = page.locator('#booklog-site-menu')
    const firstLink = menu.getByRole('link', { name: 'EPUB 찾기' })

    await expect(menu).toBeHidden()
    await button.press('Enter')
    await expect(menu).toBeVisible()
    const buttonBox = await button.boundingBox()
    const menuBox = await menu.boundingBox()
    assert.equal(menuBox.x + menuBox.width, buttonBox.x + buttonBox.width)
    assert.equal(menuBox.y - (buttonBox.y + buttonBox.height), 8)
    assert.equal(await menu.evaluate((element) => element.scrollWidth - element.clientWidth), 0)
    await expect(firstLink).toHaveAttribute('href', 'https://epub.example.com/')
    await page.keyboard.press('Tab')
    await expect(firstLink).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
    await expect(button).toBeFocused()

    await button.tap()
    await expect(menu).toBeVisible()
    await page.touchscreen.tap(8, 8)
    await expect(menu).toBeHidden()
    await expect(page).toHaveURL(service.baseUrl + '/library')
  } finally {
    await menuBrowser.close()
  }
})

test('도서함 필터 화살표는 스크롤 영역 밖에 표시되고 끝까지 이동하거나 화면이 넓어지면 숨겨진다', async () => {
  const filterBrowser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const context = await filterBrowser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' })
    await context.route('https://**/*', (route) => route.abort())
    await context.addCookies(
      cookie.split('; ').map((entry) => {
        const separator = entry.indexOf('=')
        return { name: entry.slice(0, separator), value: entry.slice(separator + 1), url: service.baseUrl }
      })
    )
    const page = await context.newPage()
    page.setDefaultTimeout(10000)
    await page.goto(service.baseUrl + '/library')
    await page.keyboard.press('Tab')
    for (const selector of [
      'button[popovertarget="booklog-site-menu"]',
      'input[name="q"]',
      'form[action="/library"] button[type="submit"]',
      '#library-filters a',
      'select[name="sort"]',
    ]) {
      const control = page.locator(selector).first()
      await control.focus()
      assert.equal(
        await control.evaluate((element) => {
          const style = globalThis.getComputedStyle(element)
          return element.matches(':focus-visible') && style.outlineStyle === 'solid' && style.outlineWidth === '2px'
        }),
        true,
        selector + ' has a visible keyboard focus indicator'
      )
    }
    await page.locator('#library-filters').evaluate((list) => {
      list.scrollLeft = 0
    })
    const arrow = page.getByRole('button', { name: '오른쪽 필터 더 보기' })
    await arrow.waitFor({ state: 'visible' })
    const listBox = await page.locator('#library-filters').boundingBox()
    const arrowBox = await arrow.boundingBox()
    assert.ok(arrowBox.x >= listBox.x + listBox.width, 'the arrow does not cover the filters')
    await arrow.click()
    await page.waitForFunction(() => document.querySelector('#library-filters').scrollLeft > 0)
    await page.locator('#library-filters').evaluate((list) => {
      list.scrollLeft = list.scrollWidth
    })
    await arrow.waitFor({ state: 'hidden' })
    await page.locator('#library-filters').evaluate((list) => {
      list.scrollLeft = 0
    })
    await arrow.waitFor({ state: 'visible' })
    await page.setViewportSize({ width: 1440, height: 900 })
    await arrow.waitFor({ state: 'hidden' })
    assert.equal(
      await page.locator('[x-ref="filterRow"]').evaluate((row) => globalThis.getComputedStyle(row).paddingRight),
      '0px'
    )
  } finally {
    await filterBrowser.close()
  }
})

test('Review lists name the book first and keep the line breaks of the review', async () => {
  const save = (reviewText) =>
    fetch(service.baseUrl + '/xapi/books/save-review', {
      method: 'POST',
      headers: { Cookie: cookie },
      redirect: 'manual',
      body: new URLSearchParams({ bookId: 'book00000000001', reviewText }),
    })
  const original = (await html(bookPath))('textarea[name=reviewText]').val().trim()
  try {
    assert.equal((await save('첫 줄 <b>생각</b>\n\n둘째 문단')).status, 303)
    let $ = await html('/reviews?q=둘째 문단')
    const card = $('a[data-book-detail]')
    assert.equal(card.length, 1)
    assert.ok(card.text().trim().startsWith('테스트 책 1'))
    assert.equal(card.find('.whitespace-pre-line').text(), '첫 줄 <b>생각</b>\n\n둘째 문단')

    $ = await html('/xapi/reviews-more?offset=30')
    const moreCard = $('a[data-book-detail]').first()
    assert.ok(moreCard.text().trim().startsWith('테스트 책'), 'reviews loaded later look the same')
    assert.match(moreCard.find('.whitespace-pre-line').text(), /^저장된 감상평/)
  } finally {
    await save(original)
  }
})

test('Home offers to continue the most recently read book that can be opened', async () => {
  const setShelf = async (book, options) => {
    const response = await fetch(service.baseUrl + '/_test/shelf?' + new URLSearchParams({ book, ...options }), {
      method: 'POST',
    })
    assert.equal(response.status, 200, await response.text())
  }
  const books = ['book00000000001', 'book00000000002', 'book00000000003', 'finishedbook001']
  try {
    let $ = await html('/')
    assert.equal($('[data-continue-reading]').length, 0, 'nothing is offered before any book is read')

    await setShelf(books[0], { file: true, readAt: '2026-02-01T00:00:00Z' })
    await setShelf(books[1], { file: true, readAt: '2026-02-02T00:00:00Z', percent: 38 })
    await setShelf(books[2], { readAt: '2026-02-03T00:00:00Z' })
    await setShelf(books[3], { file: true, status: 'finished', readAt: '2026-02-04T00:00:00Z' })
    $ = await html('/')
    const card = $('[data-continue-reading]')
    assert.equal(card.length, 1)
    assert.equal(
      card.attr('href'),
      '/books/book00000000002/read',
      'books without a file or already finished are skipped'
    )
    for (const text of ['테스트 책 2', '38%', '이어 읽기']) assert.ok(card.text().includes(text), text)
  } finally {
    for (const book of books) await setShelf(book, { status: book === 'finishedbook001' ? 'finished' : 'reading' })
  }
})

test('Home counts every shelf book and points to the library when the chosen status is beyond the first 50', async () => {
  const $ = await html('/')
  const data = $('[x-data*="loadedShelfStatusCounts"]').attr('x-data')
  assert.match(data, /shelfStatusCounts: \{\s*queued: 0,\s*reading: 55,\s*finished: 1,/)
  assert.match(data, /loadedShelfStatusCounts: \{\s*queued: 0,\s*reading: 50,\s*finished: 0,/)

  const homeBrowser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const context = await homeBrowser.newContext()
    await context.route('https://**/*', (route) => route.abort())
    await context.addCookies(
      cookie.split('; ').map((entry) => {
        const separator = entry.indexOf('=')
        return { name: entry.slice(0, separator), value: entry.slice(separator + 1), url: service.baseUrl }
      })
    )
    await context.addInitScript(() =>
      globalThis.localStorage.setItem(
        'booklog.home.shelfFilters',
        JSON.stringify({ queued: false, reading: false, finished: true })
      )
    )
    const page = await context.newPage()
    await page.goto(service.baseUrl + '/')
    const link = page.getByRole('link', { name: '도서함에서 모두 보기' })
    await link.waitFor({ state: 'visible', timeout: 10000 })
    assert.equal(await link.getAttribute('href'), '/library?status=finished')
    assert.equal(await page.getByText('선택한 상태의 책이 없습니다.').isVisible(), false)

    const allContext = await homeBrowser.newContext({ viewport: { width: 390, height: 844 } })
    await allContext.route('https://**/*', (route) => route.abort())
    await allContext.addCookies(await context.cookies())
    const allPage = await allContext.newPage()
    await allPage.goto(service.baseUrl + '/')
    const endCard = allPage.getByRole('link', { name: '도서함에서 모두 보기' })
    await endCard.waitFor({ state: 'visible', timeout: 10000 })
    assert.equal(await endCard.getAttribute('href'), '/library')
    await endCard.scrollIntoViewIfNeeded()
    const cardBox = await endCard.boundingBox()
    const lastBookBox = await allPage.locator('article[data-shelf-status]').last().boundingBox()
    assert.ok(cardBox.x >= lastBookBox.x + lastBookBox.width, 'the card follows the last book')
    assert.ok(Math.abs(cardBox.height - lastBookBox.height) < 1, 'the card is as tall as a book')
  } finally {
    await homeBrowser.close()
  }
})

test('The popular page opens without waiting, loads rising books and the ranking separately, then serves both from cache', async () => {
  const resetCache = await fetch(service.baseUrl + '/_test/reset-popular-books-cache', { method: 'POST' })
  assert.equal(resetCache.status, 200)

  const first = await html('/popular')
  const menuLinks = first('#booklog-site-menu a')
    .map((_, element) => first(element).text().trim())
    .get()
  assert.equal(menuLinks[menuLinks.indexOf('EPUB 찾기') + 1], '인기 도서')
  assert.equal(first('h1').text().trim(), '인기 도서')
  assert.equal(first('[data-hot-book]').length, 0)
  assert.equal(first('#popular-hot').attr('hx-get'), '/xapi/popular-hot?tab=month')
  assert.equal(first('#popular-list').attr('hx-get'), '/xapi/popular-list?tab=month')

  const hot = await html('/xapi/popular-hot?tab=month')
  assert.equal(hot('h1').length, 0, 'the HTMX fragment has no page layout')
  assert.equal(hot('#popular-hot [data-hot-book]').length, 1)
  assert.match(hot('[data-hot-book]').text(), /급상승 책[\s\S]*순위 42계단 상승/)
  assert.deepEqual(
    first('a[href*="aladin.co.kr"], a[href*="kyobobook.co.kr"]')
      .map((_, element) => [first(element).attr('target'), first(element).attr('rel')])
      .get(),
    ['_blank', 'noopener noreferrer', '_blank', 'noopener noreferrer']
  )

  const list = await html('/xapi/popular-list?tab=month')
  const books = list('[data-popular-book]')
  assert.equal(list('h1').length, 0, 'the HTMX fragment has no page layout')
  assert.equal(books.length, 2, 'two editions of the same book count once')
  assert.equal(
    books.eq(0).find('[data-book-link]').attr('href'),
    '/books/finishedbook001?from=' + encodeURIComponent('/popular?tab=month')
  )
  assert.equal(books.eq(0).find('[data-book-link]').attr('target'), undefined)
  assert.match(books.eq(0).text(), /도서함에 있음[\s\S]*완독한 책[\s\S]*첫 저자[\s\S]*대출 4,999회/)
  assert.equal(books.eq(1).find('[data-book-link]').attr('href'), 'https://data4library.kr/bookV?isbn=9791100000002')
  assert.equal(books.eq(1).find('[data-book-link]').attr('target'), '_blank')
  assert.doesNotMatch(books.eq(1).text(), /도서함에 있음/)
  assert.equal(books.eq(0).find('button[aria-label="도서명 복사"]').attr('data-copy-text'), '완독한 책')

  const detail = await html(books.eq(0).find('[data-book-link]').attr('href'))
  assert.equal(detail('a[href="/popular?tab=month"]').first().text().trim(), '인기 도서로')
  assert.equal(detail('input[name="from"]').first().val(), '/popular?tab=month')

  const cached = await html('/popular')
  assert.equal(cached('#popular-list').attr('hx-get'), undefined)
  assert.equal(cached('[data-popular-book]').length, 2)
  assert.equal(cached('#popular-hot').attr('hx-get'), undefined)
  assert.equal(cached('[data-hot-book]').length, 1)
})

test('When the ranking cannot be loaded, the popular page still opens and explains the failure', async () => {
  const page = await html('/popular?tab=steady')
  assert.equal(page('nav[aria-label="인기 도서 기간"] a[aria-current="page"]').text().trim(), '스테디셀러')
  assert.equal(page('#popular-list').attr('hx-get'), '/xapi/popular-list?tab=steady')

  const list = await html('/xapi/popular-list?tab=steady')
  assert.match(list('#popular-list').text(), /지금은 목록을 불러오지 못했어요/)
  assert.equal(list('[data-popular-book]').length, 0)
})

test('Failed list requests tell the reader instead of doing nothing, and dialogs keep the page behind them still', async () => {
  const failingBrowser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const context = await failingBrowser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    })
    await context.route('https://**/*', (route) => route.abort())
    await context.addCookies(
      cookie.split('; ').map((entry) => {
        const separator = entry.indexOf('=')
        return { name: entry.slice(0, separator), value: entry.slice(separator + 1), url: service.baseUrl }
      })
    )
    const page = await context.newPage()
    page.setDefaultTimeout(10000)
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))

    let failMore = true
    await page.route('**/xapi/library-more**', (route) => (failMore ? route.abort() : route.continue()))
    await page.goto(service.baseUrl + '/library?q=테스트&status=reading&sort=title')
    const books = page.locator('a[data-book-detail]')
    const shownBefore = await books.count()
    const more = page.getByRole('link', { name: '더 보기', exact: true })
    const notice = page.locator('#library-more-control').getByRole('alert')
    await more.click()
    await notice.waitFor()
    assert.equal(await notice.textContent(), '목록을 더 불러오지 못했어요. 다시 눌러 주세요.')
    assert.equal(await books.count(), shownBefore)
    assert.equal(new URL(page.url()).searchParams.get('limit'), null)

    const failedAgain = page.waitForEvent('requestfailed')
    await more.click()
    await failedAgain
    await notice.waitFor()
    assert.equal(await page.locator('.booklog-request-error').count(), 1)

    failMore = false
    await more.click()
    await page.waitForFunction(
      (count) => globalThis.document.querySelectorAll('a[data-book-detail]').length > count,
      shownBefore
    )
    assert.equal(await page.locator('.booklog-request-error').count(), 0)

    await page.route('**/xapi/popular-list**', (route) => route.fulfill({ status: 500, body: 'error' }))
    await page.goto(service.baseUrl + '/popular?tab=steady')
    const listNotice = page.locator('#popular-list').getByRole('alert')
    await listNotice.waitFor()
    assert.equal(await listNotice.textContent(), '인기 도서를 불러오지 못했어요. 화면을 새로고침해 주세요.')
    assert.equal(await page.locator('#popular-list .i-lucide-loader-circle').count(), 0)

    await page.goto(service.baseUrl + '/')
    const filterSheet = page.getByRole('dialog', { name: '도서함 필터', exact: true })
    await page.getByRole('button', { name: '도서함 필터 열기', exact: true }).click()
    await filterSheet.waitFor()
    assert.deepEqual(
      await filterSheet.evaluate((dialog) => {
        const own = globalThis.getComputedStyle(dialog)
        const backdrop = globalThis.getComputedStyle(dialog, '::backdrop')
        return {
          dialog: own.overscrollBehaviorY,
          backdropOverflow: backdrop.overflowY,
          backdrop: backdrop.overscrollBehaviorY,
          // Safari 17.4 미만의 ::backdrop은 테마 변수를 못 받아, 변수를 쓰는 배경색 유틸리티는 투명해집니다.
          backdropColor: backdrop.backgroundColor,
        }
      }),
      { dialog: 'contain', backdropOverflow: 'hidden', backdrop: 'contain', backdropColor: 'rgba(0, 0, 0, 0.4)' }
    )
    assert.deepEqual(errors, [])
  } finally {
    await failingBrowser.close()
  }
})

test('The copy button puts the book title on the clipboard without opening the book', async () => {
  const copyBrowser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const context = await copyBrowser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] })
    await context.route('https://**/*', (route) => route.abort())
    await context.addCookies(
      cookie.split('; ').map((entry) => {
        const separator = entry.indexOf('=')
        return { name: entry.slice(0, separator), value: entry.slice(separator + 1), url: service.baseUrl }
      })
    )
    const page = await context.newPage()
    await page.goto(service.baseUrl + '/popular?tab=month')
    const list = page.locator('#popular-list')
    const copy = list.getByRole('button', { name: '도서명 복사' }).first()
    await copy.waitFor({ state: 'visible', timeout: 10000 })
    await copy.click()

    assert.equal(await page.evaluate(() => globalThis.navigator.clipboard.readText()), '완독한 책')
    await list.getByRole('button', { name: '도서명을 복사했습니다' }).first().waitFor({ timeout: 3000 })
    assert.equal(new URL(page.url()).pathname, '/popular')
    assert.equal(context.pages().length, 1)

    await page.locator('[data-hot-book]').getByRole('button', { name: '도서명 복사' }).click()
    assert.equal(await page.evaluate(() => globalThis.navigator.clipboard.readText()), '급상승 책')
  } finally {
    await copyBrowser.close()
  }
})

test('The early-morning job refreshes the lists inside PocketBase and the page then shows them at once', async () => {
  const response = await fetch(service.baseUrl + '/_test/popular-books-job', { method: 'POST' })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { 'list:month': true, 'list:steady': false, 'hot': true })

  const month = await html('/popular?tab=month')
  assert.equal(month('#popular-list').attr('hx-get'), undefined)
  assert.equal(month('[data-popular-book]').length, 2)

  const steady = await html('/xapi/popular-list?tab=steady')
  assert.match(steady('#popular-list').text(), /지금은 목록을 불러오지 못했어요/)
})

test('Push settings still save when the push service is blocked, and push turned on gets reminders that actually send', async () => {
  browser = browser || (await chromium.launch({ channel: 'chrome', headless: true }))
  const context = await browser.newContext()
  // 광고 차단기처럼 OneSignal CDN을 막은 상태입니다.
  await context.route('https://**/*', (route) => route.abort())
  await context.addCookies(
    cookie.split('; ').map((entry) => {
      const separator = entry.indexOf('=')
      return { name: entry.slice(0, separator), value: entry.slice(separator + 1), url: service.baseUrl }
    })
  )
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const saved = async () => (await fetch(service.baseUrl + '/_test/settings')).json()
  const reading = page.locator('#reading-reminder-cycle-input')
  const highlight = page.locator('#highlight-push-cycle-input')
  const weekly = page.locator('#weekly-reading-nudge-input')
  const push = page.locator('#push-enabled-input')
  const notice = page.locator('#push-notice')
  async function submit() {
    await page.evaluate(() => {
      window.__beforeSave = true
    })
    await page.getByRole('button', { name: '설정 저장' }).click()
    await page.waitForFunction(() => !window.__beforeSave && document.readyState === 'complete')
    assert.match(await page.locator('main').innerText(), /설정을 저장했습니다/)
  }

  assert.equal((await fetch(service.baseUrl + '/_test/settings?push=true', { method: 'POST' })).status, 200)
  await page.goto(service.baseUrl + '/settings')
  assert.equal(await reading.inputValue(), '3')
  assert.equal(await highlight.inputValue(), '7')
  assert.equal(await weekly.isChecked(), true)
  assert.match(await notice.innerText(), /받을 알림이 모두 꺼져 있어 기본 주기를 채웠습니다\. 저장하면 적용됩니다\./)
  await submit()
  assert.deepEqual(await saved(), { push: true, reading: 3, highlight: 7, weekly: true })

  // 이 기기는 구독되지 않았고 SDK도 막혔지만, 다른 설정만 바꾸는 저장은 막지 않습니다.
  await reading.fill('10')
  await submit()
  assert.equal((await saved()).reading, 10)

  await page.getByText('푸시 알림 사용', { exact: true }).click()
  assert.equal(await push.isChecked(), false)
  await submit()
  assert.equal((await saved()).push, false, 'push can be turned off without the push service')

  await reading.fill('')
  await highlight.fill('')
  await page.getByText('주간 독서 리마인더', { exact: true }).click()
  assert.equal(await weekly.isChecked(), false)
  await page.getByText('푸시 알림 사용', { exact: true }).click()
  assert.equal(await reading.inputValue(), '3', 'turning push on fills reminders that will send')
  assert.equal(await highlight.inputValue(), '7')
  assert.equal(await weekly.isChecked(), true)
  assert.match(await notice.innerText(), /기본 알림 주기를 채웠습니다/)

  // 이 기기에서 새로 켤 때는 실제 구독이 필요하므로, 구독할 수 없으면 이유를 알리고 저장하지 않습니다.
  await page.getByRole('button', { name: '설정 저장' }).click()
  await page.getByText('푸시 설정을 불러오지 못했습니다').waitFor({ timeout: 8000 })
  assert.equal((await saved()).push, false)
  assert.deepEqual(errors, [])
  await context.close()
})

test('Reviews and quotes saved at the same moment page through "more" without repeats or gaps', async () => {
  const signIn = await fetch(service.baseUrl + '/xapi/auth/sign-in', {
    method: 'POST',
    redirect: 'manual',
    body: new URLSearchParams({ email: 'tied@example.com', password: 'test-password-1234' }),
  })
  const tiedCookie = readCookieHeader(signIn.headers)
  assert.ok(tiedCookie)
  const tiedHtml = async (route) => {
    const response = await fetch(service.baseUrl + route, { headers: { Cookie: tiedCookie } })
    assert.equal(response.status, 200, route)
    return load(await response.text())
  }
  const reviewKeys = ($) =>
    $('a[data-book-detail]')
      .toArray()
      .map((link) => new URL($(link).attr('href'), service.baseUrl).pathname)
  const quoteKeys = ($) =>
    $('a[data-book-detail]')
      .toArray()
      .map((link) => new URL($(link).attr('href'), service.baseUrl).searchParams.get('highlight'))

  for (const [list, keys] of [
    ['reviews', reviewKeys],
    ['highlights', quoteKeys],
  ]) {
    const first = keys(await tiedHtml('/' + list))
    const more = keys(await tiedHtml('/xapi/' + list + '-more?offset=30'))
    const full = keys(await tiedHtml('/' + list + '?limit=60'))
    assert.equal(first.length, 30, list + ' first page')
    assert.equal(more.length, 25, list + ' more page')
    assert.equal(new Set([...first, ...more]).size, 55, list + ' first page and "more" share no record')
    assert.deepEqual([...first, ...more], full, list + ' "more" continues exactly where the first page stopped')
  }
})

test('A wrong password stays on sign-in with a reason, email case is ignored, and sign-out really ends the session', async () => {
  const signIn = (email, password) =>
    fetch(service.baseUrl + '/xapi/auth/sign-in', {
      method: 'POST',
      redirect: 'manual',
      body: new URLSearchParams({ email, password }),
    })
  const followFlash = async (response) => {
    const location = new URL(response.headers.get('location'), service.baseUrl)
    const page = await fetch(location, { headers: { Cookie: readCookieHeader(response.headers) || '' } })
    return { pathname: location.pathname, text: load(await page.text())('body').text() }
  }

  for (const [email, password] of [
    ['reader@example.com', 'wrong-password-0000'],
    ['nobody@example.com', 'test-password-1234'],
    ['', 'test-password-1234'],
    ['reader@example.com', ''],
  ]) {
    const failed = await signIn(email, password)
    assert.equal(failed.status, 303, email + ' / ' + password)
    assert.equal(readCookieHeader(failed.headers), '', 'a failed sign-in hands out no session')
    const shown = await followFlash(failed)
    assert.equal(shown.pathname, '/auth', 'a failed sign-in stays on the sign-in page')
    assert.doesNotMatch(shown.text, /로그인 완료/)
  }
  assert.match((await followFlash(await signIn('', 'x'))).text, /이메일이 필요합니다/)
  assert.match((await followFlash(await signIn('reader@example.com', ''))).text, /비밀번호가 필요합니다/)

  const signedIn = await signIn('  Reader@Example.COM ', 'test-password-1234')
  assert.equal(new URL(signedIn.headers.get('location'), service.baseUrl).pathname, '/')
  const session = readCookieHeader(signedIn.headers)
  assert.ok(session, 'an email typed with capitals and spaces still signs in')
  const library = await fetch(service.baseUrl + '/library', { headers: { Cookie: session }, redirect: 'manual' })
  assert.equal(library.status, 200)

  // 링크나 미리 불러오기로 열린 GET은 로그아웃시키지 않습니다.
  const linkVisit = await fetch(service.baseUrl + '/xapi/auth/sign-out', {
    headers: { Cookie: session },
    redirect: 'manual',
  })
  assert.equal(linkVisit.status, 303)
  assert.equal(readCookieHeader(linkVisit.headers), '', 'a plain visit does not touch the session cookie')

  const signedOut = await fetch(service.baseUrl + '/xapi/auth/sign-out', {
    method: 'POST',
    headers: { Cookie: session },
    redirect: 'manual',
  })
  assert.equal(new URL(signedOut.headers.get('location'), service.baseUrl).pathname, '/auth')
  const cleared = signedOut.headers.getSetCookie().join('\n')
  assert.match(cleared, /Max-Age=0|Expires=Thu, 01 Jan 1970/i, 'sign-out tells the browser to drop the session')
  const afterBrowser = readCookieHeader(signedOut.headers)
  const afterSignOut = await fetch(service.baseUrl + '/library', {
    headers: { Cookie: afterBrowser || '' },
    redirect: 'manual',
  })
  assert.equal(afterSignOut.status, 303)
  assert.equal(new URL(afterSignOut.headers.get('location'), service.baseUrl).pathname, '/auth')
})
