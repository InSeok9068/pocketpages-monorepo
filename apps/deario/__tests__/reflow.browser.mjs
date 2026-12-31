import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
import { startDeario } from './deario-service.mjs'

const service = await startDeario({ port: 18139 })
let browser
try {
  browser = await chromium.launch({ channel: 'chrome' })
  const page = await browser.newPage({ viewport: { width: 360, height: 700 }, isMobile: true, hasTouch: true })
  page.setDefaultTimeout(5000)
  await page.route('**/*', (route) =>
    route
      .request()
      .url()
      .startsWith(service.baseUrl + '/')
      ? route.continue()
      : route.abort()
  )
  const user = await service.signUp('reflow@example.com')
  await page.context().addCookies([...user.cookies].map(([name, value]) => ({ name, value, url: service.baseUrl })))
  await page.goto(service.baseUrl + '/?date=20261225')
  const input = page.locator('[data-deario-diary-input]')
  const tools = page.locator('.day-tools')
  const nav = page.locator('.diary-nav')
  const session = await page.context().newCDPSession(page)

  async function checkLayout(size, viewportHeight) {
    await page.evaluate(
      () => new Promise((resolve) => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve)))
    )
    const metrics = await input.evaluate((field) => {
      const root = field.ownerDocument.documentElement
      return {
        font: parseFloat(globalThis.getComputedStyle(root).fontSize),
        height: field.clientHeight,
        overflow: root.scrollWidth - root.clientWidth,
        pageHeight: root.scrollHeight,
      }
    })
    console.log(page.viewportSize(), metrics)
    assert.equal(metrics.font, size)
    assert.equal(metrics.overflow, 0)
    assert.ok(metrics.height >= size * 1.9 * 4)
    const rows = await page
      .locator('.day-heading, .day-page, .day-mood, .day-tools, .diary-nav')
      .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()))
    assert.equal(rows.length, 5)
    for (let i = 1; i < rows.length; i++) assert.ok(rows[i - 1].bottom <= rows[i].top + 1)
    if (size === 16) {
      assert.equal(metrics.pageHeight, page.viewportSize().height)
      assert.ok(Math.abs(rows.at(-1).bottom - viewportHeight) <= 1)
    } else {
      assert.ok(metrics.pageHeight > page.viewportSize().height)
      await nav.scrollIntoViewIfNeeded()
      const box = await nav.boundingBox()
      assert.ok(box.y + box.height <= page.viewportSize().height + 1)
      await page.evaluate(() => globalThis.scrollTo(0, 0))
    }
  }

  for (const [width, height] of [
    [360, 640],
    [360, 780],
    [360, 700],
    [384, 832],
    [412, 915],
    [360, 740],
  ]) {
    await page.setViewportSize({ width, height })
    await checkLayout(16, height)
  }
  await page.evaluate(() => {
    Object.defineProperty(globalThis.visualViewport, 'height', { configurable: true, value: 684 })
    globalThis.dispatchEvent(new globalThis.Event('pageshow'))
  })
  await checkLayout(16, 684)
  const before = [await tools.boundingBox(), await nav.boundingBox()]
  await input.fill('긴 일기\n'.repeat(80))
  assert.deepEqual([await tools.boundingBox(), await nav.boundingBox()], before)
  assert.ok(await input.evaluate((el) => el.scrollHeight > el.clientHeight))
  await input.fill('')
  await page.reload()
  await page.setViewportSize({ width: 360, height: 700 })
  await session.send('Page.setFontSizes', { fontSizes: { standard: 21 } })
  await checkLayout(21)
  await session.send('Page.setFontSizes', { fontSizes: { standard: 16 } })
  for (const width of [360, 320]) {
    await page.setViewportSize({ width, height: 700 })
    for (const size of [24, 32]) {
      await page.locator('html').evaluate((root, px) => (root.style.fontSize = px + 'px'), size)
      await checkLayout(size)
    }
  }
  await page.locator('#ai-feedback-action').click()
  const menu = page.locator('#ai-feedback')
  await menu.waitFor()
  const bounds = await menu.boundingBox()
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= page.viewportSize().width)
  assert.ok(await menu.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await page.keyboard.press('Escape')
  // 입력창은 테두리 대신 아래쪽 선 색으로 포커스를 표시한다.
  const lineColor = () => page.locator('.day-page').evaluate((el) => globalThis.getComputedStyle(el).borderBottomColor)
  await input.blur()
  const blurred = await lineColor()
  await input.focus()
  assert.notEqual(await lineColor(), blurred)
} finally {
  await browser?.close()
  await service.stop()
}
