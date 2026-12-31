import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
import { startDeario } from './deario-service.mjs'

const service = await startDeario({ port: 18129 })
let browser
try {
  browser = await chromium.launch({ channel: 'chrome' })
  const page = await browser.newPage({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true })
  page.setDefaultTimeout(5000)
  const errors = []
  const optionalAssets = []
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (/\/vendor\/(flatpickr|marked)-/.test(path)) optionalAssets.push(path)
  })
  page.on('pageerror', (err) => errors.push(err.message))
  await page.route('**/*', (route) =>
    route
      .request()
      .url()
      .startsWith(service.baseUrl + '/')
      ? route.continue()
      : route.abort()
  )
  async function checkIcons() {
    const missing = await page
      .locator('svg.icon use')
      .evaluateAll((icons) =>
        icons
          .map((icon) => icon.getAttribute('href'))
          .filter((href) => !href || !globalThis.document.querySelector(href))
      )
    assert.deepEqual(missing, [])
  }
  async function visit(path) {
    await page.goto(service.baseUrl + path)
    assert.equal(await page.locator('dialog:not([closedby="any"])').count(), 0, path)
    const fits = await page.locator('html').evaluate((root) => root.scrollWidth <= root.clientWidth)
    assert.equal(fits, true, path)
    await checkIcons()
  }
  await visit('/sign-in')
  await visit('/sign-up')
  const user = await service.signUp('paper@example.com')
  await page.context().addCookies([...user.cookies].map(([name, value]) => ({ name, value, url: service.baseUrl })))
  await visit('/?date=20260105')
  const input = page.locator('[data-deario-diary-input]')
  const touch = await page.context().newCDPSession(page)
  assert.ok(await input.evaluate((field) => field.matches(':focus:read-write')))
  // 첫 포커스에서 키보드가 올라오면 보이는 영역만 줄어든다.
  const beforeKeyboard = await input.boundingBox()
  await page.evaluate(() => {
    const viewport = globalThis.visualViewport
    Object.defineProperty(viewport, 'height', { configurable: true, value: viewport.height - 300 })
    viewport.dispatchEvent(new globalThis.Event('resize'))
  })
  assert.deepEqual(await input.boundingBox(), beforeKeyboard, '키보드가 올라와도 입력창 높이 유지')
  await page.evaluate(() => {
    delete globalThis.visualViewport.height
    globalThis.visualViewport.dispatchEvent(new globalThis.Event('resize'))
  })
  await swipeDiary(-140)
  await page.waitForSelector('[data-deario-date="20260106"]')
  assert.ok(!(await input.evaluate((field) => field.matches(':focus'))))
  await visit('/?date=20260105')
  const outline = () => input.evaluate((field) => globalThis.getComputedStyle(field).outlineStyle)
  await input.tap()
  assert.equal(await outline(), 'none')
  await page.keyboard.press('Shift+Tab')
  assert.equal(await outline(), 'none')
  await page.keyboard.press('Tab')
  assert.equal(await outline(), 'none')
  await input.click()
  await page.keyboard.type('test')
  assert.equal(await outline(), 'none')
  const shortEntry = '짧은 일기입니다.\n두 번째 줄입니다.'
  await input.fill(shortEntry)
  await page.locator('[data-deario-save]').click()
  await page.locator('[data-deario-save][aria-label="저장됨"]').waitFor()
  async function checkDiaryLayout(width, height) {
    await input.waitFor()
    await page.evaluate(() => globalThis.document.fonts.ready.then(() => true))
    assert.equal(await input.inputValue(), shortEntry)
    const overflow = await page.locator('html').evaluate((root) => root.scrollHeight - root.clientHeight)
    assert.equal(overflow, 0, `일기 화면 세로 스크롤: ${width}x${height}`)
    const tools = await page.locator('.day-tools').boundingBox()
    const nav = await page.locator('.diary-nav').boundingBox()
    assert.ok(Math.abs(nav.y + nav.height - height) <= 1, '하단 메뉴가 화면 끝에 맞아야 한다')
    assert.ok(await input.evaluate((field) => field.clientHeight > 0 && field.scrollHeight <= field.clientHeight))
    assert.ok(tools.y + tools.height <= nav.y + 1, '하단 메뉴가 작성 도구를 가리지 않아야 한다')
    return input.boundingBox()
  }
  for (const [width, height] of [
    [360, 700],
    [360, 640],
    [360, 780],
    [384, 832],
    [412, 915],
    [360, 740],
  ]) {
    await page.setViewportSize({ width, height })
    // 화면 크기가 바뀐 뒤 VisualViewport의 resize 처리가 끝나야 위치를 비교할 수 있다.
    await page.evaluate(
      () => new Promise((resolve) => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve)))
    )
    const before = await checkDiaryLayout(width, height)
    await page.reload()
    assert.deepEqual(await checkDiaryLayout(width, height), before, '새로고침 후 입력창 위치와 높이 유지')
  }
  assert.deepEqual(
    await input.evaluate((field) => [field.matches(':focus'), field.selectionStart, field.selectionEnd]),
    [true, shortEntry.length, shortEntry.length],
    '첫 포커스는 마지막 글자 뒤에 커서를 둔다'
  )
  const nav = page.locator('.diary-nav')
  const initial = await input.boundingBox()
  // Android 새로고침 직후 보이는 영역만 레이아웃보다 작은 상황을 모사한다.
  await page.evaluate(() => {
    const viewport = globalThis.visualViewport
    Object.defineProperty(viewport, 'height', { configurable: true, value: viewport.height - 56 })
    globalThis.dispatchEvent(new globalThis.Event('pageshow'))
  })
  await checkDiaryLayout(360, 684)
  await page.evaluate(() => {
    const viewport = globalThis.visualViewport
    delete viewport.height
    viewport.dispatchEvent(new globalThis.Event('resize'))
  })
  assert.deepEqual(await checkDiaryLayout(360, 740), initial)
  await nav.evaluate((el) => el.style.setProperty('padding-bottom', 'calc(0.25rem + 24px)'))
  const resized = await checkDiaryLayout(360, 740)
  assert.equal(resized.y, initial.y)
  assert.equal(resized.height, initial.height - 24)
  await nav.evaluate((el) => el.style.removeProperty('padding-bottom'))
  const toolsBeforeFocus = await page.locator('.day-tools').boundingBox()
  await input.fill('긴 일기\n'.repeat(80))
  assert.deepEqual(await page.locator('.day-tools').boundingBox(), toolsBeforeFocus)
  assert.ok(await input.evaluate((field) => field.scrollHeight > field.clientHeight))
  assert.ok(await page.locator('html').evaluate((root) => root.scrollHeight === root.clientHeight))
  await input.fill('오늘의 일기')
  await page.locator('[data-deario-save] use[href="#icon-edit"]').waitFor({ state: 'attached' })
  await page.locator('#next-day').click()
  await page.waitForSelector('[data-deario-date="20260106"]')
  await page.locator('#prev-day').click()
  await page.waitForSelector('[data-deario-date="20260105"]')
  assert.equal(await input.inputValue(), '오늘의 일기')
  await checkIcons()
  async function swipeDiary(dx, dy = 0) {
    const box = await input.boundingBox()
    const x = box.x + (box.width - dx) / 2
    const y = box.y + (box.height - dy) / 2
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx, y: y + dy }] })
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  await swipeDiary(-65)
  await swipeDiary(-140, 65)
  await input.tap()
  await swipeDiary(-140)
  assert.ok(await input.evaluate((el) => el.matches(':focus')))
  await input.blur()
  assert.equal(await input.inputValue(), '오늘의 일기')
  await swipeDiary(-140)
  await page.waitForSelector('[data-deario-date="20260106"]')
  await swipeDiary(140)
  await page.waitForSelector('[data-deario-date="20260105"]')
  await touch.detach()
  await page.locator('[data-deario-save] use[href="#icon-check"]').waitFor({ state: 'attached' })
  assert.deepEqual(optionalAssets, [], '달력과 마크다운은 처음 사용할 때까지 요청하지 않는다')
  await page.route('**/vendor/flatpickr-*-ko.*.js', (route) => route.abort(), { times: 1 })
  await page.locator('[data-deario-date-chip]').tap()
  await page.locator('#calendar-picker').getByText('달력을 불러오지 못했습니다.', { exact: false }).waitFor()
  await page.keyboard.press('Escape')
  for (const id of [
    'calendar-dialog',
    'diary-list-dialog',
    'menu-dialog',
    'search-dialog',
    'cbt-dialog',
    'diary-image-dialog',
  ]) {
    await page
      .locator('[data-ui="#' + id + '"]:visible')
      .first()
      .tap()
    const dialog = page.locator('#' + id + '[open]')
    await dialog.waitFor()
    if (id === 'cbt-dialog') {
      assert.equal(await dialog.locator('ol li').count(), 6)
      assert.equal(await dialog.locator('ul li').count(), 4)
      await dialog.evaluate((el) => (el.scrollTop = el.scrollHeight))
      const lastExample = await dialog.locator('ul p').last().boundingBox()
      const title = await dialog.locator('.diary-panel-title').boundingBox()
      assert.ok(lastExample.y >= title.y + title.height)
      const panel = await dialog.boundingBox()
      assert.ok(lastExample.y + lastExample.height <= panel.y + panel.height, '대화 자기 점검 마지막 예시가 보인다')
    }
    if (id === 'calendar-dialog') await dialog.locator('.flatpickr-day.selected').first().waitFor()
    if (id === 'diary-list-dialog') await dialog.locator('a').first().waitFor()
    if (id === 'search-dialog') {
      await dialog.locator('[name=q]').fill('오늘의')
      await dialog.locator('button[type=submit]').tap()
      await dialog.locator('#search-result a[href="/?date=20260105"]').waitFor()
    }
    await dialog.locator('[data-ui]').first().tap()
    await dialog.waitFor({ state: 'hidden' })
  }
  assert.equal(
    optionalAssets.filter((path) => path.includes('flatpickr-4.6.13.min.') && path.endsWith('.js')).length,
    1
  )
  assert.equal(optionalAssets.filter((path) => path.includes('flatpickr-4.6.13-ko.')).length, 2)
  assert.equal(optionalAssets.filter((path) => path.includes('marked-')).length, 0)
  const saved = await user.post('/api/diary/ai-save', { 'date': '20260105', 'ai-feedback': '**오늘의 기록**' })
  assert.equal(saved.status, 200)
  await page.route('**/vendor/marked-*.js', (route) => route.abort(), { times: 1 })
  const aiButton = page.locator('#ai-feedback-action')
  await aiButton.tap()
  const menu = page.locator('#ai-feedback:popover-open')
  await menu.waitFor()
  const box = await menu.boundingBox()
  const trigger = await aiButton.boundingBox()
  assert.ok(box.y >= 0 && box.y + box.height <= trigger.y)
  assert.ok(Math.abs(box.x + box.width - trigger.x - trigger.width) < 1)
  await input.focus()
  await page.keyboard.press('Escape')
  await page.locator('#ai-feedback').waitFor({ state: 'hidden' })
  await aiButton.tap()
  await page.locator('#ai-feedback').waitFor()
  await page.touchscreen.tap(5, 5)
  await page.locator('#ai-feedback').waitFor({ state: 'hidden' })
  for (const attempt of [1, 2]) {
    await page.locator('#ai-feedback-action').tap()
    await page.getByRole('button', { name: '다시보기' }).tap()
    assert.equal(await menu.count(), 0)
    const dialog = page.locator('#ai-feedback-dialog[open]')
    if (attempt === 1) {
      await dialog.locator('#ai-feedback-markdown[style]').waitFor()
      assert.equal(await dialog.locator('#ai-feedback-markdown').textContent(), '**오늘의 기록**')
    } else {
      await dialog.locator('#ai-feedback-markdown strong').waitFor()
    }
    await dialog.locator('#ai-feedback-title').tap()
    assert.ok(await dialog.isVisible())
    if (attempt === 1) await page.keyboard.press('Escape')
    else await page.touchscreen.tap(5, 5)
    await dialog.waitFor({ state: 'hidden', timeout: 1500 })
  }
  for (const [action, label] of [
    ['칭찬받기', '작성 중'],
    ['그림일기', '그리는 중'],
  ]) {
    const pending = Promise.withResolvers()
    await page.route('**/xapi/diary/ai-generate', pending.resolve, { times: 1 })
    const tools = page.locator('.day-tools')
    const height = (await tools.boundingBox()).height
    await aiButton.tap()
    await menu.getByRole('button', { name: action }).tap()
    const route = await pending.promise
    if (action === '칭찬받기') await page.waitForTimeout(5100)
    assert.ok(await aiButton.isDisabled())
    assert.ok(await aiButton.locator('#feedback-loading').isVisible())
    assert.equal((await aiButton.innerText()).trim(), label)
    assert.equal((await tools.boundingBox()).height, height)
    if (action === '칭찬받기') {
      const body = await page.locator('#ai-feedback-content').evaluate((el) => el.outerHTML)
      await route.fulfill({ contentType: 'text/html', body })
      await page.locator('#ai-feedback-dialog[open]').waitFor()
      await page.keyboard.press('Escape')
    } else {
      await route.abort()
    }
    await page.locator('#ai-feedback-action:enabled').waitFor()
    assert.equal((await aiButton.innerText()).trim(), '일기요정')
  }
  await page.locator('#prev-day').tap()
  await page.locator('[data-deario-date="20260104"] [data-deario-diary-input]:read-write').waitFor()
  await input.fill('전날 일기')
  await page.locator('[data-deario-save]').click()
  await page.locator('[data-deario-save][aria-label="저장됨"]').waitFor()
  await visit('/settings')
  await page.locator('[data-ui="#pin-dialog"]:visible').click()
  await page.locator('#pin-dialog[open]').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('input[type=checkbox][x-bind\\:checked]').check()
  for (const date of ['20250801', '20250901', '20251001', '20251101', '20251201', '20260104', '20260105']) {
    const response = await user.post('/api/diary/mood', { date, mood: '1' })
    assert.equal(response.status, 200)
  }
  await visit('/statistic')
  const map = page.locator('.mood-map')
  assert.equal(await map.locator('tbody td').count(), 30)
  assert.ok(await map.evaluate((el) => el.scrollWidth <= el.clientWidth))
  const colors = await map
    .locator('tbody tr:first-child td')
    .evaluateAll((cells) => cells.map((cell) => globalThis.getComputedStyle(cell).backgroundColor))
  assert.notEqual(colors[0], colors[5])
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
  await page.setViewportSize({ width: 1280, height: 820 })
  await visit('/')
  await page.locator('[data-deario-date-chip]').click()
  await page.locator('.flatpickr-day.selected').first().waitFor()
  assert.ok(optionalAssets.some((path) => path.includes('flatpickr-4.6.13-dark.')))
  assert.deepEqual(errors, [])
  console.log('Deario browser smoke passed')
} finally {
  await browser?.close()
  await service.stop()
}
