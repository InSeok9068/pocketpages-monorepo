import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { after, before, test } from 'node:test'
import { load } from 'cheerio'
import { chromium, expect } from '@playwright/test'

import { startService } from '@pocketpages/test-support/service-harness'

let service

function readRecords(page) {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const open = globalThis.indexedDB.open('workout')
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const request = open.result.transaction('completed-workouts').objectStore('completed-workouts').getAll()
          request.onerror = () => reject(request.error)
          request.onsuccess = () => {
            open.result.close()
            resolve(request.result)
          }
        }
      })
  )
}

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
  assert.equal($('title').text(), '운동')
  assert.equal($('h1').first().text().trim(), '운동 시작')
  assert.equal($('#routine-form').length, 1)
})

test('the workout manifest and install icons are served from the home page', async () => {
  const response = await fetch(`${service.baseUrl}/`)
  const $ = load(await response.text())
  const manifestResponse = await fetch(new URL($('link[rel="manifest"]').attr('href'), response.url))
  assert.equal(manifestResponse.status, 200)
  const manifest = await manifestResponse.json()
  assert.equal(manifest.name, '운동')
  assert.equal(manifest.short_name, '운동')
  assert.equal(manifest.start_url, '/')
  assert.equal(manifest.display, 'standalone')
  assert.ok(manifest.icons.some((icon) => icon.purpose === 'maskable'))

  for (const icon of manifest.icons) {
    const iconResponse = await fetch(new URL(icon.src, manifestResponse.url))
    assert.equal(iconResponse.status, 200)
    assert.equal(iconResponse.headers.get('content-type')?.split(';')[0], icon.type)
    if (icon.type === 'image/png') {
      const bytes = Buffer.from(await iconResponse.arrayBuffer())
      assert.equal(`${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`, icon.sizes)
    }
  }
})

test('concurrent module requests are all served', async () => {
  const paths = [
    'workout',
    'workout-editor',
    'workout-records',
    'workout-toast',
    'workout-store',
    'workout-device',
    'workout-backup',
    'workout-exercises',
    'workout-presets',
    'workout-session',
    'workout-speech',
  ].map((name) => `/assets/${name}.js`)
  const statuses = new Set()
  for (let round = 0; round < 200; round += 1) {
    await Promise.all(
      paths.map(async (path) => {
        const response = await fetch(`${service.baseUrl}${path}`)
        await response.arrayBuffer()
        statuses.add(response.status)
      })
    )
  }
  assert.deepEqual([...statuses], [200])
})

test('mobile users create, save, edit and run separate routines', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({
      viewport: { width: 320, height: 700 },
      isMobile: true,
      hasTouch: true,
      reducedMotion: 'reduce',
    })
    await page.clock.install()
    await page.goto(service.baseUrl)

    const nav = page.getByRole('navigation', { name: '주 메뉴' })
    await expect(nav.getByRole('link', { name: '운동' })).toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('heading', { name: '운동 시작' })).toBeVisible()
    await nav.getByRole('link', { name: '기록' }).click()
    await expect(page.getByText('아직 완료한 운동이 없어요.')).toBeVisible()
    await nav.getByRole('link', { name: '루틴' }).click()
    await expect(nav.getByRole('link', { name: '루틴' })).toHaveAttribute('aria-current', 'page')
    await expect(page.locator('#routine-form')).toBeHidden()
    await page.getByRole('button', { name: '새 루틴 만들기' }).click()
    await expect(page.getByRole('heading', { name: '루틴 만들기' })).toBeFocused()
    assert.equal(await page.evaluate(() => globalThis.document.documentElement.scrollWidth), 320)
    await page.getByLabel('루틴 이름').fill('저녁 홈트')

    const first = page.getByRole('group', { name: '운동 1' })
    const second = page.getByRole('group', { name: '운동 2' })
    await expect(first.locator('summary')).toHaveText('새 운동')
    await expect(first.getByLabel('운동', { exact: true })).toHaveValue('')
    await expect(first.getByLabel('세트', { exact: true })).toBeHidden()
    await page.getByRole('button', { name: '루틴 등록' }).click()
    await expect(first.getByLabel('운동', { exact: true })).toBeFocused()
    await expect(page.getByRole('heading', { name: '루틴 만들기' })).toBeVisible()
    await first.getByLabel('운동', { exact: true }).selectOption('squat')
    await expect(first.getByLabel('세트', { exact: true })).toHaveValue('3')
    await expect(first.getByLabel('세트 사이 휴식(초)', { exact: true })).toHaveValue('60')
    await expect(first.getByLabel('다음 운동 전 휴식(초)', { exact: true })).toHaveValue('60')
    await page.getByRole('button', { name: '운동 추가' }).click()
    await expect(second.getByLabel('운동', { exact: true })).toHaveValue('')
    await second.getByLabel('운동', { exact: true }).selectOption('plank')
    await page.getByRole('button', { name: '운동 추가' }).click()
    await page.getByRole('group', { name: '운동 3' }).getByLabel('운동', { exact: true }).selectOption('push-up')
    await page.getByRole('button', { name: '운동 3 삭제' }).click()
    await expect(first.locator('details')).not.toHaveAttribute('open')
    await first.locator('summary').click()
    await first.getByLabel('세트', { exact: true }).fill('0')
    await first.locator('summary').click()
    await page.getByRole('button', { name: '루틴 등록' }).click()
    await expect(page.getByRole('heading', { name: '루틴 만들기' })).toBeVisible()
    await expect(first.getByLabel('세트', { exact: true })).toBeFocused()
    await first.getByRole('button', { name: '세트 늘리기' }).click()
    await first.getByRole('button', { name: '세트 늘리기' }).click()
    await expect(first.locator('summary')).toHaveText('스쿼트 2세트 × 20회')
    await first.getByLabel('횟수', { exact: true }).fill('7')
    await expect(first.getByLabel('1회 시간(초)', { exact: true })).toHaveValue('3')
    await first.getByLabel('1회 시간(초)', { exact: true }).fill('1')
    await first.getByLabel('세트 사이 휴식(초)', { exact: true }).fill('2')
    await first.getByLabel('다음 운동 전 휴식(초)', { exact: true }).fill('4')
    await second.locator('summary').click()
    await expect(second.getByLabel('세트', { exact: true })).toHaveValue('2')
    await expect(second.getByLabel('세트 사이 휴식(초)', { exact: true })).toHaveValue('45')
    await expect(second.getByLabel('다음 운동 전 휴식(초)', { exact: true })).toHaveValue('30')
    await second.getByLabel('세트', { exact: true }).fill('1')
    await second.getByLabel('유지 시간(초)', { exact: true }).fill('1')
    await expect(second.getByLabel('1회 시간(초)', { exact: true })).toBeHidden()
    await page.getByRole('button', { name: '루틴 등록' }).click()
    await expect(page.locator('#toast')).toHaveText('이 브라우저에 루틴을 저장했어요.')
    await page.getByRole('button', { name: '새 루틴 만들기' }).click()
    await page.getByLabel('루틴 이름').fill('아침 홈트')
    await page.locator('select[name="exercise"]').selectOption('squat')
    await first.getByLabel('1회 시간(초)', { exact: true }).fill('0')
    await page.getByRole('button', { name: '루틴 등록' }).click()
    await expect(page.getByRole('article', { name: '아침 홈트' })).toBeVisible()
    await page.reload()

    const evening = page.getByRole('article', { name: '저녁 홈트' })
    await evening.getByRole('button', { name: '수정' }).click()
    await expect(first.locator('summary')).toHaveText('스쿼트 2세트 × 7회')
    await first.locator('summary').click()
    await second.locator('summary').click()
    await expect(first.getByLabel('횟수', { exact: true })).toHaveValue('7')
    await expect(first.getByLabel('1회 시간(초)', { exact: true })).toHaveValue('1')
    await expect(first.getByLabel('세트 사이 휴식(초)', { exact: true })).toHaveValue('2')
    await expect(first.getByLabel('다음 운동 전 휴식(초)', { exact: true })).toHaveValue('4')
    await expect(second.getByLabel('유지 시간(초)', { exact: true })).toHaveValue('1')
    await first.getByLabel('횟수', { exact: true }).fill('9')
    await page.getByRole('button', { name: '변경 저장' }).click()
    await expect(page.getByRole('article')).toHaveCount(2)

    await nav.getByRole('link', { name: '운동' }).click()
    const phase = page.locator('#phase-title')
    await evening.getByRole('button', { name: '루틴 시작' }).click()
    await expect(nav).toBeHidden()
    await expect(phase).toHaveText('스쿼트 시범')
    await expect(page.locator('svg[data-demo="squat"]')).toBeVisible()
    const pose = page.locator('svg[data-demo="squat"] .squat-thigh')
    const playback = page.locator('#demo-playback')
    await expect(pose).toHaveCSS('animation-name', 'none')
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await expect(pose).toHaveCSS('animation-iteration-count', '2')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(pose).toHaveCSS('animation-name', 'none')
    await expect(playback).toHaveText('시범 반복 재생')
    await playback.click()
    await expect(pose).toHaveCSS('animation-name', 'squat-thigh')
    await expect(pose).toHaveCSS('animation-iteration-count', 'infinite')
    await expect(playback).toHaveText('시범 일시정지')
    const clock = page.locator('#session-clock')
    await page.clock.fastForward(11000)
    await expect(phase).toHaveText('스쿼트 시범')
    await expect(clock).toBeHidden()
    await playback.click()
    await expect(pose).toHaveCSS('animation-play-state', 'paused')
    await expect(playback).toHaveText('시범 이어서 재생')
    await playback.click()
    await expect(pose).toHaveCSS('animation-play-state', 'running')
    await page.getByRole('button', { name: '운동 시작' }).click()
    await expect(playback).toBeHidden()
    await expect(page.locator('#phase-instruction')).toContainText('목표 9회 · 1회당 1초')
    await expect(clock).toHaveText('0:09')
    await page.clock.fastForward(9200)
    await expect(phase).toHaveText('세트 사이 휴식')
    await expect(clock).toHaveText('0:02')
    await page.clock.fastForward(2200)
    await expect(phase).toHaveText('스쿼트')
    await expect(page.locator('#session-progress')).toContainText('세트 2/2')
    await page.getByRole('button', { name: '세트 완료' }).click()
    await expect(phase).toHaveText('다음 운동 전 휴식')
    await expect(clock).toHaveText('0:04')
    await page.clock.fastForward(4200)
    await expect(phase).toHaveText('플랭크 시범')
    await expect(page.locator('svg[data-demo="plank"]')).toBeVisible()
    await expect(playback).toBeHidden()
    await page.clock.fastForward(8200)
    await expect(phase).toHaveText('플랭크')
    await page.clock.fastForward(1200)
    await expect(phase).toHaveText('루틴 완료')
    await page.getByRole('button', { name: '운동 목록으로' }).click()
    await expect(evening).toBeVisible()
    await expect(page.locator('#routine-form')).toBeHidden()
    assert.equal(await page.evaluate(() => globalThis.document.documentElement.scrollWidth), 320)
    await page.getByRole('article', { name: '아침 홈트' }).getByRole('button', { name: '루틴 시작' }).click()
    await page.clock.fastForward(8200)
    await expect(phase).toHaveText('스쿼트')
    await expect(clock).toBeHidden()
    await expect(page.locator('#phase-instruction')).toContainText('세트 완료를 눌러 주세요')
    await page.getByRole('button', { name: '운동 종료' }).click()
    await page.getByRole('button', { name: '끝내기' }).click()
    await nav.getByRole('link', { name: '기록' }).click()
    await expect(page.locator('#record-list li')).toHaveText(/저녁 홈트/)
    await page.reload()
    await expect(nav.getByRole('link', { name: '기록' })).toHaveAttribute('aria-current', 'page')
    await expect(page.locator('#record-list li')).toHaveText(/저녁 홈트/)
    const [record] = await readRecords(page)
    assert.equal(record.routineId, 1)
    assert.deepEqual(record.rows, [
      { exercise: 'squat', sets: 2, target: 9, rest: 2, transitionRest: 4, repSeconds: 1 },
      { exercise: 'plank', sets: 1, target: 1, rest: 45, transitionRest: 30, repSeconds: 3 },
    ])

    await nav.getByRole('link', { name: '루틴' }).click()
    const remove = evening.getByRole('button', { name: '삭제' })
    const dialog = page.getByRole('dialog', { name: '루틴을 삭제할까요?' })
    await remove.click()
    await expect(dialog).toContainText('저녁 홈트')
    await expect(dialog.getByRole('button', { name: '취소' })).toBeFocused()
    await dialog.getByRole('button', { name: '취소' }).click()
    await expect(remove).toBeFocused()
    await remove.click()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(evening).toBeVisible()
    await remove.click()
    await dialog.getByRole('button', { name: '루틴 삭제' }).click()
    await expect(page.locator('#toast')).toHaveText('루틴을 삭제했어요.')
    await page.reload()
    await expect(page.getByRole('article', { name: '아침 홈트' })).toBeVisible()
    await expect(evening).toHaveCount(0)
    await nav.getByRole('link', { name: '운동' }).click()
    await expect(page.getByRole('article', { name: '아침 홈트' })).toBeVisible()
    await expect(evening).toHaveCount(0)
    await nav.getByRole('link', { name: '기록' }).click()
    await expect(page.locator('#record-list li')).toHaveText(/저녁 홈트/)
  } finally {
    await browser.close()
  }
})

test('check-only routines record a completion without opening a session', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 700 }, isMobile: true, hasTouch: true })
    await page.goto(`${service.baseUrl}/#library`)
    await page.getByRole('button', { name: '새 루틴 만들기' }).click()
    await page.getByLabel('루틴 이름').fill('계단 오르기')
    await page.locator('select[name="exercise"]').selectOption('squat')
    await page.getByLabel('세트', { exact: true }).fill('0')
    await page.getByLabel('체크만 하기').check()
    await expect(page.getByRole('button', { name: '운동 추가' })).toBeHidden()
    await page.getByRole('button', { name: '루틴 등록' }).click()
    await expect(page.getByRole('article', { name: '계단 오르기' })).toBeVisible()
    await page.reload()
    await page.getByRole('article', { name: '계단 오르기' }).getByRole('button', { name: '수정' }).click()
    await expect(page.getByLabel('체크만 하기')).toBeChecked()
    await page.getByRole('button', { name: '취소' }).click()

    const nav = page.getByRole('navigation', { name: '주 메뉴' })
    await nav.getByRole('link', { name: '운동' }).click()
    await expect(page.locator('#open-manual-record')).toBeHidden()
    const quick = page.getByRole('article', { name: '계단 오르기' })
    await quick.getByRole('button', { name: '완료 기록' }).click()
    await expect(page.locator('#toast')).toHaveText('계단 오르기 완료를 기록했어요.')
    await expect(page.locator('#toast')).toHaveCSS('position', 'fixed')
    await expect(page.locator('#training-status')).toBeEmpty()
    await expect(page.locator('#toast')).toBeEmpty({ timeout: 6000 })
    await expect(page.locator('#session')).toBeHidden()
    await nav.getByRole('link', { name: '기록' }).click()
    await page.reload()
    await expect(page.locator('#record-list li')).toHaveText([/계단 오르기/])
  } finally {
    await browser.close()
  }
})

test('manual completion keeps routine details without inventing elapsed time, including after restore', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true })
    await page.goto(`${service.baseUrl}/#library`)
    const button = (name) => page.getByRole('button', { name, exact: true })
    const nav = page.getByRole('navigation', { name: '주 메뉴' })
    for (const name of ['걷기', '홈트']) {
      await button('새 루틴 만들기').click()
      await page.getByLabel('루틴 이름').fill(name)
      if (name === '걷기') await page.getByLabel('체크만 하기').check()
      else await page.locator('select[name="exercise"]').selectOption('squat')
      await button('루틴 등록').click()
      await expect(page.locator('#library')).toBeVisible()
    }
    await nav.getByRole('link', { name: '운동' }).click()
    const open = button('직접 기록')
    const dialog = page.getByRole('dialog', { name: '이미 운동하셨나요?' })
    const save = dialog.getByRole('button', { name: '완료 기록' })
    await open.click()
    await expect(dialog.getByRole('radio')).toHaveCount(1)
    await expect(save).toBeDisabled()
    await dialog.getByRole('radio', { name: '홈트' }).check()
    await button('취소').click()
    assert.deepEqual(await readRecords(page), [])
    for (const count of [1, 2]) {
      await open.click()
      await expect(save).toBeDisabled()
      if (count === 2) await expect(dialog).toContainText('✓ 오늘 완료')
      await dialog.getByRole('radio').check()
      await save.click()
      await expect(dialog).toBeHidden()
      await expect(page.locator('#session')).toBeHidden()
      await expect(page.locator('#toast')).toHaveText('홈트 완료를 기록했어요.')
      await expect(page.locator('#week-count')).toHaveText(`1일 · ${count}회 완료`)
    }
    const records = await readRecords(page)
    assert.equal(records.length, 2)
    assert.equal(records[0].elapsedSeconds, null)
    assert.equal(records[0].rows[0].exercise, 'squat')
    await nav.getByRole('link', { name: '기록' }).click()
    await button('백업').click()
    await page.locator('#import-file').setInputFiles({
      name: 'manual.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ app: 'workout', version: 1, routines: [], records: records.slice(0, 1) })),
    })
    await button('교체하기').click()
    await expect(page.locator('#backup-toast')).toContainText('기록 1개')
    await button('닫기').click()
    await page.locator('#calendar-days button').click()
    await expect(page.locator('#record-list dl')).toContainText('스쿼트')
    await expect(page.locator('#record-list')).not.toContainText('실제 소요 시간')
  } finally {
    await browser.close()
  }
})

test('manual dates use local days, reject future dates and sort backdated records', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ timezoneId: 'Asia/Seoul', viewport: { width: 320, height: 640 } })
    const now = new Date('2026-12-04T00:05:12+09:00')
    await page.clock.setFixedTime(now)
    await page.goto(`${service.baseUrl}/#library`)
    const button = (name) => page.getByRole('button', { name, exact: true })
    await button('새 루틴 만들기').click()
    await page.getByLabel('루틴 이름').fill('홈트')
    await page.locator('select[name="exercise"]').selectOption('squat')
    await button('루틴 등록').click()
    const nav = page.getByRole('navigation', { name: '주 메뉴' })
    await nav.getByRole('link', { name: '운동' }).click()
    const dialog = page.locator('#manual-record-dialog')
    const date = dialog.getByLabel('운동 날짜')
    const save = dialog.getByRole('button', { name: '완료 기록' })
    const mark = dialog.locator('.today-mark')
    for (const day of ['04', '02', '03']) {
      await button('직접 기록').click()
      await expect(date).toHaveValue('2026-12-04')
      await expect(date).toHaveAttribute('max', '2026-12-04')
      await dialog.getByRole('radio').check()
      if (day === '02') {
        await expect(mark).toBeVisible()
        await date.fill('2026-12-05')
        await save.click()
        await expect(dialog).toBeVisible()
        assert.equal((await readRecords(page)).length, 1)
        await date.fill('2026-12-02')
        await expect(mark).toBeHidden()
      } else if (day === '03') {
        await button('어제').click()
        await expect(date).toHaveValue('2026-12-03')
        await expect(mark).toBeHidden()
        await button('오늘').click()
        await expect(mark).toBeVisible()
        await button('어제').click()
      }
      await save.click()
      await expect(dialog).toBeHidden()
    }
    const records = await readRecords(page)
    assert.equal(records[0].date, now.toISOString())
    assert.deepEqual(
      records.map((entry) => entry.elapsedSeconds),
      [null, null, null]
    )
    await nav.getByRole('link', { name: '기록' }).click()
    await expect(page.locator('#record-list h2')).toHaveText([
      '오늘 · 12월 4일 금요일',
      '어제 · 12월 3일 목요일',
      '12월 2일 수요일',
    ])
    await expect(page.locator('#record-list time')).toHaveCount(1)
    await expect(page.locator('#calendar-elapsed')).toBeEmpty()
  } finally {
    await browser.close()
  }
})

test('weekly progress follows records and mistaken records can be deleted', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 700 }, isMobile: true, hasTouch: true })
    await page.clock.setFixedTime(new Date(2026, 11, 6, 23, 30))
    await page.goto(`${service.baseUrl}/#library`)
    await page.getByRole('button', { name: '새 루틴 만들기' }).click()
    await page.getByLabel('루틴 이름').fill('계단 오르기')
    await page.getByLabel('체크만 하기').check()
    await page.getByRole('button', { name: '루틴 등록' }).click()
    const nav = page.getByRole('navigation', { name: '주 메뉴' })
    await nav.getByRole('link', { name: '운동' }).click()
    const week = page.locator('#week-summary')
    const todayMark = page.locator('#training-list .today-mark')
    await expect(week).toContainText('0일 · 0회 완료')
    await expect(week.locator('li')).toHaveCount(7)
    await expect(todayMark).toBeHidden()
    const complete = page.getByRole('button', { name: '완료 기록' })
    await complete.click()
    await expect(week).toContainText('1일 · 1회 완료')
    await expect(todayMark).toBeVisible()
    await expect(complete).toBeFocused()
    await complete.click()
    await expect(week).toContainText('1일 · 2회 완료')
    await expect(week.locator('[aria-current="date"]')).toHaveText('일✓운동 완료')
    assert.equal(await page.evaluate(() => globalThis.document.documentElement.scrollWidth), 320)

    await nav.getByRole('link', { name: '기록' }).click()
    const items = page.locator('#record-list li')
    await expect(items).toHaveCount(2)
    const dialog = page.getByRole('dialog', { name: '기록을 삭제할까요?' })
    const remove = items.first().getByRole('button', { name: /삭제/ })
    await remove.click()
    await expect(dialog.getByRole('button', { name: '취소' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(remove).toBeFocused()
    await expect(items).toHaveCount(2)
    await remove.click()
    await dialog.getByRole('button', { name: '기록 삭제' }).click()
    await expect(items).toHaveCount(1)
    await expect(page.locator('#toast')).toHaveText('기록을 삭제했어요.')
    await expect(page.locator('#records-title')).toBeFocused()

    await nav.getByRole('link', { name: '운동' }).click()
    await expect(week).toContainText('1일 · 1회 완료')
    await page.clock.setFixedTime(new Date(2026, 11, 7, 0, 10))
    await page.evaluate(() => globalThis.document.dispatchEvent(new globalThis.Event('visibilitychange')))
    await expect(week).toContainText('0일 · 0회 완료')
    await expect(todayMark).toBeHidden()
  } finally {
    await browser.close()
  }
})

test('weekly streak counts active weeks and only breaks after a full missed week', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 700 }, isMobile: true, hasTouch: true })
    await page.clock.setFixedTime(new Date(2026, 11, 21, 9))
    await page.goto(`${service.baseUrl}/#library`)
    await page.getByRole('button', { name: '새 루틴 만들기' }).click()
    await page.getByLabel('루틴 이름').fill('계단 오르기')
    await page.getByLabel('체크만 하기').check()
    await page.getByRole('button', { name: '루틴 등록' }).click()
    await page.getByRole('navigation', { name: '주 메뉴' }).getByRole('link', { name: '운동' }).click()

    const complete = page.getByRole('button', { name: '완료 기록' })
    const count = page.locator('#week-count')
    const streak = page.locator('#week-streak')
    await complete.click()
    await expect(count).toHaveText('1일 · 1회 완료')
    await page.clock.setFixedTime(new Date(2026, 11, 27, 23, 59))
    await complete.click()
    await expect(count).toHaveText('2일 · 2회 완료')
    await expect(streak).toBeHidden()

    await page.clock.setFixedTime(new Date(2026, 11, 28, 0, 1))
    await complete.click()
    await expect(streak).toHaveText('2주 연속 운동 중')
    await expect(streak).toBeVisible()
    assert.equal(await page.evaluate(() => globalThis.document.documentElement.scrollWidth), 320)

    await page.clock.setFixedTime(new Date(2027, 0, 4, 0, 1))
    await page.evaluate(() => globalThis.document.dispatchEvent(new globalThis.Event('visibilitychange')))
    await expect(count).toHaveText('0일 · 0회 완료')
    await expect(streak).toHaveText('2주 연속 운동 중')
    await complete.click()
    await expect(streak).toHaveText('3주 연속 운동 중')

    await page.clock.setFixedTime(new Date(2027, 0, 18, 0, 1))
    await page.evaluate(() => globalThis.document.dispatchEvent(new globalThis.Event('visibilitychange')))
    await expect(count).toHaveText('0일 · 0회 완료')
    await expect(streak).toBeHidden()
    await complete.click()
    await expect(count).toHaveText('1일 · 1회 완료')
    await expect(streak).toBeHidden()
  } finally {
    await browser.close()
  }
})

test('spoken Korean commands control only the active workout or rest timer', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 692 }, isMobile: true, hasTouch: true })
    await page.addInitScript(() => {
      globalThis.SpeechRecognition = class {
        constructor() {
          globalThis.speechEngine = this
          this.aborts = 0
        }
        start() {
          globalThis.speechStarts = (globalThis.speechStarts ?? 0) + 1
          this.onstart()
        }
        abort() {
          this.aborts += 1
          this.onend()
        }
      }
    })
    await page.clock.install()
    await page.goto(`${service.baseUrl}/#library`)
    const button = (name) => page.getByRole('button', { name, exact: true })
    const nav = page.getByRole('navigation', { name: '주 메뉴' })
    const speech = button('음성 제어')
    const status = page.locator('#speech-status')
    const session = page.locator('#session')
    const clock = page.locator('#session-clock')
    const say = (transcript, isFinal = true) =>
      page.evaluate(
        ({ transcript, isFinal }) => {
          globalThis.speechEngine.onresult({ resultIndex: 0, results: [{ 0: { transcript }, isFinal }] })
        },
        { transcript, isFinal }
      )
    await button('새 루틴 만들기').click()
    await page.getByLabel('루틴 이름').fill('음성 제어 루틴')
    await page.locator('select[name="exercise"]').selectOption('squat')
    await page.getByLabel('세트', { exact: true }).fill('2')
    await button('루틴 등록').click()
    await nav.getByRole('link', { name: '운동' }).click()
    await button('루틴 시작').tap()
    await expect(speech).toHaveAttribute('aria-pressed', 'false')
    assert.equal(await page.evaluate(() => globalThis.speechEngine), undefined)
    const intro = page.getByRole('region', { name: '음성 제어 사용법' })
    const layout = () => Promise.all([clock.boundingBox(), page.locator('#phase-action').boundingBox()])
    const before = await layout()
    await speech.tap()
    await expect(intro).toBeVisible()
    await expect(intro.locator('p:not(.muted)')).toHaveText([
      '정지 일시정지',
      '시작 재개',
      '이전 직전 단계 다시 시작',
      '다음 다음 단계로 이동',
    ])
    await expect(speech).toHaveAttribute('aria-expanded', 'true')
    assert.deepEqual(await layout(), before)
    const box = await intro.boundingBox()
    assert.ok(box.x >= 0 && box.x + box.width <= 360 && box.y + box.height <= before[0].y)
    await expect(intro.getByRole('button')).toHaveCount(0)
    await expect(speech).toHaveAttribute('data-listening', '')
    const [clockBox] = before
    await page.touchscreen.tap(clockBox.x + clockBox.width / 2, clockBox.y + clockBox.height / 2)
    await expect(intro).toBeHidden()
    await expect(speech).toHaveAttribute('aria-expanded', 'false')
    assert.equal(await page.evaluate(() => localStorage.getItem('workout-speech')), 'on')
    await expect(status).toContainText('듣는 중 · 정지 / 시작 / 이전 / 다음')
    await expect(status).toHaveClass('visually-hidden')
    await expect(speech).toHaveAttribute('aria-pressed', 'true')
    await expect(speech).toHaveAttribute('data-listening', '')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    assert.equal(
      await speech.evaluate((element) => globalThis.getComputedStyle(element, '::after').animationName),
      'none'
    )
    assert.deepEqual(
      await page.evaluate(() => {
        const { lang, continuous, interimResults } = globalThis.speechEngine
        return { lang, continuous, interimResults }
      }),
      { lang: 'ko-KR', continuous: true, interimResults: true }
    )

    await expect(session).toHaveAttribute('data-phase', 'demo')
    await say('정지', false)
    await expect(session).toHaveAttribute('data-paused', '')
    await say('정지')
    const pausedDemo = await clock.textContent()
    await page.clock.runFor(3000)
    await expect(clock).toHaveText(pausedDemo)
    await say('시작', false)
    await expect(session).not.toHaveAttribute('data-paused')
    await say('시작')
    for (const [pause, resume] of [
      ['잠깐 멈춰', '계속 해 줘'],
      ['일 시 점 지', '다시 시잠'],
      ['정 지 해줘!', '다시 시잔'],
      ['중지', '다 시 시 작 해'],
    ]) {
      await say(pause)
      await expect(session).toHaveAttribute('data-paused', '')
      await say('다시 시작하지 마')
      await expect(session).toHaveAttribute('data-paused', '')
      await say(resume)
      await expect(session).not.toHaveAttribute('data-paused')
    }
    await say('다음에')
    await say('다음으로 가면 안 돼')
    await say('다운')
    await expect(session).toHaveAttribute('data-phase', 'demo')
    await expect(button('운동 시작')).toBeEnabled()
    for (const [next, previous] of [
      ['다 음', '이 전'],
      ['다음으로 가', '이전 단계로 가'],
      ['다 움 단 계.', '돌아가'],
      ['넘어가', '뒤로'],
    ]) {
      await expect(button('운동 시작')).toBeEnabled()
      await say(next)
      await expect(button('이전')).toBeEnabled()
      await say('이전에 했던 운동')
      await say('뒤로 가지 마')
      await expect(session).toHaveAttribute('data-phase', 'set')
      await say(previous)
      await expect(session).toHaveAttribute('data-phase', 'demo')
    }
    await expect(button('운동 시작')).toBeEnabled()
    await say('  다움.  ')
    await expect(session).toHaveAttribute('data-phase', 'set')
    await say('정지할까')
    await expect(status).toContainText('정지, 시작, 이전 또는 다음만 말해 주세요')
    await say('정', false)
    await say('전지')
    await expect(session).not.toHaveAttribute('data-paused')
    await say('점지,')
    await expect(session).toHaveAttribute('data-paused', '')
    const frozen = await clock.textContent()
    await say('정지')
    await page.clock.runFor(3000)
    await expect(clock).toHaveText(frozen)

    await button('운동 종료').tap()
    await say('시작')
    await say('다음')
    await expect(session).toHaveAttribute('data-phase', 'set')
    await expect(session).toHaveAttribute('data-paused', '')
    await button('계속하기').tap()
    await say('이제 시작')
    await say('시작하지 마')
    await expect(session).toHaveAttribute('data-paused', '')
    await say('시잠!')
    await expect(session).not.toHaveAttribute('data-paused')
    await say('일시  정지')
    await expect(session).toHaveAttribute('data-paused', '')
    await say('시잔')
    await say('시작')
    await expect(session).not.toHaveAttribute('data-paused')
    await expect(button('세트 완료')).toBeEnabled()
    await page.evaluate(() => {
      const next = { 0: { transcript: '다음' }, isFinal: true }
      globalThis.speechEngine.onresult({ resultIndex: 0, results: [next, next] })
    })
    await expect(session).toHaveAttribute('data-phase', 'rest')
    await say('정지')
    await expect(page.locator('#pause-timer')).toHaveText('계속')
    const statusBeforeReconnect = await status.textContent()
    await page.evaluate(() => {
      globalThis.statusChanges = 0
      new globalThis.MutationObserver(() => {
        globalThis.statusChanges += 1
      }).observe(globalThis.document.querySelector('#speech-status'), {
        childList: true,
        characterData: true,
        subtree: true,
      })
      globalThis.speechEngine.onend()
    })
    await page.clock.runFor(700)
    await expect.poll(() => page.evaluate(() => globalThis.speechStarts)).toBe(2)
    await expect(status).toHaveText(statusBeforeReconnect)
    assert.equal(await page.evaluate(() => globalThis.statusChanges), 0)
    await say('다시 시작')
    await expect(page.locator('#pause-timer')).toHaveText('일시정지')
    await say('멈춰!')
    await expect(page.locator('#pause-timer')).toHaveText('계속')
    await say('계속')
    await expect(page.locator('#pause-timer')).toHaveText('일시정지')

    await expect(button('휴식 건너뛰기')).toBeEnabled()
    await page.evaluate(() => globalThis.speechEngine.onspeechstart())
    await page.clock.runFor(150)
    await say('다음 단계', false)
    await expect(session).toHaveAttribute('data-phase', 'set')
    await expect(page.locator('#speech-diagnostics')).toContainText(/중간 \d+ms/)
    await expect(button('이전')).toBeEnabled()
    await say('다음', false)
    await say('다음 단계')
    await expect(session).toHaveAttribute('data-phase', 'set')
    await say('이전', false)
    await expect(session).toHaveAttribute('data-phase', 'rest')
    await expect(button('이전')).toBeEnabled()
    await say('이전')
    await expect(session).toHaveAttribute('data-phase', 'rest')
    await expect(button('이전')).toBeEnabled()
    await say('이전 단계')
    await expect(page.locator('#session-progress')).toContainText('세트 1/2')
    await expect(button('세트 완료')).toBeEnabled()
    await say('다음')
    await expect(button('휴식 건너뛰기')).toBeEnabled()
    await say('다음')
    await expect(page.locator('#session-progress')).toContainText('세트 2/2')
    await expect(button('세트 완료')).toBeEnabled()
    await say('다음')
    await expect(session).toHaveAttribute('data-phase', 'complete')
    await expect(speech).toBeHidden()
    assert.equal(await page.evaluate(() => globalThis.speechEngine.aborts), 1)
    await say('정지')
    await expect(session).not.toHaveAttribute('data-paused')
    await button('운동 목록으로').tap()
    await expect(page.locator('#week-count')).toHaveText('1일 · 1회 완료')
    await page.reload()
    await expect(speech).toBeHidden()
    assert.equal(await page.evaluate(() => globalThis.speechEngine), undefined)
    await button('루틴 시작').tap()
    await expect(intro).toBeHidden()
    await expect(speech).toHaveAttribute('aria-pressed', 'true')
    await expect(speech).toHaveAttribute('data-listening', '')
    await speech.tap()
    await expect(speech).toHaveAttribute('aria-pressed', 'false')
    await expect(speech).not.toHaveAttribute('data-listening')
    assert.equal(await page.evaluate(() => globalThis.speechEngine.aborts), 1)
    await speech.tap()
    await expect(intro).toBeVisible()
    await expect(speech).toHaveAttribute('data-listening', '')
    await speech.tap()
    await expect(intro).toBeHidden()
    await page.reload()
    await button('이어하기').tap()
    await expect(speech).toHaveAttribute('aria-pressed', 'false')
    assert.equal(await page.evaluate(() => globalThis.speechEngine), undefined)
  } finally {
    await browser.close()
  }
})

test('spoken pause and resume are ignored when no timer is running', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 692 }, isMobile: true, hasTouch: true })
    await page.addInitScript(() => {
      globalThis.localStorage.setItem('workout-speech', 'on')
      globalThis.SpeechRecognition = class {
        constructor() {
          globalThis.speechEngine = this
        }
        start() {
          this.onstart()
        }
        abort() {
          this.onend()
        }
      }
    })
    await page.goto(`${service.baseUrl}/#library`)
    const button = (name) => page.getByRole('button', { name, exact: true })
    const session = page.locator('#session')
    const pause = page.locator('#pause-timer')
    const say = (transcript) =>
      page.evaluate((transcript) => {
        globalThis.speechEngine.onresult({ resultIndex: 0, results: [{ 0: { transcript }, isFinal: true }] })
      }, transcript)
    await button('새 루틴 만들기').click()
    await page.getByLabel('루틴 이름').fill('직접 완료 루틴')
    await page.locator('select[name="exercise"]').selectOption('squat')
    await page.getByLabel('세트', { exact: true }).fill('1')
    await page.getByLabel('1회 시간(초)', { exact: true }).fill('0')
    await button('루틴 등록').click()
    await page.getByRole('navigation', { name: '주 메뉴' }).getByRole('link', { name: '운동' }).click()
    await button('루틴 시작').tap()
    await expect(page.locator('#speech-toggle')).toHaveAttribute('data-listening', '')

    await expect(pause).toBeVisible()
    await button('시범 반복 재생').tap()
    await expect(pause).toBeHidden()
    await say('정지')
    await expect(session).not.toHaveAttribute('data-paused')
    await expect(button('운동 시작')).toBeEnabled()
    await say('다음')

    await expect(session).toHaveAttribute('data-phase', 'set')
    await expect(page.locator('#session-timer')).toBeHidden()
    await say('정지')
    await say('시작')
    await expect(session).not.toHaveAttribute('data-paused')
    await expect(session).toHaveAttribute('data-phase', 'set')
    await expect(button('세트 완료')).toBeEnabled()
    await say('다음')
    await expect(session).toHaveAttribute('data-phase', 'complete')
  } finally {
    await browser.close()
  }
})

test('speech recovers after interruptions without reviving disabled or denied microphones', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.addInitScript(() => {
      globalThis.engines = []
      globalThis.localStorage.setItem('workout-speech', 'on')
      globalThis.SpeechRecognition = class {
        start() {
          globalThis.engines.push(this)
          this.onstart()
        }
        abort() {
          this.onend()
        }
      }
    })
    const now = Date.now()
    await page.clock.install({ time: now })
    await page.clock.pauseAt(now + 10000)
    await page.goto(`${service.baseUrl}/#library`)
    const button = (name) => page.getByRole('button', { name, exact: true })
    const fail = (error) => page.evaluate((error) => globalThis.engines.at(-1).onerror({ error }), error)
    const starts = () => page.evaluate(() => globalThis.engines.length)
    const online = () => page.evaluate(() => globalThis.dispatchEvent(new Event('online')))
    await button('새 루틴 만들기').click()
    await page.getByLabel('루틴 이름').fill('마이크 복구')
    await page.locator('select[name="exercise"]').selectOption('squat')
    await button('루틴 등록').click()
    await page.getByRole('navigation').getByRole('link', { name: '운동' }).click()
    await button('루틴 시작').click()
    await page.locator('#pause-timer').click()
    await page.clock.fastForward(1800000)
    assert.equal(await starts(), 1)
    await fail('network')
    await page.clock.runFor(599)
    await expect(button('음성 제어')).toHaveAttribute('data-retrying', '')
    assert.equal(await starts(), 1)
    await online()
    assert.equal(await starts(), 2)
    await expect(button('음성 제어')).not.toHaveAttribute('data-retrying')
    await button('음성 제어').dispatchEvent('contextmenu')
    await expect(page.locator('#speech-diagnostics')).toBeVisible()
    await expect(page.locator('#speech-diagnostics')).toContainText('network')
    await page.keyboard.press('Escape')
    await page.evaluate(() => {
      globalThis.engines[0].onend()
      globalThis.engines[0].onresult({ resultIndex: 0, results: [{ 0: { transcript: '시작' }, isFinal: false }] })
    })
    await expect(page.locator('#session')).toHaveAttribute('data-paused', '')
    for (const delay of [600, 1000, 2000, 5000, 10000, 30000]) {
      const before = await starts()
      await fail('audio-capture')
      await page.clock.runFor(delay - 1)
      assert.equal(await starts(), before)
      await page.clock.runFor(1)
      assert.equal(await starts(), before + 1)
    }
    await fail('aborted')
    await expect(button('마이크 다시 연결')).toBeVisible()
    await expect(page.locator('#speech-diagnostics')).toContainText('aborted')
    await button('마이크 다시 연결').click()
    await expect(button('음성 제어')).toHaveAttribute('data-listening', '')
    await fail('not-allowed')
    const denied = await starts()
    await online()
    await page.clock.fastForward(60000)
    assert.equal(await starts(), denied)
    await button('마이크 다시 연결').click()
    assert.equal(await starts(), denied + 1)
    await fail('network')
    await button('음성 제어').click()
    await online()
    await page.clock.fastForward(60000)
    assert.equal(await starts(), denied + 1)
  } finally {
    await browser.close()
  }
})

test('speech recognition issues do not affect the timer buttons', async () => {
  const browser = await chromium.launch()
  try {
    for (const mode of ['missing', 'denied', 'network', 'audio-capture', 'stalled', 'hidden']) {
      const page = await browser.newPage()
      await page.clock.install()
      await page.addInitScript((mode) => {
        if (mode === 'hidden') globalThis.HTMLElement.prototype.showPopover = undefined
        globalThis.webkitSpeechRecognition = undefined
        globalThis.SpeechRecognition =
          mode === 'missing'
            ? undefined
            : class {
                start() {
                  if (mode === 'denied') this.onerror({ error: 'not-allowed' })
                  else if (mode === 'network' || mode === 'audio-capture') this.onerror({ error: mode })
                  else if (mode !== 'stalled') this.onstart()
                }
                abort() {}
              }
      }, mode)
      await page.goto(`${service.baseUrl}/#library`)
      const button = (name) => page.getByRole('button', { name, exact: true })
      await button('새 루틴 만들기').click()
      await page.getByLabel('루틴 이름').fill('말 없이 운동')
      await page.locator('select[name="exercise"]').selectOption('squat')
      await button('루틴 등록').click()
      await page.getByRole('navigation', { name: '주 메뉴' }).getByRole('link', { name: '운동' }).click()
      await button('루틴 시작').click()
      await button('운동 시작').click()
      const speech = page.locator('#speech-toggle')
      if (mode === 'missing') await expect(speech).toBeHidden()
      else {
        await speech.click()
        const intro = page.getByRole('region', { name: '음성 제어 사용법' })
        if (mode === 'denied') await expect(intro).toBeHidden()
        else await expect(intro).toBeVisible()
        if (mode === 'hidden') {
          await page.keyboard.press('Escape')
          await expect(intro).toBeHidden()
          await expect(speech).toHaveAttribute('data-listening', '')
        }
        const status = page.locator('#speech-status')
        if (mode === 'denied') await expect(status).toContainText('마이크를 허용해 주세요')
        else if (mode === 'network') await expect(status).toContainText('음성 인식 서비스에 연결할 수 없어요')
        else if (mode === 'audio-capture') await expect(status).toContainText('마이크 입력을 받을 수 없어요')
        else if (mode === 'stalled') {
          await page.clock.fastForward(10100)
          await expect(status).toContainText('음성 인식이 시작되지 않았어요')
        } else {
          await page.evaluate(() => {
            Object.defineProperty(globalThis.document, 'hidden', { configurable: true, value: true })
            globalThis.document.dispatchEvent(new Event('visibilitychange'))
            delete globalThis.document.hidden
          })
          await expect(status).toContainText('화면이 보이지 않아 듣기를 멈췄어요')
        }
        await expect(speech).not.toHaveAttribute('data-listening')
        await expect(speech).toHaveAttribute('aria-pressed', 'true')
        if (mode === 'hidden') {
          await page.evaluate(() => globalThis.document.dispatchEvent(new Event('visibilitychange')))
          await expect(speech).toHaveAttribute('data-listening', '')
        }
      }
      await page.locator('#timer-toggle').click()
      await expect(page.locator('#pause-timer')).toHaveText('계속')
      await page.close()
    }
  } finally {
    await browser.close()
  }
})

test('an unavailable audio device does not block guided workouts', async () => {
  const browser = await chromium.launch()
  try {
    for (const mode of ['missing', 'throws']) {
      const page = await browser.newPage({ viewport: { width: 360, height: 692 }, isMobile: true, hasTouch: true })
      const errors = []
      page.on('pageerror', (error) => errors.push(error.message))
      await page.addInitScript((mode) => {
        globalThis.AudioContext =
          mode === 'missing'
            ? undefined
            : class {
                constructor() {
                  throw new DOMException('Audio unavailable', 'NotSupportedError')
                }
              }
        globalThis.webkitAudioContext = undefined
      }, mode)
      await page.goto(`${service.baseUrl}/#library`)
      const button = (name) => page.getByRole('button', { name, exact: true })
      const nav = page.getByRole('navigation', { name: '주 메뉴' })
      await button('새 루틴 만들기').click()
      await page.getByLabel('루틴 이름').fill('소리 없이 운동')
      await page.locator('select[name="exercise"]').selectOption('squat')
      await page.getByLabel('세트', { exact: true }).fill('1')
      await button('루틴 등록').click()
      await nav.getByRole('link', { name: '운동' }).click()
      await button('루틴 시작').tap()
      await expect(page.locator('#session')).toHaveAttribute('data-phase', 'demo')
      await expect(button('음성 안내')).toBeHidden()
      await button('운동 시작').tap()
      await page.locator('#timer-toggle').tap()
      await expect(page.locator('#pause-timer')).toHaveText('계속')
      await page.locator('#timer-toggle').tap()
      await button('세트 완료').tap()
      await expect(page.locator('#session-elapsed')).toContainText('실제 소요 시간')
      await button('운동 목록으로').tap()
      await nav.getByRole('link', { name: '기록' }).click()
      await expect(page.locator('#record-list li')).toContainText('소리 없이 운동')
      assert.deepEqual(errors, [])
      await page.close()
    }
  } finally {
    await browser.close()
  }
})

test('blocked preferences do not prevent workouts or file backups', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 692 } })
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.addInitScript(() => {
      Object.defineProperty(globalThis, 'localStorage', {
        get() {
          throw new DOMException('Storage blocked', 'SecurityError')
        },
      })
    })
    await page.goto(`${service.baseUrl}/#library`)
    const button = (name) => page.getByRole('button', { name, exact: true })
    const nav = page.getByRole('navigation', { name: '주 메뉴' })
    await button('새 루틴 만들기').click()
    await page.getByLabel('루틴 이름').fill('걷기')
    await page.getByLabel('체크만 하기').check()
    await button('루틴 등록').click()
    await nav.getByRole('link', { name: '운동' }).click()
    await button('완료 기록').click()
    await expect(page.locator('#week-count')).toHaveText('1일 · 1회 완료')
    await nav.getByRole('link', { name: '기록' }).click()
    await button('백업').click()
    await button('켜기').click()
    await expect(page.locator('#backup-status')).toContainText('설정 저장소를 쓸 수 없어')
    const downloading = page.waitForEvent('download')
    await button('내보내기').click()
    const download = await downloading
    const chunks = []
    for await (const chunk of await download.createReadStream()) chunks.push(chunk)
    const data = JSON.parse(Buffer.concat(chunks).toString())
    assert.deepEqual(
      data.records.map(({ name }) => name),
      ['걷기']
    )
    await expect(page.locator('#backup-toast')).toContainText('백업 파일을 내려받아요')
    await button('닫기').click()
    await page.reload()
    await expect(page.locator('#record-list li')).toContainText('걷기')
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

test('a failed completion write is reported without adding a phantom record', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.addInitScript(() => {
      const store = globalThis.IDBObjectStore.prototype
      const add = store.add
      globalThis.failWorkoutWrite = true
      store.add = function (...args) {
        if (this.name === 'completed-workouts' && globalThis.failWorkoutWrite) {
          throw new DOMException('Storage is full', 'QuotaExceededError')
        }
        return add.apply(this, args)
      }
    })
    await page.goto(`${service.baseUrl}/#library`)
    const button = (name) => page.getByRole('button', { name, exact: true })
    const nav = page.getByRole('navigation', { name: '주 메뉴' })
    await button('새 루틴 만들기').click()
    await page.getByLabel('루틴 이름').fill('저장 확인 루틴')
    await page.locator('select[name="exercise"]').selectOption('squat')
    await page.getByLabel('세트', { exact: true }).fill('1')
    await button('루틴 등록').click()
    await nav.getByRole('link', { name: '운동' }).click()
    await button('직접 기록').click()
    const manual = page.locator('#manual-record-dialog')
    await manual.getByRole('radio').check()
    await manual.getByRole('button', { name: '완료 기록' }).click()
    await expect(manual.getByRole('alert')).toContainText('기록하지 못했어요')
    await expect(manual.getByRole('radio')).toBeChecked()
    await page.keyboard.press('Escape')
    const finish = async () => {
      await button('루틴 시작').click()
      await button('운동 시작').click()
      await button('세트 완료').click()
    }
    await finish()
    await expect(page.locator('#phase-instruction')).toHaveText('운동을 마쳤지만 기록을 저장하지 못했어요.')
    await expect(page.locator('#training-status')).toHaveText('완료 기록을 저장하지 못했어요.')
    assert.deepEqual(await readRecords(page), [])
    const snapshot = () =>
      page.evaluate(() => {
        const storage = globalThis.localStorage
        const key = Object.keys(storage).find((name) => name.startsWith('workout-completion:'))
        return key && { key, value: JSON.parse(storage.getItem(key)) }
      })
    const first = await snapshot()
    await button('다시 저장').click()
    await expect(button('다시 저장')).toBeEnabled()
    await page.evaluate(() => {
      globalThis.failWorkoutWrite = false
    })
    await button('다시 저장').click()
    await expect(button('다시 저장')).toHaveCount(0)
    await button('운동 목록으로').click()
    await expect(page.locator('#week-count')).toHaveText('1일 · 1회 완료')
    assert.equal(await snapshot(), undefined)

    await page.reload()
    await finish()
    const second = await snapshot()
    await button('운동 목록으로').click()
    await expect(button('다시 저장')).toBeVisible()
    // 저장 직후 임시본을 지우기 전에 종료된 경우도 함께 복구합니다.
    await page.evaluate(({ key, value }) => globalThis.localStorage.setItem(key, JSON.stringify(value)), first)
    await page.reload()
    await expect(page.locator('#pending-completions')).toContainText('2개')
    await page.evaluate(() => {
      globalThis.failWorkoutWrite = false
    })
    await button('다시 저장').click()
    await expect(page.locator('#week-count')).toHaveText('1일 · 2회 완료')
    const records = await readRecords(page)
    assert.equal(records.length, 2)
    assert.equal(records[1].date, new Date(second.value.completedAt).toISOString())
    assert.equal(records[1].elapsedSeconds, second.value.elapsedSeconds)
    assert.deepEqual(records[1].rows, second.value.rows)
    assert.equal(await snapshot(), undefined)
  } finally {
    await browser.close()
  }
})

test('sessions keep the screen awake and play phase cues', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.addInitScript(() => {
      globalThis.heldLocks = 0
      globalThis.tones = []
      Object.defineProperty(globalThis.navigator, 'wakeLock', {
        value: {
          request: async () => {
            const lock = {
              released: false,
              release: async () => {
                if (!lock.released) globalThis.heldLocks -= 1
                lock.released = true
              },
            }
            globalThis.heldLocks += 1
            globalThis.lastLock = lock
            return lock
          },
        },
      })
      const start = globalThis.OscillatorNode.prototype.start
      globalThis.OscillatorNode.prototype.start = function (when) {
        globalThis.tones.push(Math.round(this.frequency.value))
        return start.call(this, when)
      }
    })
    const heldLocks = () => page.evaluate(() => globalThis.heldLocks)
    const tones = () => page.evaluate(() => globalThis.tones)
    await page.goto(`${service.baseUrl}/#library`)
    await page.getByRole('button', { name: '새 루틴 만들기' }).click()
    await page.getByLabel('루틴 이름').fill('짧은 루틴')
    await page.locator('select[name="exercise"]').selectOption('squat')
    await page.getByLabel('세트', { exact: true }).fill('2')
    await page.getByRole('button', { name: '루틴 등록' }).click()
    await page.getByRole('navigation', { name: '주 메뉴' }).getByRole('link', { name: '운동' }).click()
    const begin = page.getByRole('button', { name: '루틴 시작' })
    await begin.click()
    await expect.poll(heldLocks).toBe(1)
    await expect.poll(tones).toEqual([660])
    await page.evaluate(async () => {
      await globalThis.lastLock.release()
      globalThis.document.dispatchEvent(new globalThis.Event('visibilitychange'))
    })
    await expect.poll(heldLocks).toBe(1)
    await page.getByRole('button', { name: '운동 종료' }).click()
    await page.getByRole('button', { name: '끝내기' }).click()
    await expect.poll(heldLocks).toBe(0)

    await begin.click()
    await expect.poll(heldLocks).toBe(1)
    await expect.poll(tones).toEqual([660, 660])
    await page.getByRole('button', { name: '운동 시작' }).click()
    await expect.poll(tones).toEqual([660, 660, 880])
    await page.getByRole('button', { name: '세트 완료' }).click()
    await expect.poll(tones).toEqual([660, 660, 880, 440])
    await page.getByRole('button', { name: '휴식 건너뛰기' }).click()
    await expect.poll(tones).toEqual([660, 660, 880, 440, 880])
    await page.getByRole('button', { name: '세트 완료' }).click()
    await expect.poll(tones).toEqual([660, 660, 880, 440, 880, 660, 880, 1100])
    await expect.poll(heldLocks).toBe(0)
    await page.getByRole('button', { name: '운동 목록으로' }).click()
    await expect(page.locator('#training-list .today-mark')).toBeVisible()
  } finally {
    await browser.close()
  }
})

test('main screens fit a Galaxy S25 PWA without scrolling', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 692 }, isMobile: true, hasTouch: true })
    const overflow = () =>
      page.evaluate(() => {
        const root = globalThis.document.documentElement
        const session = globalThis.document.querySelector('.session-body')
        return [
          root.scrollWidth - root.clientWidth,
          root.scrollHeight - root.clientHeight,
          session.scrollHeight - session.clientHeight,
        ]
      })
    const nav = page.getByRole('navigation', { name: '주 메뉴' })
    const action = page.locator('#phase-action')
    await page.goto(`${service.baseUrl}/#library`)
    for (const name of ['저녁 홈트', '아침 홈트', '주말 홈트']) {
      await page.getByRole('button', { name: '새 루틴 만들기' }).click()
      await page.getByLabel('루틴 이름').fill(name)
      assert.deepEqual(await overflow(), [0, 0, 0], '루틴 만들기')
      await page.locator('select[name="exercise"]').selectOption('squat')
      await page.getByLabel('세트', { exact: true }).fill('2')
      assert.deepEqual(await overflow(), [0, 0, 0], '운동 하나를 펼친 루틴 만들기')
      await page.getByRole('button', { name: '루틴 등록' }).click()
    }
    assert.deepEqual(await overflow(), [0, 0, 0], '루틴')
    await nav.getByRole('link', { name: '운동' }).click()
    const start = page.getByRole('article', { name: '저녁 홈트' }).getByRole('button', { name: '루틴 시작' })
    for (const phase of ['demo', 'set', 'rest', 'set', 'complete']) {
      if (phase === 'demo') await start.click()
      else await action.click()
      await expect(page.locator('#session')).toHaveAttribute('data-phase', phase)
      assert.deepEqual(await overflow(), [0, 0, 0], phase)
    }
    await action.click()
    await expect(page.locator('#week-summary')).toBeVisible()
    assert.deepEqual(await overflow(), [0, 0, 0], '운동')
    await nav.getByRole('link', { name: '기록' }).click()
    assert.deepEqual(await overflow(), [0, 0, 0], '기록')
  } finally {
    await browser.close()
  }
})

test('routines keep the chosen order on the training screen', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 692 }, isMobile: true, hasTouch: true })
    const nav = page.getByRole('navigation', { name: '주 메뉴' })
    const library = page.locator('#routine-list h2')
    const training = page.locator('#training-list h2')
    const reorder = page.getByRole('button', { name: '순서 변경' })
    const create = async (name) => {
      await page.getByRole('button', { name: '새 루틴 만들기' }).click()
      await page.getByLabel('루틴 이름').fill(name)
      await page.locator('select[name="exercise"]').selectOption('squat')
      await page.getByRole('button', { name: '루틴 등록' }).click()
    }
    await page.goto(`${service.baseUrl}/#library`)
    await create('하나')
    await expect(reorder).toBeHidden()
    await create('둘')
    await create('셋')
    await reorder.click()
    await expect(page.getByRole('button', { name: '수정' })).toHaveCount(0)
    const up = page.getByRole('button', { name: '셋 위로 이동' })
    await up.click()
    await expect(up).toBeFocused()
    await up.click()
    await expect(library).toHaveText(['셋', '하나', '둘'])
    await expect(up).toBeFocused()
    await expect(up).toHaveAttribute('aria-disabled', 'true')
    await expect(page.locator('#toast')).toHaveText('셋: 1번째')
    await page.getByRole('button', { name: '하나 아래로 이동' }).click()
    await expect(library).toHaveText(['셋', '둘', '하나'])
    await reorder.click()
    await page.getByRole('article', { name: '둘' }).getByRole('button', { name: '수정' }).click()
    await page.getByRole('button', { name: '변경 저장' }).click()
    await create('넷')
    await nav.getByRole('link', { name: '운동' }).click()
    await expect(training).toHaveText(['셋', '둘', '하나', '넷'])
    await page.reload()
    await expect(training).toHaveText(['셋', '둘', '하나', '넷'])
  } finally {
    await browser.close()
  }
})

test('selecting a calendar day shows what was done that day', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 692 }, isMobile: true, hasTouch: true })
    await page.clock.setFixedTime(new Date(2026, 11, 3, 12, 0))
    await page.goto(`${service.baseUrl}/#records`)
    const row = (exercise, target) => ({ exercise, sets: 2, target, rest: 20, transitionRest: 20, repSeconds: 3 })
    const rows = [row('squat', 10), row('dumbbell-row', 10), row('plank', 20)]
    const backup = {
      app: 'workout',
      version: 1,
      routines: [],
      records: [
        {
          id: 1,
          routineId: 1,
          name: 'A 루틴',
          rows,
          elapsedSeconds: 90,
          date: new Date(2026, 10, 30, 9, 0).toISOString(),
        },
        { id: 2, name: '예전 기록', elapsedSeconds: null, date: new Date(2026, 11, 1, 9, 0).toISOString() },
        {
          id: 3,
          routineId: 1,
          name: 'A 루틴',
          rows,
          elapsedSeconds: 125,
          date: new Date(2026, 11, 3, 9, 0).toISOString(),
        },
        {
          id: 4,
          routineId: 2,
          name: '걷기 30분',
          rows: [],
          elapsedSeconds: null,
          date: new Date(2026, 11, 3, 10, 0).toISOString(),
        },
        { id: 5, name: 'B 루틴', rows, elapsedSeconds: 45, date: new Date(2026, 10, 29, 9, 0).toISOString() },
      ],
    }
    await page.getByRole('button', { name: '백업' }).click()
    await page
      .locator('#import-file')
      .setInputFiles({ name: 'b.txt', mimeType: 'text/plain', buffer: Buffer.from(JSON.stringify(backup)) })
    await page.getByRole('button', { name: '교체하기' }).click()
    await page.getByRole('button', { name: '닫기' }).click()

    const items = page.locator('#record-list li')
    const details = page.locator('#record-list dl')
    const total = page.locator('#calendar-elapsed')
    await expect(total).toHaveText('측정 시간 합계 2분 5초')
    const day = (number) => page.getByRole('button', { name: `${number}일 운동 완료`, exact: true })
    const clearSelection = page.getByRole('button', { name: '선택 해제' })
    await expect(items).toHaveCount(3)
    await expect(details).toHaveCount(0)
    await expect(page.locator('#calendar-days button')).toHaveCount(2)
    await expect(day(3)).toHaveText('3')
    await expect(day(3).locator('[data-done]')).toHaveCSS('background-color', 'rgb(25, 31, 40)')
    const box = await day(3).boundingBox()
    assert.ok(box.width >= 44 && box.height >= 44)

    await day(3).click()
    await expect(day(3)).toHaveAttribute('aria-pressed', 'true')
    await expect(day(3)).toBeFocused()
    await expect(items).toHaveCount(2)
    await expect(details).toHaveCount(1)
    await expect(details.locator('dt')).toHaveText(['스쿼트', '덤벨 로우', '플랭크'])
    await expect(items.filter({ hasText: 'A 루틴' })).toContainText('실제 소요 시간 2분 5초')
    await expect(items.filter({ hasText: '걷기 30분' })).not.toContainText('실제 소요 시간')
    await expect(details.locator('dd')).toHaveText(['2세트 × 10회', '2세트 × 한쪽 10회', '2세트 × 20초'])
    await day(1).click()
    await expect(day(3)).toHaveAttribute('aria-pressed', 'false')
    await expect(items).toHaveText([/예전 기록/])
    await expect(details).toHaveCount(0)
    await day(1).click()
    await expect(items).toHaveCount(3)
    await day(3).click()
    await clearSelection.click()
    await expect(items).toHaveCount(3)
    await expect(day(3)).toBeFocused()

    await day(1).click()
    await items.getByRole('button', { name: /삭제/ }).click()
    await page.getByRole('dialog').getByRole('button', { name: '기록 삭제' }).click()
    await expect(items).toHaveCount(2)
    await expect(clearSelection).toBeHidden()
    await day(3).click()
    await page.getByRole('button', { name: '이전 달' }).click()
    await expect(clearSelection).toBeHidden()
    await expect(day(30)).toHaveAttribute('aria-pressed', 'false')
    await expect(items).toHaveCount(2)
    await expect(total).toHaveText('측정 시간 합계 2분 15초')
    await day(30).click()
    await expect(total).toHaveText('측정 시간 합계 2분 15초')
    await page.getByRole('button', { name: '다음 달' }).click()
    await expect(total).toHaveText('측정 시간 합계 2분 5초')
  } finally {
    await browser.close()
  }
})

test('the saved app opens without the server and applies complete updates on the next open', async () => {
  const server = { mode: 'up', transform: (html) => html, pageRequests: 0, assetRequests: 0, missingRequests: 0 }
  const proxy = createServer(async (request, response) => {
    if (request.url === '/') server.pageRequests += 1
    if (request.url.startsWith('/assets/')) server.assetRequests += 1
    if (request.url.startsWith('/assets/missing.')) server.missingRequests += 1
    if (server.mode === 'down') return request.socket.destroy()
    if (server.mode === 'splash') return response.setHeader('content-type', 'text/html').end('<h1>waking up</h1>')
    try {
      const upstream = await fetch(`${service.baseUrl}${request.url}`)
      const type = upstream.headers.get('content-type') ?? ''
      const body = Buffer.from(await upstream.arrayBuffer())
      response.writeHead(upstream.status, { 'content-type': type, 'vary': 'Origin' })
      response.end(request.url === '/' ? server.transform(body.toString()) : body)
    } catch {
      response.destroy()
    }
  })
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve))
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 692 }, isMobile: true, hasTouch: true })
    const heading = page.locator('#training-title')
    const cacheNames = () => page.evaluate(() => globalThis.caches.keys())
    const reloadAndCheck = async () => {
      const before = server.pageRequests
      await expect(async () => {
        await page.reload()
        await expect.poll(() => server.pageRequests, { timeout: 500 }).toBeGreaterThan(before)
      }).toPass()
    }
    await page.goto(`http://127.0.0.1:${proxy.address().port}/`)
    await expect(heading).toHaveText('운동 시작')
    assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length), 0)
    await page.evaluate(async () => {
      await navigator.serviceWorker.register('/sw.js')
      await navigator.serviceWorker.ready
    })
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)

    server.mode = 'down'
    await page.reload()
    const nav = page.getByRole('navigation', { name: '주 메뉴' })
    await nav.getByRole('link', { name: '루틴' }).click()
    await page.getByRole('button', { name: '새 루틴 만들기' }).click()
    await page.getByLabel('루틴 이름').fill('오프라인 루틴')
    await page.locator('select[name="exercise"]').selectOption('squat')
    await page.getByLabel('세트', { exact: true }).fill('1')
    await page.getByRole('button', { name: '루틴 등록' }).click()
    await nav.getByRole('link', { name: '운동' }).click()
    await page.reload()
    await page.getByRole('button', { name: '루틴 시작' }).click()
    await expect(page.locator('#demo svg:visible')).toHaveAttribute('data-demo', 'squat')
    assert.deepEqual(
      await page.evaluate(async () => {
        await globalThis.document.fonts.ready
        return [...globalThis.document.fonts].map((font) => font.status)
      }),
      ['loaded', 'loaded']
    )

    const [firstCache] = await cacheNames()
    const savedVoices = await page.evaluate(async (name) => {
      const requests = await (await globalThis.caches.open(name)).keys()
      return requests.filter((request) => request.url.endsWith('.mp3')).length
    }, firstCache)
    assert.equal(savedVoices, 26)
    await page.getByRole('button', { name: '운동 시작', exact: true }).click()
    await page.getByRole('button', { name: '세트 완료', exact: true }).click()
    await expect(page.locator('#session-elapsed')).toContainText('실제 소요 시간')
    await page.getByRole('button', { name: '운동 목록으로' }).click()
    await nav.getByRole('link', { name: '기록' }).click()
    await page.reload()
    await expect(page.locator('#record-list li')).toContainText('오프라인 루틴')
    await expect(page.locator('#record-list li')).toContainText('실제 소요 시간')
    await nav.getByRole('link', { name: '운동' }).click()
    server.mode = 'up'
    server.assetRequests = 0
    server.transform = (html) => html.replace('운동 시작', '운동 시작 2')
    await page.reload()
    await expect(heading).toHaveText('운동 시작')
    await expect
      .poll(() =>
        page.evaluate(async (name) => {
          const names = await globalThis.caches.keys()
          const newest = await globalThis.caches.open(names.at(-1))
          return names.length === 2 && names[0] === name && Boolean(await newest.match('/', { ignoreVary: true }))
        }, firstCache)
      )
      .toBe(true)
    await page.reload()
    await expect(heading).toHaveText('운동 시작 2')

    assert.equal(server.assetRequests, 0)
    server.transform = (html) => html.replace('운동 시작', '운동 시작 2').replace('</body>', '<!-- 3 --></body>')
    await reloadAndCheck()
    await expect.poll(async () => (await cacheNames()).includes(firstCache)).toBe(false)
    const updated = await cacheNames()
    assert.equal(updated.length, 2)
    server.mode = 'splash'
    await reloadAndCheck()
    await reloadAndCheck()
    await expect(heading).toHaveText('운동 시작 2')
    server.mode = 'up'
    server.transform = (html) =>
      html
        .replace('운동 시작', '운동 시작 3')
        .replace('</head>', `<!-- /assets/missing.${'0'.repeat(64)}.js --></head>`)
    await page.reload()
    await expect.poll(() => server.missingRequests).toBeGreaterThan(0)
    await expect.poll(cacheNames).toEqual(updated)
    await page.reload()
    await expect(heading).toHaveText('운동 시작 2')
  } finally {
    await browser.close()
    proxy.closeAllConnections()
    proxy.close()
  }
})

test('the first visible screen is already complete', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 692 }, isMobile: true, hasTouch: true })
    await page.goto(`${service.baseUrl}/#library`)
    await page.getByRole('button', { name: '새 루틴 만들기' }).click()
    await page.getByLabel('루틴 이름').fill('저녁 홈트')
    await page.locator('select[name="exercise"]').selectOption('squat')
    await page.getByRole('button', { name: '루틴 등록' }).click()
    await expect(page.getByRole('article', { name: '저녁 홈트' })).toBeVisible()
    await page.addInitScript(() => {
      globalThis.screens = new Set()
      const sample = () => {
        const title = globalThis.document.querySelector('h1')
        if (title?.checkVisibility({ visibilityProperty: true })) {
          globalThis.screens.add(globalThis.document.querySelector('.workout').innerText)
        }
        globalThis.requestAnimationFrame(sample)
      }
      sample()
      const getAll = globalThis.IDBObjectStore.prototype.getAll
      globalThis.IDBObjectStore.prototype.getAll = function (...args) {
        const until = performance.now() + 60
        while (performance.now() < until);
        return getAll.apply(this, args)
      }
    })
    await page.goto('about:blank')
    await page.goto(service.baseUrl)
    await expect(page.getByRole('button', { name: '루틴 시작' })).toBeVisible()
    await page.waitForTimeout(300)
    const screens = await page.evaluate(() => [...globalThis.screens])
    assert.equal(screens.length, 1, screens.join(' → '))
    assert.match(screens[0], /이번 주[\s\S]*저녁 홈트/)
  } finally {
    await browser.close()
  }
})

test('voice guidance follows the phase cues and remembers being turned off', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 692 }, isMobile: true, hasTouch: true })
    await page.addInitScript(() => {
      globalThis.voices = []
      globalThis.decoded = 0
      const decode = globalThis.BaseAudioContext.prototype.decodeAudioData
      globalThis.BaseAudioContext.prototype.decodeAudioData = async function (...args) {
        const buffer = await decode.apply(this, args)
        globalThis.decoded += 1
        return buffer
      }
      const start = globalThis.AudioBufferSourceNode.prototype.start
      globalThis.AudioBufferSourceNode.prototype.start = function (...args) {
        globalThis.voices.push(this.buffer.duration)
        return start.apply(this, args)
      }
    })
    const played = () => page.evaluate(() => globalThis.voices.length)
    const toggle = page.getByRole('button', { name: '음성 안내' })
    const action = page.locator('#phase-action')
    await page.goto(`${service.baseUrl}/#library`)
    await page.getByRole('button', { name: '새 루틴 만들기' }).click()
    await page.getByLabel('루틴 이름').fill('저녁 홈트')
    await page.locator('select[name="exercise"]').selectOption('squat')
    await page.getByLabel('세트', { exact: true }).fill('2')
    await page.getByRole('button', { name: '루틴 등록' }).click()
    await page.getByRole('navigation', { name: '주 메뉴' }).getByRole('link', { name: '운동' }).click()
    await page.getByRole('button', { name: '루틴 시작' }).click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(() => page.evaluate(() => globalThis.decoded)).toBe(5)
    await expect.poll(played).toBe(1)
    await action.click()
    await expect.poll(played).toBe(2)
    await action.click()
    await expect.poll(played).toBe(3)
    assert.ok((await page.evaluate(() => globalThis.voices)).every((seconds) => seconds > 0.4 && seconds < 3))
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await action.click()
    await page.waitForTimeout(300)
    assert.equal(await played(), 3)

    await page.reload()
    await page.getByRole('button', { name: '기록 없이 종료' }).click()
    await page.getByRole('button', { name: '루틴 시작' }).click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await toggle.click()
    await expect.poll(() => page.evaluate(() => globalThis.decoded)).toBe(5)
    await action.click()
    await expect.poll(played).toBe(1)
  } finally {
    await browser.close()
  }
})

test('cues left over from an ended session do not play in the next one', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.addInitScript(() => {
      globalThis.tones = []
      globalThis.waiting = []
      globalThis.AudioContext.prototype.resume = () => new Promise((resolve) => globalThis.waiting.push(resolve))
      const start = globalThis.OscillatorNode.prototype.start
      globalThis.OscillatorNode.prototype.start = function (when) {
        globalThis.tones.push(this.frequency.value)
        return start.call(this, when)
      }
    })
    await page.goto(`${service.baseUrl}/#library`)
    await page.getByRole('button', { name: '새 루틴 만들기' }).click()
    await page.getByLabel('루틴 이름').fill('저녁 홈트')
    await page.locator('select[name="exercise"]').selectOption('squat')
    await page.getByRole('button', { name: '루틴 등록' }).click()
    await page.getByRole('navigation', { name: '주 메뉴' }).getByRole('link', { name: '운동' }).click()
    const begin = page.getByRole('button', { name: '루틴 시작' })
    await begin.click()
    await page.getByRole('button', { name: '운동 시작' }).click()
    await page.getByRole('button', { name: '운동 종료' }).click()
    await page.getByRole('button', { name: '끝내기' }).click()
    await begin.click()
    await page.evaluate(() => globalThis.waiting.forEach((resolve) => resolve()))
    await expect.poll(() => page.evaluate(() => globalThis.tones)).toEqual([660])
  } finally {
    await browser.close()
  }
})

test('stretches guide holding poses and free stretching', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 692 }, isMobile: true, hasTouch: true })
    await page.goto(`${service.baseUrl}/#library`)
    await page.getByRole('button', { name: '새 루틴 만들기' }).click()
    await page.getByLabel('루틴 이름').fill('마무리')
    const choice = page.locator('select[name="exercise"]')
    for (const [index, id] of ['squat', 'hamstring-stretch', 'free-stretch'].entries()) {
      if (index) await page.getByRole('button', { name: '운동 추가' }).click()
      await choice.last().selectOption(id)
    }
    await expect(page.locator('.exercise summary')).toHaveText([
      '스쿼트 3세트 × 20회',
      '햄스트링 스트레칭 1세트 × 한쪽 30초',
      '자유 스트레칭 1세트 × 180초',
    ])
    const first = page.getByRole('group', { name: '운동 1' })
    await first.locator('summary').click()
    await first.getByLabel('세트 사이 휴식(초)', { exact: true }).fill('120')
    await choice.first().selectOption('chest-stretch')
    await expect(first.getByLabel('세트', { exact: true })).toHaveValue('1')
    await expect(first.getByLabel('세트 사이 휴식(초)', { exact: true })).toHaveValue('120')
    await expect(first.getByLabel('다음 운동 전 휴식(초)', { exact: true })).toHaveValue('20')
    await choice.first().selectOption('squat')
    await first.getByLabel('세트', { exact: true }).fill('1')
    await page.getByRole('button', { name: '루틴 등록' }).click()
    await page.getByRole('navigation', { name: '주 메뉴' }).getByRole('link', { name: '운동' }).click()
    await page.getByRole('button', { name: '루틴 시작' }).click()
    const action = page.locator('#phase-action')
    const detail = page.locator('#phase-instruction')
    const label = page.locator('#tip-focus-label')
    await expect(label).toHaveText('자극')
    for (let step = 0; step < 3; step += 1) await action.click()
    await expect(label).toHaveText('부위')
    await action.click()
    await expect(detail).toHaveText('한쪽 30초씩 편하게 늘려 주세요. 소리가 나면 반대쪽으로 바꾸세요.')
    await expect(page.locator('#session-clock')).toHaveText('1:00')
    await action.click()
    await action.click()
    await expect(detail).toHaveText('특정 자세 없이, 뻐근한 곳을 자유롭게 스트레칭해 주세요. 10초 후 자동 시작해요.')
    await action.click()
    await expect(detail).toHaveText('180초 동안 자유롭게 스트레칭해 주세요.')
    await expect(page.locator('#session-clock')).toHaveText('3:00')
  } finally {
    await browser.close()
  }
})

test('late or repeated taps do not skip the next session phase', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 692 }, isMobile: true, hasTouch: true })
    await page.clock.install()
    await page.goto(`${service.baseUrl}/#library`)
    await page.getByRole('button', { name: '새 루틴 만들기' }).click()
    await page.getByLabel('루틴 이름').fill('저녁 홈트')
    await page.locator('select[name="exercise"]').selectOption('squat')
    await page.getByLabel('세트', { exact: true }).fill('3')
    await page.getByRole('button', { name: '루틴 등록' }).click()
    await page.getByRole('navigation', { name: '주 메뉴' }).getByRole('link', { name: '운동' }).click()
    await page.getByRole('button', { name: '루틴 시작' }).click()
    const action = page.locator('#phase-action')
    const session = page.locator('#session')
    const tapTwice = () =>
      action.evaluate((button) => {
        button.click()
        button.click()
      })
    await action.click()
    await expect(action).not.toHaveAttribute('aria-disabled')
    await tapTwice()
    await expect(session).toHaveAttribute('data-phase', 'rest')
    await expect(page.locator('#session-progress')).toContainText('세트 2/3')
    await expect(action).toHaveCSS('opacity', '1')
    await expect(action).not.toHaveAttribute('aria-disabled')
    await page.evaluate(() => {
      new globalThis.MutationObserver((changes, observer) => {
        observer.disconnect()
        globalThis.document.querySelector('#phase-action').click()
      }).observe(globalThis.document.querySelector('#session'), { attributeFilter: ['data-phase'] })
    })
    await page.clock.runFor(90100)
    await expect(session).toHaveAttribute('data-phase', 'set')
    await expect(page.locator('#session-progress')).toContainText('세트 2/3')
    await action.click()
    await expect(session).toHaveAttribute('data-phase', 'rest')
  } finally {
    await browser.close()
  }
})

test('pausing keeps the remaining time, rep and side of a set or rest', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 692 }, isMobile: true, hasTouch: true })
    await page.clock.install({ time: new Date(2026, 11, 3, 12, 0) })
    await page.goto(`${service.baseUrl}/#library`)
    await page.getByRole('button', { name: '새 루틴 만들기' }).click()
    await page.getByLabel('루틴 이름').fill('저녁 홈트')
    await page.locator('select[name="exercise"]').selectOption('dumbbell-row')
    await page.getByLabel('세트', { exact: true }).fill('2')
    await page.getByLabel('한쪽 횟수', { exact: true }).fill('10')
    await page.getByRole('button', { name: '루틴 등록' }).click()
    await page.getByRole('navigation', { name: '주 메뉴' }).getByRole('link', { name: '운동' }).click()
    await page.getByRole('button', { name: '루틴 시작' }).click()
    const pause = page.locator('#pause-timer')
    const action = page.locator('#phase-action')
    const session = page.locator('#session')
    const clock = page.locator('#session-clock')
    const progress = page.locator('#rep-progress')
    const timerToggle = page.locator('#timer-toggle')
    const end = page.getByRole('button', { name: '운동 종료' })
    const keepGoing = page.getByRole('button', { name: '계속하기' })
    await expect(pause).toHaveText('일시정지')
    await expect(timerToggle).toBeHidden()
    await end.click()
    await page.clock.runFor(20000)
    await keepGoing.click()
    await expect(session).toHaveAttribute('data-phase', 'demo')
    await action.click()
    await expect(pause).toHaveText('일시정지')
    await page.clock.runFor(31000)
    await expect(progress).toContainText('반대쪽 1 / 10회')
    await expect(timerToggle).toHaveAccessibleName('타이머 일시정지')
    await timerToggle.tap()
    await expect(timerToggle).toHaveAccessibleName('타이머 계속')
    await expect(pause).toHaveText('계속')
    const frozen = await clock.textContent()
    await page.clock.runFor(60000)
    await expect(clock).toHaveText(frozen)
    await expect(progress).toContainText('반대쪽 1 / 10회')
    await end.click()
    await keepGoing.click()
    await expect(page.getByRole('dialog')).toBeHidden()
    await page.clock.runFor(60000)
    await expect(clock).toHaveText(frozen)
    await pause.click()
    await expect(pause).toHaveText('일시정지')
    await page.clock.runFor(3000)
    await expect(progress).toContainText('반대쪽 2 / 10회')
    await page.clock.runFor(27000)
    await expect(session).toHaveAttribute('data-phase', 'rest')

    await timerToggle.tap()
    const frozenRest = await clock.textContent()
    await page.clock.runFor(120000)
    await expect(session).toHaveAttribute('data-phase', 'rest')
    await expect(clock).toHaveText(frozenRest)
    await timerToggle.press('Space')
    await expect(pause).toHaveText('일시정지')
    await page.clock.runFor(1500)
    await expect(clock).not.toHaveText(frozenRest)
    await action.click()
    await expect(session).toHaveAttribute('data-phase', 'set')
    await expect(session).not.toHaveAttribute('data-paused')
    await expect(pause).toHaveText('일시정지')
    await pause.click()
    await action.click()
    await expect(session).toHaveAttribute('data-phase', 'complete')
    await expect(pause).toBeHidden()
  } finally {
    await browser.close()
  }
})

test('new exercises start with the recommended sets, targets and rests', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 692 } })
    await page.goto(`${service.baseUrl}/#library`)
    await page.getByRole('button', { name: '새 루틴 만들기' }).click()
    const choice = page.locator('select[name="exercise"]')
    const actual = {}
    for (const id of await choice
      .locator('optgroup option')
      .evaluateAll((options) => options.map(({ value }) => value))) {
      await choice.selectOption(id)
      actual[id] = []
      for (const name of ['sets', 'target', 'rest', 'transitionRest']) {
        actual[id].push(Number(await page.locator(`input[name="${name}"]`).inputValue()))
      }
    }
    assert.deepEqual(actual, {
      'squat': [3, 20, 60, 60],
      'push-up': [3, 12, 75, 60],
      'plank': [2, 40, 45, 30],
      'side-plank': [2, 30, 45, 30],
      'glute-bridge': [3, 20, 45, 45],
      'reverse-lunge': [3, 12, 60, 60],
      'dead-bug': [2, 10, 45, 30],
      'dumbbell-row': [3, 15, 60, 60],
      'romanian-deadlift': [3, 15, 60, 60],
      'shoulder-press': [3, 12, 75, 60],
      'lateral-raise': [3, 15, 45, 45],
      'dumbbell-curl': [3, 15, 45, 45],
      'band-pull-apart': [3, 20, 45, 45],
      'band-row': [3, 15, 60, 60],
      'band-lat-pulldown': [3, 15, 60, 60],
      'band-knee-raise': [2, 12, 45, 30],
      'hamstring-stretch': [1, 30, 20, 20],
      'lunge-stretch': [1, 30, 20, 20],
      'figure-four-stretch': [1, 30, 20, 20],
      'chest-stretch': [1, 30, 20, 20],
      'child-pose': [1, 30, 20, 20],
      'free-stretch': [1, 180, 20, 20],
    })
  } finally {
    await browser.close()
  }
})

test('both routine lists show the configured preparation, workout and rest time', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 692 }, isMobile: true, hasTouch: true })
    await page.goto(`${service.baseUrl}/#records`)
    const backup = {
      app: 'workout',
      version: 1,
      records: [],
      routines: [
        {
          id: 1,
          name: '짧은 루틴',
          rows: [
            { exercise: 'dumbbell-row', sets: 2, target: 2, rest: 5 },
            { exercise: 'plank', sets: 1, target: 5, rest: 600, transitionRest: 600 },
          ],
        },
        { id: 2, name: '걷기', checkOnly: true, rows: [] },
      ],
    }
    await page.getByRole('button', { name: '백업' }).click()
    await page
      .locator('#import-file')
      .setInputFiles({ name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)) })
    await page.getByRole('button', { name: '교체하기' }).click()
    await page.getByRole('button', { name: '닫기' }).click()

    const nav = page.getByRole('navigation', { name: '주 메뉴' })
    const guided = page.getByRole('article', { name: '짧은 루틴' })
    const checkOnly = page.getByRole('article', { name: '걷기' })
    for (const tab of ['운동', '루틴']) {
      await nav.getByRole('link', { name: tab }).click()
      await expect(guided.locator('p')).toHaveText('운동 2개 · 총 3세트 · 약 59초', { useInnerText: true })
      await expect(checkOnly.locator('p')).toHaveText('체크만 하는 루틴', { useInnerText: true })
      assert.equal(await page.locator('html').evaluate((element) => element.scrollWidth), 320)
    }

    await guided.getByRole('button', { name: '수정' }).click()
    const firstRow = page.locator('#exercise-list > fieldset').first()
    await firstRow.locator('summary').click()
    await firstRow.getByLabel('1회 시간(초)', { exact: true }).fill('0')
    await page.getByRole('button', { name: '변경 저장' }).click()
    await expect(guided.locator('p')).toHaveText('운동 2개 · 총 3세트 · 약 59초')
    await nav.getByRole('link', { name: '운동' }).click()
    await expect(guided.locator('p')).toHaveText('운동 2개 · 총 3세트 · 약 59초', {
      useInnerText: true,
    })
  } finally {
    await browser.close()
  }
})

test('ready-made routines show their contents before filling the editor', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 692 }, isMobile: true, hasTouch: true })
    const overflow = () =>
      page.evaluate(() => {
        const dialog = globalThis.document.querySelector('#preset-dialog')
        return [dialog.scrollWidth - dialog.clientWidth, dialog.scrollHeight - dialog.clientHeight]
      })
    await page.goto(`${service.baseUrl}/#library`)
    const open = page.getByRole('button', { name: '바로 쓰는 루틴' })
    const list = page.getByRole('dialog', { name: '바로 쓰는 루틴' })
    const choose = page.getByRole('button', { name: '이 루틴 쓰기' })
    await open.click()
    await expect(list.getByRole('listitem')).toHaveText([
      /전신 A약 27분 · 운동 5개/,
      /전신 B약 26분 · 운동 5개/,
      /보조 운동약 21분 · 운동 5개/,
      /미니멀 전신 7분약 7분 · 운동 4개/,
      /쿨다운 스트레칭약 7분 · 운동 5개/,
    ])
    assert.deepEqual(await overflow(), [0, 0])
    for (const name of ['전신 A', '전신 B', '보조 운동', '미니멀 전신 7분', '쿨다운 스트레칭']) {
      const item = list.getByRole('button', { name })
      await item.click()
      await expect(page.locator('#preset-name')).toHaveText(name)
      await expect(page.locator('#preset-name')).toBeFocused()
      assert.deepEqual(await overflow(), [0, 0], name)
      await page.getByRole('button', { name: '목록으로' }).click()
      await expect(item).toBeFocused()
    }
    await list.getByRole('button', { name: '미니멀 전신 7분' }).click()
    const preview = page.getByRole('dialog', { name: '미니멀 전신 7분' })
    await expect(preview.locator('dt')).toHaveText(['스쿼트', '푸시업', '덤벨 로우', '플랭크'])
    await expect(preview.locator('dd')).toHaveText([
      '1세트 × 20회',
      '1세트 × 12회',
      '1세트 × 한쪽 15회',
      '1세트 × 40초',
    ])
    await page.keyboard.press('Escape')
    await expect(list).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(list).toBeHidden()
    await expect(open).toBeFocused()
    await expect(page.getByRole('article')).toHaveCount(0)

    await open.click()
    await list.getByRole('button', { name: '전신 A' }).click()
    await choose.click()
    await expect(page.getByRole('heading', { name: '루틴 만들기' })).toBeFocused()
    await expect(page.getByLabel('루틴 이름')).toHaveValue('전신 A')
    await expect(page.locator('.exercise summary')).toHaveText([
      '스쿼트 3세트 × 20회',
      '푸시업 3세트 × 12회',
      '덤벨 로우 3세트 × 한쪽 15회',
      '글루트 브리지 3세트 × 20회',
      '플랭크 2세트 × 40초',
    ])
    await page.getByRole('button', { name: '취소' }).click()
    await expect(page.getByRole('article')).toHaveCount(0)
    await open.click()
    await list.getByRole('button', { name: '쿨다운 스트레칭' }).click()
    await choose.click()
    await page.getByRole('button', { name: '루틴 등록' }).click()
    const saved = page.getByRole('article', { name: '쿨다운 스트레칭' })
    await expect(saved).toContainText('운동 5개 · 총 5세트 · 약 7분')
    await saved.getByRole('button', { name: '수정' }).click()
    await expect(page.getByRole('heading', { name: '루틴 수정' })).toBeVisible()
  } finally {
    await browser.close()
  }
})

test('routine tips open from the library and fit a Galaxy S25 PWA', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 692 }, isMobile: true, hasTouch: true })
    await page.goto(`${service.baseUrl}/#library`)
    const open = page.getByRole('button', { name: '팁', exact: true })
    const tips = page.getByRole('dialog', { name: '루틴 조절 팁' })
    await open.click()
    await expect(tips.locator('dt')).toHaveText(['횟수 늘리기', '천천히 하기', '휴식 줄이기', '무게 올리기'])
    assert.deepEqual(
      await tips.evaluate((dialog) => [
        dialog.scrollWidth - dialog.clientWidth,
        dialog.scrollHeight - dialog.clientHeight,
      ]),
      [0, 0]
    )
    await tips.getByRole('button', { name: '닫기' }).click()
    await expect(tips).toBeHidden()
    await expect(open).toBeFocused()
  } finally {
    await browser.close()
  }
})

test('exercises inside a routine can be reordered and saved', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 692 }, isMobile: true, hasTouch: true })
    await page.goto(`${service.baseUrl}/#library`)
    await page.getByRole('button', { name: '새 루틴 만들기' }).click()
    const reorder = page.getByRole('button', { name: '순서 변경' })
    const names = page.locator('#exercise-list .exercise-name')
    await expect(reorder).toBeHidden()
    await page.getByRole('button', { name: '취소' }).click()
    await page.getByRole('button', { name: '바로 쓰는 루틴' }).click()
    await page.getByRole('button', { name: '보조 운동' }).click()
    await page.getByRole('button', { name: '이 루틴 쓰기' }).click()
    await expect(page.getByRole('button', { name: '운동 1 아래로 이동' })).toBeHidden()
    await page.locator('.exercise summary').first().click()
    await page.getByLabel('횟수', { exact: true }).first().fill('9')
    await reorder.click()
    await expect(reorder).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('#exercise-list details[open]')).toHaveCount(0)
    await page
      .locator('.exercise summary')
      .nth(1)
      .click({ position: { x: 20, y: 20 } })
    await expect(page.locator('#exercise-list details[open]')).toHaveCount(0)
    assert.deepEqual(
      await page.evaluate(() => {
        const root = globalThis.document.documentElement
        return [root.scrollWidth - root.clientWidth, root.scrollHeight - root.clientHeight]
      }),
      [0, 0]
    )
    await page.getByRole('button', { name: '운동 1 아래로 이동' }).click()
    await expect(page.getByRole('button', { name: '운동 2 아래로 이동' })).toBeFocused()
    await expect(page.locator('#toast')).toHaveText('사이드 레터럴 레이즈: 2번째')
    await page.getByRole('button', { name: '운동 4 위로 이동' }).click()
    await expect(names).toHaveText([
      '밴드 풀어파트',
      '사이드 레터럴 레이즈',
      '사이드 플랭크',
      '덤벨 컬',
      '밴드 니 레이즈',
    ])
    await expect(page.getByRole('button', { name: '운동 1 위로 이동' })).toHaveAttribute('aria-disabled', 'true')
    await expect(page.getByRole('button', { name: '운동 5 아래로 이동' })).toHaveAttribute('aria-disabled', 'true')
    await reorder.click()
    await page.getByRole('button', { name: '루틴 등록' }).click()
    await expect(page.locator('#editor')).toBeHidden()
    await page.reload()
    const edit = page.getByRole('button', { name: '수정' })
    await edit.click()
    await expect(page.locator('.exercise summary')).toHaveText([
      '밴드 풀어파트 3세트 × 20회',
      '사이드 레터럴 레이즈 3세트 × 9회',
      '사이드 플랭크 2세트 × 한쪽 30초',
      '덤벨 컬 3세트 × 15회',
      '밴드 니 레이즈 2세트 × 한쪽 12회',
    ])
    await reorder.click()
    await page.getByRole('button', { name: '운동 1 아래로 이동' }).click()
    await page.getByRole('button', { name: '취소' }).click()
    await page.getByRole('button', { name: '나가기' }).click()
    await edit.click()
    await expect(reorder).toHaveAttribute('aria-pressed', 'false')
    await expect(names.first()).toHaveText('밴드 풀어파트')
    await reorder.click()
    await page.getByRole('button', { name: '운동 추가' }).click()
    await expect(reorder).toHaveAttribute('aria-pressed', 'false')
    await reorder.click()
    await page.getByRole('button', { name: '변경 저장' }).click()
    await expect(page.locator('select[name="exercise"]').last()).toBeFocused()
  } finally {
    await browser.close()
  }
})

test('duplicating a routine creates an independent draft and preserves check-only mode', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true })
    await page.goto(`${service.baseUrl}/#library`)
    const button = (name) => page.getByRole('button', { name, exact: true })
    const edit = (name) => page.getByRole('article', { name, exact: true }).getByRole('button', { name: '수정' })
    const names = page.locator('#routine-list h2')
    const name = page.getByLabel('루틴 이름')
    await button('새 루틴 만들기').click()
    await expect(button('루틴 복제')).toBeHidden()
    await name.fill('아침')
    await page.locator('select[name="exercise"]').selectOption('squat')
    await button('루틴 등록').click()
    await edit('아침').click()
    await button('루틴 복제').click()
    await expect(name).toHaveValue('아침 (복사본)')
    await button('취소').click()
    await expect(names).toHaveText(['아침'])
    await edit('아침').click()
    await page.locator('.exercise summary').click()
    await page.getByLabel('세트', { exact: true }).fill('5')
    await button('루틴 복제').click()
    await name.fill('저녁')
    await button('루틴 등록').click()
    await expect(names).toHaveText(['아침', '저녁'])
    await page.reload()
    await edit('저녁').click()
    await expect(page.locator('.exercise summary')).toContainText('5세트')
    await page.getByLabel('체크만 하기').check()
    await button('변경 저장').click()
    await edit('저녁').click()
    await button('루틴 복제').click()
    await expect(page.getByLabel('체크만 하기')).toBeChecked()
    await button('루틴 등록').click()
    await expect(names).toHaveText(['아침', '저녁', '저녁 (복사본)'])
    await edit('아침').click()
    await expect(page.locator('.exercise summary')).toContainText('3세트')
    await expect(page.getByLabel('체크만 하기')).not.toBeChecked()
  } finally {
    await browser.close()
  }
})

test('leaving the editor asks only when something was changed', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 692 }, isMobile: true, hasTouch: true })
    await page.goto(`${service.baseUrl}/#library`)
    const create = page.getByRole('button', { name: '새 루틴 만들기' })
    const cancel = page.getByRole('button', { name: '취소' })
    const editor = page.locator('#editor')
    const name = page.getByLabel('루틴 이름')
    const dialog = page.getByRole('dialog', { name: '저장하지 않고 나갈까요?' })
    const usePreset = async () => {
      await page.getByRole('button', { name: '바로 쓰는 루틴' }).click()
      await page.getByRole('button', { name: '보조 운동' }).click()
      await page.getByRole('button', { name: '이 루틴 쓰기' }).click()
    }
    const root = page.locator('html')
    await expect(root).toHaveCSS('overscroll-behavior-y', 'auto')
    await create.click()
    await expect(root).toHaveCSS('overscroll-behavior-y', 'none')
    await cancel.click()
    await expect(editor).toBeHidden()
    await expect(root).toHaveCSS('overscroll-behavior-y', 'auto')
    await create.click()
    await page.keyboard.press('Escape')
    await expect(editor).toBeHidden()

    await usePreset()
    await cancel.click()
    await expect(editor).toBeHidden()
    await usePreset()
    await page.getByRole('button', { name: '순서 변경' }).click()
    await page.getByRole('button', { name: '운동 1 아래로 이동' }).click()
    await cancel.click()
    await expect(dialog.getByRole('button', { name: '계속 편집' })).toBeFocused()
    await dialog.getByRole('button', { name: '계속 편집' }).click()
    await expect(page.locator('#exercise-list .exercise-name').first()).toHaveText('밴드 풀어파트')
    await page.getByRole('button', { name: '운동 2 위로 이동' }).click()
    await cancel.click()
    await expect(editor).toBeHidden()

    await create.click()
    await name.fill('저녁 홈트')
    for (let round = 0; round < 3; round += 1) {
      await page.keyboard.press('Escape')
      await expect(dialog).toBeVisible()
      await dialog.getByRole('button', { name: '계속 편집' }).click()
      await expect(dialog).toBeHidden()
      await expect(name).toHaveValue('저녁 홈트')
      await page.waitForTimeout(300)
    }
    await page.keyboard.press('Escape')
    await dialog.getByRole('button', { name: '나가기' }).click()
    await expect(editor).toBeHidden()
    await expect(page.getByRole('article')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()

    await create.click()
    await expect(name).toHaveValue('')
    await name.fill('저녁 홈트')
    await page.locator('select[name="exercise"]').selectOption('squat')
    await page.getByRole('button', { name: '루틴 등록' }).click()
    await expect(editor).toBeHidden()
    await expect(dialog).toBeHidden()
    await expect(page.getByRole('article', { name: '저녁 홈트' })).toBeVisible()
  } finally {
    await browser.close()
  }
})

test('storage protection is requested once there are routines to keep', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.addInitScript(() => {
      globalThis.persistCalls = 0
      globalThis.navigator.storage.persisted = async () => false
      globalThis.navigator.storage.persist = async () => {
        globalThis.persistCalls += 1
        return true
      }
    })
    const persistCalls = () => page.evaluate(() => globalThis.persistCalls)
    await page.goto(`${service.baseUrl}/#library`)
    await page.getByRole('button', { name: '새 루틴 만들기' }).click()
    assert.equal(await persistCalls(), 0)
    await page.getByLabel('루틴 이름').fill('저녁 홈트')
    await page.locator('select[name="exercise"]').selectOption('squat')
    await page.getByRole('button', { name: '루틴 등록' }).click()
    await expect.poll(persistCalls).toBe(1)
    await page.reload()
    await expect.poll(persistCalls).toBe(1)
  } finally {
    await browser.close()
  }
})

test('backup files restore routines and records and reject invalid data', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 692 } })
    const nav = page.getByRole('navigation', { name: '주 메뉴' })
    const create = async (name) => {
      await nav.getByRole('link', { name: '루틴' }).click()
      await page.getByRole('button', { name: '새 루틴 만들기' }).click()
      await page.getByLabel('루틴 이름').fill(name)
      await page.locator('select[name="exercise"]').selectOption('squat')
      await page.locator('input[name="rest"]').fill('17')
      await page.getByRole('button', { name: '루틴 등록' }).click()
    }
    await page.goto(`${service.baseUrl}/#library`)
    await create('저녁 홈트')
    await page.getByRole('button', { name: '새 루틴 만들기' }).click()
    await page.getByLabel('루틴 이름').fill('계단 오르기')
    await page.getByLabel('체크만 하기').check()
    await page.getByRole('button', { name: '루틴 등록' }).click()
    await nav.getByRole('link', { name: '운동' }).click()
    await page.getByRole('button', { name: '완료 기록' }).click()
    await expect(page.locator('#week-count')).toHaveText('1일 · 1회 완료')

    const openBackup = async () => {
      await nav.getByRole('link', { name: '기록' }).click()
      await page.getByRole('button', { name: '백업' }).click()
    }
    await openBackup()
    const downloading = page.waitForEvent('download')
    await page.getByRole('button', { name: '내보내기' }).click()
    const download = await downloading
    assert.match(download.suggestedFilename(), /^workout-\d{4}-\d{2}-\d{2}\.json$/)
    const chunks = []
    for await (const chunk of await download.createReadStream()) chunks.push(chunk)
    const backup = Buffer.concat(chunks)
    const data = JSON.parse(backup.toString())
    assert.equal(data.routines.length, 2)
    assert.equal(data.version, 1)
    assert.equal(data.records[0].routineId, 2)
    assert.equal(data.records[0].elapsedSeconds, null)
    await page.getByRole('button', { name: '닫기' }).click()

    await create('나중 루틴')
    await openBackup()
    const choose = (buffer) =>
      page.locator('#import-file').setInputFiles({ name: 'backup.txt', mimeType: 'text/plain', buffer })
    const status = page.locator('#backup-status')
    const brokenRow = structuredClone(data)
    brokenRow.routines[0].rows[0].sets = 0
    const excessiveReps = structuredClone(data)
    excessiveReps.routines[0].rows[0].target = 101
    const duplicateId = structuredClone(data)
    duplicateId.routines[1].id = 1
    const missingDuration = structuredClone(data)
    delete missingDuration.records[0].elapsedSeconds
    const negativeDuration = structuredClone(data)
    negativeDuration.records[0].elapsedSeconds = -1
    for (const invalid of [
      'not json',
      'null',
      '{}',
      ...[brokenRow, excessiveReps, duplicateId, missingDuration, negativeDuration].map((value) =>
        JSON.stringify(value)
      ),
    ]) {
      await choose(Buffer.from(invalid))
      await expect(status).toContainText('바뀐 데이터는 없어요')
      await expect(page.locator('#import-confirm')).toBeHidden()
    }
    await expect(page.locator('#routine-list article')).toHaveCount(3)

    await choose(backup)
    await expect(page.locator('#import-summary')).toHaveText('현재 루틴 3개·기록 1개 → 파일 루틴 2개·기록 1개')
    await expect(page.getByRole('button', { name: '취소' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.locator('#routine-list article')).toHaveCount(3)
    await openBackup()
    const unusedPace = structuredClone(data)
    Object.assign(unusedPace.routines[0].rows[0], { exercise: 'plank', repSeconds: 99 })
    await choose(Buffer.from(JSON.stringify(unusedPace)))
    await page.getByRole('button', { name: '취소' }).click()
    await choose(backup)
    await page.getByRole('button', { name: '교체하기' }).click()
    await expect(page.locator('#backup-toast')).toHaveText('루틴 2개·기록 1개를 가져왔어요.')
    await page.getByRole('button', { name: '닫기' }).click()
    await page.reload()
    await expect(page.locator('#record-list li')).toHaveText(/계단 오르기/)
    await nav.getByRole('link', { name: '운동' }).click()
    await expect(page.locator('#training-list h2')).toHaveText(['저녁 홈트', '계단 오르기'])
    await expect(page.locator('.today-mark:visible')).toHaveCount(1)
    await create('새 루틴')
    await expect(page.locator('#routine-list h2')).toHaveText(['저녁 홈트', '계단 오르기', '새 루틴'])
  } finally {
    await browser.close()
  }
})

test('mobile export shares a text file and reports cancellation', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 692 }, isMobile: true, hasTouch: true })
    await page.addInitScript(() => {
      globalThis.navigator.canShare = () => true
      globalThis.navigator.share = async ({ files }) => {
        globalThis.shared = { name: files[0].name, text: await files[0].text() }
        if (globalThis.cancelShare) throw new globalThis.DOMException('', 'AbortError')
      }
    })
    await page.goto(`${service.baseUrl}/#records`)
    const lastBackup = page.locator('#last-backup')
    await page.clock.setFixedTime(new Date(2026, 10, 1, 23, 50))
    await page.getByRole('button', { name: '백업' }).click()
    await expect(lastBackup).toHaveText('아직 내보낸 적이 없어요.')
    await page.getByRole('button', { name: '내보내기' }).click()
    await expect(page.locator('#backup-toast')).toHaveText('백업 파일을 공유했어요.')
    await expect(lastBackup).toHaveText('마지막 내보내기: 11월 1일 (오늘)')
    for (const [date, text] of [
      [new Date(2026, 10, 2, 0, 10), '마지막 내보내기: 11월 1일 (1일 전)'],
      [new Date(2026, 11, 3, 9, 0), '마지막 내보내기: 11월 1일 (32일 전)'],
      [new Date(2027, 0, 1, 9, 0), '마지막 내보내기: 2026년 11월 1일 (61일 전)'],
    ]) {
      await page.clock.setFixedTime(date)
      await page.getByRole('button', { name: '닫기' }).click()
      await page.getByRole('button', { name: '백업' }).click()
      await expect(lastBackup).toHaveText(text)
    }
    const shared = await page.evaluate(() => globalThis.shared)
    assert.match(shared.name, /^workout-.*\.txt$/)
    assert.equal(JSON.parse(shared.text).app, 'workout')
    await page.evaluate(() => {
      globalThis.cancelShare = true
    })
    await page.getByRole('button', { name: '내보내기' }).click()
    await expect(page.locator('#backup-toast')).toHaveText('내보내기를 취소했어요.')
    await expect(lastBackup).toContainText('61일 전')
    await page
      .locator('#import-file')
      .setInputFiles({ name: 'backup.txt', mimeType: 'text/plain', buffer: Buffer.from(shared.text) })
    await expect(page.getByRole('button', { name: '교체하기' })).toBeVisible()
  } finally {
    await browser.close()
  }
})

test('records are grouped under date headings', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 692 }, isMobile: true, hasTouch: true })
    const nav = page.getByRole('navigation', { name: '주 메뉴' })
    await page.clock.setFixedTime(new Date(2025, 11, 31, 9, 0))
    await page.goto(`${service.baseUrl}/#library`)
    await page.getByRole('button', { name: '새 루틴 만들기' }).click()
    await page.getByLabel('루틴 이름').fill('계단 오르기')
    await page.getByLabel('체크만 하기').check()
    await page.getByRole('button', { name: '루틴 등록' }).click()
    await nav.getByRole('link', { name: '운동' }).click()
    const complete = page.getByRole('button', { name: '완료 기록' })
    for (const [date, count] of [
      [new Date(2025, 11, 31, 9, 0), 1],
      [new Date(2026, 11, 1, 9, 0), 1],
      [new Date(2026, 11, 2, 23, 59), 2],
      [new Date(2026, 11, 3, 0, 1), 3],
      [new Date(2026, 11, 3, 11, 43), 4],
    ]) {
      await page.clock.setFixedTime(date)
      await complete.click()
      await expect(page.locator('#week-count')).toContainText(`${count}회 완료`)
      await expect(page.locator('#record-list li')).toHaveCount(0)
    }
    await expect(page.locator('#week-summary a[href="#records"]')).toHaveCount(0)
    await nav.getByRole('link', { name: '기록' }).click()
    await expect(page.getByRole('heading', { name: '운동 기록' })).toBeFocused()
    await expect(page.locator('#record-list h2')).toHaveText([
      '오늘 · 12월 3일 목요일',
      '어제 · 12월 2일 수요일',
      '12월 1일 화요일',
    ])
    await expect(page.locator('#record-list ol').first().locator('time')).toHaveText(['오전 11:43', '오전 12:01'])

    const month = page.locator('#calendar-title')
    const count = page.locator('#calendar-count')
    const done = page.locator('#calendar-days [data-done]')
    const previous = page.getByRole('button', { name: '이전 달' })
    const next = page.getByRole('button', { name: '다음 달' })
    await expect(page.getByRole('table', { name: '2026년 12월' })).toBeVisible()
    await expect(count).toHaveText('3일 · 4회 완료')
    await expect(done).toHaveCount(3)
    await expect(page.locator('#calendar-days [aria-current="date"]').getByRole('button')).toHaveAccessibleName(
      '3일 운동 완료'
    )
    await expect(page.locator('#calendar-days td')).toHaveCount(32)
    await expect(page.locator('#calendar-days tr').first().locator('td')).toHaveText(['', '1', '2', '3', '4', '5', '6'])
    await expect(next).toHaveAttribute('aria-disabled', 'true')
    await previous.click()
    await expect(month).toHaveText('2026년 11월')
    await expect(page.locator('#records-status')).toHaveText('이 달에는 완료한 운동이 없어요.')
    for (let step = 0; step < 11; step += 1) await previous.click()
    await expect(month).toHaveText('2025년 12월')
    await expect(count).toHaveText('1일 · 1회 완료')
    await expect(page.locator('#record-list h2')).toHaveText(['2025년 12월 31일 수요일'])
    await expect(previous).toHaveAttribute('aria-disabled', 'true')
    await expect(previous).toBeFocused()
    await next.click()
    await expect(month).toHaveText('2026년 1월')
    await nav.getByRole('link', { name: '운동' }).click()
    await nav.getByRole('link', { name: '기록' }).click()
    await expect(month).toHaveText('2026년 12월')
  } finally {
    await browser.close()
  }
})

test('every exercise has a demo and fits a Galaxy S25 PWA', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 692 }, isMobile: true, hasTouch: true })
    const overflow = () =>
      page.evaluate(() =>
        [globalThis.document.documentElement, globalThis.document.querySelector('.session-body')].flatMap((box) => [
          box.scrollWidth - box.clientWidth,
          box.scrollHeight - box.clientHeight,
        ])
      )
    await page.goto(`${service.baseUrl}/#library`)
    await page.getByRole('button', { name: '새 루틴 만들기' }).click()
    const choice = page.locator('select[name="exercise"]')
    const groups = await choice
      .locator('optgroup')
      .evaluateAll((items) => items.map((item) => [item.label, item.children.length]))
    assert.deepEqual(groups, [
      ['맨몸', 7],
      ['덤벨', 5],
      ['밴드', 4],
      ['스트레칭', 6],
    ])
    const ids = await choice.locator('optgroup option').evaluateAll((options) => options.map((option) => option.value))
    await page.getByRole('button', { name: '취소' }).click()
    const voiceTypes = await page.evaluate(async (exerciseIds) => {
      const { imports } = JSON.parse(globalThis.document.querySelector('script[type="importmap"]').textContent)
      return Promise.all(
        exerciseIds.map(async (id) => (await fetch(imports[`/assets/voice/${id}.mp3`])).headers.get('content-type'))
      )
    }, ids)
    assert.deepEqual(
      voiceTypes,
      ids.map(() => 'audio/mpeg')
    )
    const nav = page.getByRole('navigation', { name: '주 메뉴' })
    for (const id of ids) {
      await nav.getByRole('link', { name: '루틴' }).click()
      await page.getByRole('button', { name: '새 루틴 만들기' }).click()
      await page.getByLabel('루틴 이름').fill(id)
      await choice.selectOption(id)
      assert.deepEqual(await overflow(), [0, 0, 0, 0], `${id} 편집`)
      await page.getByRole('button', { name: '루틴 등록' }).click()
      await nav.getByRole('link', { name: '운동' }).click()
      await page.getByRole('article', { name: id, exact: true }).getByRole('button', { name: '루틴 시작' }).click()
      await expect(page.locator('#demo svg:visible')).toHaveAttribute('data-demo', id)
      await expect(page.locator('#tip-focus')).toHaveText(/\S/)
      await expect(page.locator('#tip-caution')).toHaveText(/\S/)
      assert.deepEqual(await overflow(), [0, 0, 0, 0], `${id} 시범`)
      await page.getByRole('button', { name: '운동 시작' }).click()
      await expect(page.locator('#tip-focus')).toBeHidden()
      await expect(page.locator('#tip-caution')).toBeVisible()
      assert.deepEqual(await overflow(), [0, 0, 0, 0], `${id} 세트`)
      await page.getByRole('button', { name: '운동 종료' }).click()
      await page.getByRole('button', { name: '끝내기' }).click()
    }
  } finally {
    await browser.close()
  }
})

test('session pictures and timers shrink to fit shorter screens and larger text', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 692 }, isMobile: true, hasTouch: true })
    await page.goto(`${service.baseUrl}/#library`)
    await page.getByRole('button', { name: '새 루틴 만들기' }).click()
    await page.getByLabel('루틴 이름').fill('긴 이름')
    const choice = page.locator('select[name="exercise"]')
    const ids = await choice.locator('optgroup option').evaluateAll((options) => options.map((option) => option.value))
    for (const [index, id] of ids.entries()) {
      if (index) await page.getByRole('button', { name: '운동 추가' }).click()
      await choice.last().selectOption(id)
    }
    await page.getByRole('button', { name: '루틴 등록' }).click()
    await page.getByRole('navigation', { name: '주 메뉴' }).getByRole('link', { name: '운동' }).click()
    await page.getByRole('button', { name: '루틴 시작' }).click()
    const session = page.locator('#session')
    while ((await session.getAttribute('data-phase')) !== 'complete') {
      const phase = `${await page.locator('#phase-title').textContent()}`
      for (const [width, height, fontSize] of [
        [360, 692, 16],
        [375, 667, 16],
        [360, 692, 18],
        [360, 640, 16],
      ]) {
        await page.setViewportSize({ width, height })
        const result = await page.evaluate((size) => {
          globalThis.document.documentElement.style.fontSize = `${size}px`
          const body = globalThis.document.querySelector('.session-body')
          const timer = globalThis.document.querySelector('#session-timer').getBoundingClientRect()
          const picture = globalThis.document.querySelector('#demo svg:not([hidden])')?.getBoundingClientRect()
          return {
            overflow: [body.scrollWidth - body.clientWidth, body.scrollHeight - body.clientHeight],
            square: Math.abs(timer.width - timer.height) < 1,
            visible: !picture?.width || picture.height > 75,
          }
        }, fontSize)
        assert.deepEqual(
          result,
          { overflow: [0, 0], square: true, visible: true },
          `${phase} ${width}x${height} ${fontSize}px`
        )
      }
      await page.locator('#phase-action').click()
    }
  } finally {
    await browser.close()
  }
})

test('one-sided exercises time both sides and announce the switch', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 692 }, reducedMotion: 'reduce' })
    await page.addInitScript(() => {
      globalThis.tones = []
      const start = globalThis.OscillatorNode.prototype.start
      globalThis.OscillatorNode.prototype.start = function (when) {
        globalThis.tones.push(this.frequency.value)
        return start.call(this, when)
      }
    })
    await page.clock.install()
    await page.goto(`${service.baseUrl}/#library`)
    const create = async (name, pace) => {
      await page.getByRole('button', { name: '새 루틴 만들기' }).click()
      await page.getByLabel('루틴 이름').fill(name)
      await page.getByLabel('운동', { exact: true }).selectOption('dumbbell-row')
      await expect(page.getByLabel('한쪽 횟수', { exact: true })).toHaveValue('15')
      await page.getByLabel('한쪽 횟수', { exact: true }).fill('10')
      await page.getByLabel('1회 시간(초)', { exact: true }).fill(pace)
      await page.getByLabel('세트', { exact: true }).fill('1')
      await expect(page.locator('.exercise summary')).toHaveText('덤벨 로우 1세트 × 한쪽 10회')
      await page.getByRole('button', { name: '루틴 등록' }).click()
    }
    await create('박자', '2')
    await create('직접', '0')
    await page.getByRole('navigation', { name: '주 메뉴' }).getByRole('link', { name: '운동' }).click()
    const begin = (name) => page.getByRole('article', { name }).getByRole('button', { name: '루틴 시작' }).click()
    const progress = page.locator('#rep-progress')
    await begin('박자')
    await expect(page.locator('svg[data-demo="dumbbell-row"] .trace').first()).toHaveCSS('animation-name', 'none')
    await page.locator('#demo-playback').click()
    await expect(page.locator('svg[data-demo="dumbbell-row"] .trace').first()).toHaveCSS('animation-name', 'demo-trace')
    await page.getByRole('button', { name: '운동 시작' }).click()
    await expect(page.locator('#session-clock')).toHaveText('0:40')
    await expect(progress).toHaveText('첫 번째 쪽 1 / 10회')
    await page.clock.runFor(19000)
    await expect(progress).toHaveText('첫 번째 쪽 10 / 10회')
    await page.clock.runFor(1200)
    await expect(progress).toHaveText('반대쪽 1 / 10회')
    await expect.poll(() => page.evaluate(() => globalThis.tones)).toEqual([660, 880, 880, 880])
    await page.clock.runFor(20000)
    await expect(page.locator('#phase-title')).toHaveText('루틴 완료')
    await page.getByRole('button', { name: '운동 목록으로' }).click()
    await begin('직접')
    await page.getByRole('button', { name: '운동 시작' }).click()
    await expect(progress).toHaveText('한쪽 10회')
    await expect(page.locator('#phase-instruction')).toContainText('양쪽을 모두 마친 뒤')
    await page.getByRole('button', { name: '운동 종료' }).click()
    await page.getByRole('button', { name: '끝내기' }).click()

    await page.getByRole('navigation', { name: '주 메뉴' }).getByRole('link', { name: '루틴' }).click()
    await page.getByRole('button', { name: '새 루틴 만들기' }).click()
    await page.getByLabel('루틴 이름').fill('버티기')
    await page.getByLabel('운동', { exact: true }).selectOption('side-plank')
    await page.getByLabel('한쪽 유지(초)', { exact: true }).fill('20')
    await page.getByLabel('세트', { exact: true }).fill('1')
    await expect(page.locator('.exercise summary')).toHaveText('사이드 플랭크 1세트 × 한쪽 20초')
    await page.getByRole('button', { name: '루틴 등록' }).click()
    await page.getByRole('navigation', { name: '주 메뉴' }).getByRole('link', { name: '운동' }).click()
    await page.evaluate(() => {
      globalThis.tones = []
    })
    await begin('버티기')
    await page.getByRole('button', { name: '운동 시작' }).click()
    await expect(page.locator('#session-clock')).toHaveText('0:40')
    await expect(progress).toHaveText('첫 번째 쪽')
    await page.clock.runFor(20200)
    await expect(progress).toHaveText('반대쪽')
    await expect.poll(() => page.evaluate(() => globalThis.tones)).toEqual([660, 880, 880, 880])
    await page.clock.runFor(20000)
    await expect(page.locator('#phase-title')).toHaveText('루틴 완료')
  } finally {
    await browser.close()
  }
})

test('ending a session asks first and back requests do not lose progress', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 692 }, isMobile: true, hasTouch: true })
    await page.clock.install()
    await page.goto(`${service.baseUrl}/#library`)
    await page.getByRole('button', { name: '새 루틴 만들기' }).click()
    await page.getByLabel('루틴 이름').fill('저녁 홈트')
    await page.locator('select[name="exercise"]').selectOption('squat')
    await page.getByLabel('세트', { exact: true }).fill('2')
    await page.getByLabel('횟수', { exact: true }).fill('10')
    await page.getByRole('button', { name: '루틴 등록' }).click()
    await page.getByRole('navigation', { name: '주 메뉴' }).getByRole('link', { name: '운동' }).click()
    const start = page.getByRole('button', { name: '루틴 시작' })
    const action = page.locator('#phase-action')
    const session = page.locator('#session')
    const end = page.getByRole('button', { name: '운동 종료' })
    const dialog = page.getByRole('dialog', { name: '운동을 끝낼까요?' })
    const closed = async (count) => {
      await expect(dialog).toBeHidden()
      await expect.poll(() => page.evaluate(() => globalThis.dialogCloses)).toBe(count)
    }
    await page.locator('#end-session-dialog').evaluate((element) => {
      globalThis.dialogCloses = 0
      element.addEventListener('close', () => {
        globalThis.dialogCloses += 1
      })
    })
    const root = page.locator('html')
    await expect(root).toHaveCSS('overscroll-behavior-y', 'auto')
    await start.tap()
    await expect(root).toHaveCSS('overscroll-behavior-y', 'none')
    await action.tap()
    await action.tap()
    await expect(page.locator('#phase-instruction')).toHaveText('다음: 스쿼트 2번째 세트 · 10회')
    await expect(page.locator('#phase-tips')).toBeHidden()
    assert.equal(
      await action.evaluate((button) => globalThis.getComputedStyle(button).backgroundColor),
      'rgb(25, 31, 40)'
    )

    await end.tap()
    await expect(dialog.getByRole('button', { name: '계속하기' })).toBeFocused()
    await dialog.getByRole('button', { name: '계속하기' }).tap()
    await closed(1)
    await expect(session).toHaveAttribute('data-phase', 'rest')
    for (let round = 0; round < 3; round += 1) {
      await page.keyboard.press('Escape')
      await expect(dialog).toBeVisible()
      await page.keyboard.press('Escape')
      await closed(round + 2)
      await expect(session).toBeVisible()
    }

    await page.keyboard.press('Escape')
    await expect(dialog).toBeVisible()
    await page.locator('#end-session-dialog').evaluate((element) => {
      element.close()
      element.showModal()
    })
    await expect.poll(() => page.evaluate(() => globalThis.dialogCloses)).toBe(5)
    await page.keyboard.press('Escape')
    await closed(6)

    await end.tap()
    await page.clock.runFor(60000)
    await expect(dialog).toBeVisible()
    await expect(session).toHaveAttribute('data-phase', 'rest')
    await dialog.getByRole('button', { name: '계속하기' }).tap()
    await closed(7)
    await page.clock.runFor(122000)
    await expect(session).toHaveAttribute('data-phase', 'complete')
    await expect(page.locator('#phase-title')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(session).toBeHidden()
    await expect(page.locator('#week-count')).toHaveText('1일 · 1회 완료')

    await start.tap()
    await end.tap()
    await dialog.getByRole('button', { name: '끝내기' }).tap()
    await expect(session).toBeHidden()
    await expect(root).toHaveCSS('overscroll-behavior-y', 'auto')
    await expect(page.locator('#week-count')).toHaveText('1일 · 1회 완료')
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
  } finally {
    await browser.close()
  }
})

test('browser history Back protects unfinished edits and sessions', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 692 }, isMobile: true, hasTouch: true })
    const nav = page.getByRole('navigation', { name: '주 메뉴' })
    const name = page.getByLabel('루틴 이름')
    const editor = page.locator('#editor')
    const session = page.locator('#session')
    const leave = page.getByRole('dialog', { name: '저장하지 않고 나갈까요?' })
    const end = page.getByRole('dialog', { name: '운동을 끝낼까요?' })
    await page.goto(service.baseUrl)
    await nav.getByRole('link', { name: '루틴' }).click()
    await page.getByRole('button', { name: '새 루틴 만들기' }).click()
    await name.fill('아직 저장하지 않은 루틴')
    await page.goBack()
    await expect(leave).toBeVisible()
    await leave.getByRole('button', { name: '계속 편집' }).click()
    await expect(name).toHaveValue('아직 저장하지 않은 루틴')
    await page.goBack()
    await leave.getByRole('button', { name: '나가기' }).click()
    await expect(editor).toBeHidden()
    await expect(page).toHaveURL(`${service.baseUrl}/#library`)
    await page.goBack()
    await expect(page.locator('#training')).toBeVisible()

    await nav.getByRole('link', { name: '루틴' }).click()
    await page.getByRole('button', { name: '새 루틴 만들기' }).click()
    await name.fill('저녁 홈트')
    await page.locator('select[name="exercise"]').selectOption('squat')
    await page.getByRole('button', { name: '루틴 등록' }).click()
    await nav.getByRole('link', { name: '운동' }).click()
    await page.getByRole('button', { name: '루틴 시작' }).click()
    await page.goBack()
    await expect(end).toBeVisible()
    await end.getByRole('button', { name: '계속하기' }).click()
    await expect(session).toHaveAttribute('data-phase', 'demo')
    await page.goBack()
    await end.getByRole('button', { name: '끝내기' }).click()
    await expect(session).toBeHidden()
    await expect(page).toHaveURL(`${service.baseUrl}/#training`)
    await page.goBack()
    await expect(page.locator('#library')).toBeVisible()
  } finally {
    await browser.close()
  }
})

test('actual elapsed time includes preparation and pauses and stops at completion', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 692 }, isMobile: true, hasTouch: true })
    const now = new Date(2026, 11, 3, 12).getTime()
    await page.clock.install({ time: now })
    await page.clock.pauseAt(now + 60000)
    await page.goto(`${service.baseUrl}/#library`)
    const nav = page.getByRole('navigation', { name: '주 메뉴' })
    await page.getByRole('button', { name: '새 루틴 만들기' }).click()
    await page.getByLabel('루틴 이름').fill('짧은 루틴')
    await page.locator('select[name="exercise"]').selectOption('squat')
    await page.getByLabel('세트', { exact: true }).fill('1')
    await page.getByLabel('횟수', { exact: true }).fill('2')
    await page.getByRole('button', { name: '루틴 등록' }).click()
    await nav.getByRole('link', { name: '운동' }).click()
    await page.getByRole('button', { name: '루틴 시작' }).click()
    await page.clock.runFor(10000)
    await expect(page.locator('#session')).toHaveAttribute('data-phase', 'set')
    const timer = page.locator('#timer-toggle')
    await timer.tap()
    await page.clock.fastForward(65000)
    await expect(page.locator('#session-clock')).toHaveText('0:06')
    await timer.tap()
    await page.clock.runFor(6000)
    const elapsed = page.locator('#session-elapsed')
    await expect(elapsed).toHaveText('실제 소요 시간 1분 21초')
    await page.clock.fastForward(120000)
    await expect(elapsed).toHaveText('실제 소요 시간 1분 21초')
    await page.getByRole('button', { name: '운동 목록으로' }).click()
    await nav.getByRole('link', { name: '기록' }).click()
    await page.reload()
    await expect(page.locator('#record-list li')).toContainText('실제 소요 시간 1분 21초')
    const [record] = await readRecords(page)
    assert.equal(record.elapsedSeconds, 81)
    assert.equal(record.date, new Date(now + 141000).toISOString())
    await page.clock.resume()
    await page.evaluate(() => {
      globalThis.navigator.canShare = () => false
    })
    await page.getByRole('button', { name: '백업' }).click()
    const downloading = page.waitForEvent('download')
    await page.getByRole('button', { name: '내보내기' }).click()
    const download = await downloading
    const chunks = []
    for await (const chunk of await download.createReadStream()) chunks.push(chunk)
    const backup = JSON.parse(Buffer.concat(chunks).toString())
    assert.equal(backup.records[0].elapsedSeconds, 81)
  } finally {
    await browser.close()
  }
})

test('workouts longer than an hour show hours in the elapsed time', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 692 }, isMobile: true, hasTouch: true })
    const now = new Date(2026, 11, 3, 12).getTime()
    await page.clock.install({ time: now })
    await page.clock.pauseAt(now + 60000)
    await page.goto(`${service.baseUrl}/#library`)
    const nav = page.getByRole('navigation', { name: '주 메뉴' })
    await page.getByRole('button', { name: '새 루틴 만들기' }).click()
    await page.getByLabel('루틴 이름').fill('긴 루틴')
    await page.locator('select[name="exercise"]').selectOption('squat')
    await page.getByLabel('세트', { exact: true }).fill('1')
    await page.getByLabel('횟수', { exact: true }).fill('2')
    await page.getByRole('button', { name: '루틴 등록' }).click()
    await nav.getByRole('link', { name: '운동' }).click()
    await page.getByRole('button', { name: '루틴 시작' }).click()
    await page.clock.runFor(10000)
    await expect(page.locator('#session')).toHaveAttribute('data-phase', 'set')
    const timer = page.locator('#timer-toggle')
    await timer.tap()
    await page.clock.fastForward(3665000)
    await timer.tap()
    await page.clock.runFor(6000)
    await expect(page.locator('#session-elapsed')).toHaveText('실제 소요 시간 1시간 1분 21초')
    await page.clock.runFor(500)
    await page.getByRole('button', { name: '운동 목록으로' }).click()
    await nav.getByRole('link', { name: '기록' }).click()
    await expect(page.locator('#record-list li')).toContainText('실제 소요 시간 1시간 1분 21초')
    const [record] = await readRecords(page)
    assert.equal(record.elapsedSeconds, 3681)
  } finally {
    await browser.close()
  }
})

test('previous retraces real phases, skipping zero rests and undoing completed sets', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true })
    const button = (name) => page.getByRole('button', { name, exact: true })
    const previous = button('이전')
    const title = page.locator('#phase-title')
    await page.goto(`${service.baseUrl}/#library`)
    await button('새 루틴 만들기').click()
    await page.getByLabel('루틴 이름').fill('단계 돌아가기')
    await page.locator('select[name="exercise"]').selectOption('squat')
    await page.getByLabel('세트', { exact: true }).fill('2')
    await page.locator('input[name="rest"]').fill('0')
    await page.getByLabel('다음 운동 전 휴식(초)', { exact: true }).fill('30')
    await button('운동 추가').click()
    await page.locator('select[name="exercise"]').last().selectOption('plank')
    await page.getByLabel('세트', { exact: true }).last().fill('1')
    await button('루틴 등록').click()
    await page.getByRole('navigation').getByRole('link', { name: '운동' }).click()
    await button('루틴 시작').click()
    await expect(previous).toBeHidden()
    await button('운동 시작').click()
    await button('세트 완료').click()
    await previous.click()
    await expect(page.locator('#session-progress')).toContainText('세트 1/2')
    await previous.click()
    await expect(title).toHaveText('스쿼트 시범')
    await expect(previous).toBeHidden()
    await button('운동 시작').click()
    await button('세트 완료').click()
    await button('세트 완료').click()
    await button('휴식 건너뛰기').click()
    await expect(title).toHaveText('플랭크 시범')
    await previous.click()
    await expect(title).toHaveText('다음 운동 전 휴식')
    await expect(page.locator('#session-clock')).toHaveText('0:30')
    await previous.click()
    await expect(page.locator('#session-progress')).toContainText('세트 2/2')
    await button('세트 완료').click()
    await button('휴식 건너뛰기').click()
    await button('운동 시작').click()
    await button('세트 완료').click()
    await expect(previous).toBeHidden()
    await expect(page.locator('#session-week')).toBeVisible()
    const records = await readRecords(page)
    assert.equal(records.length, 1)
    assert.deepEqual(
      records[0].rows.map((row) => row.sets),
      [2, 1]
    )
  } finally {
    await browser.close()
  }
})

test('skipping an exercise preserves only completed sets across resume and never edits the routine', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true })
    const button = (name) => page.getByRole('button', { name, exact: true })
    const skip = async () => {
      await button('이 운동 건너뛰기').click()
      await button('건너뛰기').click()
    }
    await page.goto(`${service.baseUrl}/#library`)
    await button('새 루틴 만들기').click()
    await page.getByLabel('루틴 이름').fill('두 운동')
    await page.locator('select[name="exercise"]').selectOption('squat')
    await button('운동 추가').click()
    await page.locator('select[name="exercise"]').last().selectOption('plank')
    await button('루틴 등록').click()
    await page.getByRole('navigation').getByRole('link', { name: '운동' }).click()
    await button('루틴 시작').click()
    await button('운동 시작').click()
    await button('이 운동 건너뛰기').click()
    await expect(page.getByRole('dialog')).toContainText('스쿼트')
    await expect(page.locator('#session')).toHaveAttribute('data-paused', '')
    await button('계속하기').click()
    await expect(page.locator('#session')).not.toHaveAttribute('data-paused')
    await button('세트 완료').click()
    await expect(page.locator('#session')).toHaveAttribute('data-phase', 'rest')
    await skip()
    await expect(page.locator('#phase-title')).toHaveText('플랭크 시범')
    await page.reload()
    await button('이어하기').click()
    await button('이전').click()
    await expect(page.locator('#phase-title')).toHaveText('세트 사이 휴식')
    await skip()
    await skip()
    await expect(page.locator('#session-summary')).toHaveText('운동 1개 · 총 1세트')
    await expect(page.locator('#session-week')).toBeVisible()
    const [record] = await readRecords(page)
    assert.deepEqual(
      record.rows.map(({ exercise, sets }) => [exercise, sets]),
      [['squat', 1]]
    )
    await button('운동 목록으로').click()
    await button('루틴 시작').click()
    await expect(page.locator('#session-progress')).toContainText('세트 1/3')
    await skip()
    await expect(page.locator('#phase-title')).toHaveText('플랭크 시범')
    await skip()
    await expect(page.locator('#session')).toBeHidden()
    await expect(page.locator('#toast')).toContainText('기록하지 않았어요')
    await page.reload()
    await expect(button('루틴 시작')).toBeVisible()
    await expect(button('이어하기')).toBeHidden()
    assert.equal((await readRecords(page)).length, 1)
  } finally {
    await browser.close()
  }
})

test('interrupted workouts resume paused across phases and finish with one measured summary', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 692 }, isMobile: true, hasTouch: true })
    const now = new Date(2026, 11, 3, 12).getTime()
    await page.clock.install({ time: now })
    await page.clock.pauseAt(now + 60000)
    await page.goto(`${service.baseUrl}/#library`)
    const button = (name) => page.getByRole('button', { name, exact: true })
    await button('새 루틴 만들기').click()
    await page.getByLabel('루틴 이름').fill('점심 운동')
    await page.locator('select[name="exercise"]').selectOption('squat')
    await page.getByLabel('세트', { exact: true }).fill('2')
    await page.getByLabel('횟수', { exact: true }).fill('2')
    await page.locator('input[name="rest"]').fill('5')
    await button('루틴 등록').click()
    await page.getByRole('navigation').getByRole('link', { name: '운동' }).click()
    await button('직접 기록').click()
    await button('어제').click()
    await page.getByRole('radio').check()
    await button('완료 기록').click()
    await expect(page.locator('#week-count')).toHaveText('1일 · 1회 완료')
    const bar = page.getByRole('progressbar', { name: '전체 운동 진행률' })
    const resume = async (phase, remaining, percent) => {
      await page.reload()
      await expect(page.locator('#unfinished-name')).toHaveText('점심 운동')
      await page.clock.fastForward(60000)
      await button('이어하기').click()
      await expect(page.locator('#session')).toHaveAttribute('data-phase', phase)
      await expect(page.locator('#session')).toHaveAttribute('data-paused', '')
      await expect(page.locator('#session-clock')).toHaveText(remaining)
      await expect(bar).toHaveAttribute('value', String(percent))
      await button('계속').click()
    }
    await button('루틴 시작').click()
    await page.clock.runFor(3000)
    await resume('demo', '0:07', 0)
    await page.clock.runFor(10000)
    await resume('set', '0:03', 25)
    await page.clock.runFor(5000)
    await resume('rest', '0:03', 50)
    await expect(page.locator('#session-percent')).toHaveText('1세트 남음 · 50%')
    await page.clock.runFor(9000)
    await expect(bar).toHaveAttribute('value', '100')
    await expect(page.locator('#session-summary')).toHaveText('운동 1개 · 총 2세트')
    await expect(page.locator('#session-elapsed')).toHaveText('실제 소요 시간 27초')
    await expect(page.locator('#session-week')).toHaveText('이번 주 2일째 운동했어요.')
    await page.reload()
    await expect(page.locator('#week-count')).toHaveText('2일 · 2회 완료')
    await expect(button('이어하기')).toBeHidden()
    await button('루틴 시작').click()
    await page.reload()
    await button('기록 없이 종료').click()
    await page.reload()
    await expect(button('루틴 시작')).toBeVisible()
    await expect(button('이어하기')).toBeHidden()
    await button('루틴 시작').click()
    await page.reload()
    await expect(button('이어하기')).toBeVisible()
    await page.clock.fastForward(12 * 60 * 60 * 1000)
    await page.reload()
    await expect(button('루틴 시작')).toBeVisible()
    await expect(button('이어하기')).toBeHidden()
    assert.equal((await readRecords(page)).length, 2)
  } finally {
    await browser.close()
  }
})

test('the ten-second preparation timer can be paused before automatic start', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 692 }, isMobile: true, hasTouch: true })
    const now = Date.now()
    await page.clock.install({ time: now })
    await page.clock.pauseAt(now + 60000)
    await page.goto(`${service.baseUrl}/#library`)
    await page.getByRole('button', { name: '새 루틴 만들기' }).click()
    await page.getByLabel('루틴 이름').fill('저녁 홈트')
    await page.locator('select[name="exercise"]').selectOption('squat')
    await page.getByRole('button', { name: '루틴 등록' }).click()
    await page.getByRole('navigation', { name: '주 메뉴' }).getByRole('link', { name: '운동' }).click()
    await page.getByRole('button', { name: '루틴 시작' }).click()
    const session = page.locator('#session')
    const clock = page.locator('#session-clock')
    const pause = page.locator('#pause-timer')
    await expect(clock).toHaveText('0:10')
    await expect(page.locator('#phase-instruction')).toContainText('10초 후 자동 시작')
    await page.clock.runFor(9000)
    await expect(session).toHaveAttribute('data-phase', 'demo')
    await expect(clock).toHaveText('0:01')
    await pause.click()
    await page.clock.runFor(15000)
    await expect(session).toHaveAttribute('data-phase', 'demo')
    await expect(clock).toHaveText('0:01')
    await expect(pause).toHaveText('계속')
    await pause.click()
    await page.clock.runFor(1000)
    await expect(session).toHaveAttribute('data-phase', 'set')
  } finally {
    await browser.close()
  }
})

test('existing single routine is migrated once into the saved list', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    const seedPage = `${service.baseUrl}/legacy-seed`
    await page.route(seedPage, (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
    await page.goto(seedPage)
    await page.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const request = globalThis.indexedDB.open('workout', 1)
          request.onupgradeneeded = () => {
            request.result
              .createObjectStore('routines')
              .put([{ exercise: 'squat', sets: 3, target: 12, rest: 30 }], 'current')
          }
          request.onsuccess = () => {
            request.result.close()
            resolve()
          }
          request.onerror = () => reject(request.error)
        })
    )
    await page.goto(`${service.baseUrl}/#library`)
    const saved = page.getByRole('article', { name: '내 루틴' })
    await expect(saved).toContainText('총 3세트')
    await page.reload()
    await expect(saved).toHaveCount(1)
    await saved.getByRole('button', { name: '수정' }).click()
    await expect(page.getByLabel('횟수', { exact: true })).toHaveValue('12')
    await expect(page.getByLabel('1회 시간(초)', { exact: true })).toHaveValue('3')
    await expect(page.getByLabel('다음 운동 전 휴식(초)', { exact: true })).toHaveValue('30')
    await page.getByLabel('체크만 하기').check()
    await page.getByRole('button', { name: '변경 저장' }).click()
    await page.getByRole('navigation', { name: '주 메뉴' }).getByRole('link', { name: '운동' }).click()
    await saved.getByRole('button', { name: '완료 기록' }).click()
    await expect(page.locator('#toast')).toHaveText('내 루틴 완료를 기록했어요.')
    const [record] = await readRecords(page)
    assert.equal(record.routineId, 1)
    assert.deepEqual(record.rows, [])
  } finally {
    await browser.close()
  }
})

test('record read errors follow the visible tab and recovery preserves other messages', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.addInitScript(() => {
      const getAll = globalThis.IDBObjectStore.prototype.getAll
      globalThis.IDBObjectStore.prototype.getAll = function (...args) {
        if (this.name === 'completed-workouts' && !globalThis.document.documentElement.hasAttribute('data-retry')) {
          throw new Error('Record read failed')
        }
        return getAll.apply(this, args)
      }
    })
    await page.goto(`${service.baseUrl}/`)
    const error = '운동 기록을 불러오지 못했어요.'
    const training = page.locator('#training')
    const records = page.locator('#records')
    const empty = '저장된 루틴이 없어요. 먼저 루틴을 만들어 보세요.'
    await expect(page.locator('#training-status')).toHaveText(empty)
    await expect(training.getByText(error, { exact: true })).toBeVisible()
    await expect(records).not.toContainText(error)

    await page.getByRole('navigation', { name: '주 메뉴' }).getByRole('link', { name: '기록' }).click()
    await expect(records.getByText(error, { exact: true })).toBeVisible()
    await expect(training).not.toContainText(error)
    const other = '기록을 삭제하지 못했어요.'
    await page.evaluate(async (message) => {
      globalThis.document.querySelector('#records-status').textContent = message
      globalThis.document.documentElement.setAttribute('data-retry', '')
      const { imports } = JSON.parse(globalThis.document.querySelector('script[type="importmap"]').textContent)
      const { refreshRecords } = await import(imports['/assets/workout-records.js'])
      await refreshRecords()
    }, other)
    await expect(records).not.toContainText(error)
    await expect(page.locator('#records-status')).toHaveText(other)
    await expect(page.locator('#training-status')).toHaveText(empty)
  } finally {
    await browser.close()
  }
})
