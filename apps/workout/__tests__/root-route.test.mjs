import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { load } from 'cheerio'
import { chromium, expect } from '@playwright/test'

import { startService } from '@pocketpages/test-support/service-harness'

let service

before(async () => {
  service = await startService({
    serviceName: 'workout',
  })
})

after(async () => {
  if (service) {
    await service.stop()
  }
})

test('GET / returns the workout home page', async () => {
  const response = await fetch(`${service.baseUrl}/`)
  const body = await response.text()
  const $ = load(body)

  assert.equal(response.status, 200)
  assert.equal($('h1').first().text().trim(), 'workout')
  assert.equal($('#routine-form').length, 1)
})

test('configured sets persist and run through demos, rest, and completion', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 740 }, reducedMotion: 'reduce' })
    await page.clock.install()
    await page.goto(service.baseUrl)

    const first = page.getByRole('group', { name: '운동 1' })
    const second = page.getByRole('group', { name: '운동 2' })
    await page.getByRole('button', { name: '운동 추가' }).click()
    await page.getByRole('group', { name: '운동 3' }).getByLabel('운동', { exact: true }).selectOption('push-up')
    await page.getByRole('button', { name: '운동 3 삭제' }).click()
    await first.getByLabel('세트').fill('0')
    await page.getByRole('button', { name: '루틴 시작' }).click()
    await expect(page.getByRole('heading', { name: '내 루틴' })).toBeVisible()
    await first.getByLabel('세트').fill('2')
    await first.getByLabel('횟수').fill('7')
    await first.getByLabel('휴식(초)').fill('2')
    await second.getByLabel('유지 시간(초)').fill('1')
    await page.getByRole('button', { name: '루틴 저장' }).click()
    await expect(page.getByRole('status')).toHaveText('이 브라우저에 루틴을 저장했어요.')
    await page.reload()
    await expect(first.getByLabel('횟수')).toHaveValue('7')
    await expect(second.getByLabel('유지 시간(초)')).toHaveValue('1')

    const phase = page.locator('#phase-title')
    await page.getByRole('button', { name: '루틴 시작' }).click()
    await expect(phase).toHaveText('스쿼트 시범')
    await expect(page.locator('svg[data-demo="squat"]')).toBeVisible()
    await expect(page.locator('svg[data-demo="squat"] .pose-start')).toHaveCSS('animation-name', 'none')
    await page.getByRole('button', { name: '운동 시작' }).click()
    await expect(page.locator('#phase-instruction')).toContainText('7회')
    await page.getByRole('button', { name: '세트 완료' }).click()
    await expect(phase).toHaveText('휴식')
    await page.clock.fastForward(2200)
    await expect(phase).toHaveText('스쿼트')
    await expect(page.locator('#session-progress')).toContainText('세트 2 / 2')
    await page.getByRole('button', { name: '세트 완료' }).click()
    await page.getByRole('button', { name: '휴식 건너뛰기' }).click()
    await expect(phase).toHaveText('플랭크 시범')
    await expect(page.locator('svg[data-demo="plank"]')).toBeVisible()
    await page.getByRole('button', { name: '운동 시작' }).click()
    await page.clock.fastForward(1200)
    await expect(phase).toHaveText('루틴 완료')
    await page.getByRole('button', { name: '내 루틴으로' }).click()
    await expect(first.getByLabel('횟수')).toHaveValue('7')
  } finally {
    await browser.close()
  }
})
