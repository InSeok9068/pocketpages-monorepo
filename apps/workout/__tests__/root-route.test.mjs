import assert from 'node:assert/strict'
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
  const paths = ['/assets/workout.js', '/assets/workout-store.js', '/assets/workout-device.js']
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
    await page.getByRole('button', { name: '운동 추가' }).click()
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
    await expect(first.locator('summary')).toHaveText('스쿼트 2세트 × 10회')
    await first.getByLabel('횟수', { exact: true }).fill('7')
    await expect(first.getByLabel('1회 시간(초)', { exact: true })).toHaveValue('3')
    await first.getByLabel('1회 시간(초)', { exact: true }).fill('1')
    await first.getByLabel('세트 사이 휴식(초)', { exact: true }).fill('2')
    await first.getByLabel('다음 운동 전 휴식(초)', { exact: true }).fill('4')
    await second.locator('summary').click()
    await second.getByLabel('유지 시간(초)', { exact: true }).fill('1')
    await expect(second.getByLabel('1회 시간(초)', { exact: true })).toBeHidden()
    await page.getByRole('button', { name: '루틴 등록' }).click()
    await expect(page.getByRole('status')).toHaveText('이 브라우저에 루틴을 저장했어요.')
    await page.getByRole('button', { name: '새 루틴 만들기' }).click()
    await page.getByLabel('루틴 이름').fill('아침 홈트')
    await first.locator('summary').click()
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
    await page.clock.fastForward(9000)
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
    await expect(page.locator('#session-progress')).toContainText('세트 2 / 2')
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
    await nav.getByRole('link', { name: '기록' }).click()
    await expect(page.locator('#record-list li')).toHaveText(/저녁 홈트/)
    await page.reload()
    await expect(nav.getByRole('link', { name: '기록' })).toHaveAttribute('aria-current', 'page')
    await expect(page.locator('#record-list li')).toHaveText(/저녁 홈트/)
    const [record] = await readRecords(page)
    assert.equal(record.routineId, 1)
    assert.deepEqual(record.rows, [
      { exercise: 'squat', sets: 2, target: 9, rest: 2, transitionRest: 4, repSeconds: 1 },
      { exercise: 'plank', sets: 1, target: 1, rest: 20, transitionRest: 20, repSeconds: 3 },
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
    await expect(page.getByRole('status')).toHaveText('루틴을 삭제했어요.')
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
    await page.locator('.exercise summary').click()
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
    const quick = page.getByRole('article', { name: '계단 오르기' })
    await quick.getByRole('button', { name: '완료 기록' }).click()
    await expect(page.getByRole('status')).toHaveText('계단 오르기 완료를 기록했어요.')
    await expect(page.locator('#session')).toBeHidden()
    await nav.getByRole('link', { name: '기록' }).click()
    await page.reload()
    await expect(page.locator('#record-list li')).toHaveText([/계단 오르기/])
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
    await expect(page.getByRole('status')).toHaveText('기록을 삭제했어요.')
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
    await page.locator('.exercise summary').click()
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
        const session = globalThis.document.querySelector('#session')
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
      await page.locator('.exercise summary').click()
      assert.deepEqual(await overflow(), [0, 0, 0], '운동 하나를 펼친 루틴 만들기')
      await page.getByRole('button', { name: '루틴 등록' }).click()
    }
    assert.deepEqual(await overflow(), [0, 0, 0], '루틴')
    await nav.getByRole('link', { name: '운동' }).click()
    const start = page.getByRole('article', { name: '저녁 홈트' }).getByRole('button', { name: '루틴 시작' })
    for (const phase of ['demo', 'set', 'complete']) {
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
    await expect(page.getByRole('status')).toHaveText('셋: 1번째')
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
    await page.getByRole('button', { name: '루틴 등록' }).click()
    await expect.poll(persistCalls).toBe(1)
    await page.reload()
    await expect.poll(persistCalls).toBe(1)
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
    await expect(page.getByRole('status')).toHaveText('내 루틴 완료를 기록했어요.')
    const [record] = await readRecords(page)
    assert.equal(record.routineId, 1)
    assert.deepEqual(record.rows, [])
  } finally {
    await browser.close()
  }
})
