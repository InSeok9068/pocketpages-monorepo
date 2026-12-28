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
    const before = await checkDiaryLayout(width, height)
    await page.reload()
    assert.deepEqual(await checkDiaryLayout(width, height), before, '새로고침 후 입력창 위치와 높이 유지')
  }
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
  await page.locator('[data-deario-save] use[href="#icon-check"]').waitFor({ state: 'attached' })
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
  await visit('/settings')
  await page.locator('[data-ui="#pin-dialog"]:visible').click()
  await page.locator('#pin-dialog[open]').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('input[type=checkbox][x-bind\\:checked]').check()
  await visit('/statistic')
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
  await page.setViewportSize({ width: 1280, height: 820 })
  await visit('/')
  assert.deepEqual(errors, [])
  console.log('Deario browser smoke passed')
} finally {
  await browser?.close()
  await service.stop()
}
