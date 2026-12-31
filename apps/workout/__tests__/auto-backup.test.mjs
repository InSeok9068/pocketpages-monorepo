import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { after, before, test } from 'node:test'
import { chromium, expect } from '@playwright/test'

import { startFreshService } from './fresh-service.mjs'

const DAY = 86400000
const phone = { viewport: { width: 360, height: 692 }, isMobile: true, hasTouch: true }
let service
let browser

before(async () => {
  service = await startFreshService({ port: 8095 })
  browser = await chromium.launch()
})

after(async () => {
  await browser?.close()
  await service?.stop()
})

function ageBackups(milliseconds) {
  const database = new DatabaseSync(service.databasePath, { timeout: 5000 })
  const shift = (value) => new Date(Date.parse(value) - milliseconds).toISOString().replace('T', ' ')
  for (const row of database.prepare('SELECT id, created, updated FROM backups').all()) {
    database
      .prepare('UPDATE backups SET created = ?, updated = ? WHERE id = ?')
      .run(shift(row.created), shift(row.updated), row.id)
  }
  database.close()
}

async function readRows() {
  return (await service.admin('GET', 'collections/backups/records?perPage=100&sort=-created')).items
}

async function openPhone(initScript) {
  const context = await browser.newContext(phone)
  const page = await context.newPage()
  if (initScript) await page.addInitScript(initScript)
  page.saves = 0
  page.on('request', (request) => {
    if (request.url().endsWith('/api/vault/save')) page.saves += 1
  })
  page.on('pageerror', (error) => assert.fail(error.message))
  await page.goto(service.baseUrl)
  return page
}

const go = (page, name) => page.locator('#bottom-nav').getByRole('link', { name }).click()
const button = (page, name) => page.getByRole('button', { name, exact: true })
const status = (page) => page.locator('#backup-status')
const toast = (page) => page.locator('#backup-toast')

async function createCheckRoutine(page, name) {
  await go(page, '루틴')
  await button(page, '새 루틴 만들기').click()
  await page.getByLabel('루틴 이름').fill(name)
  await page.getByLabel('체크만 하기').check()
  await button(page, '루틴 등록').click()
  await go(page, '운동')
}

async function openBackup(page) {
  await go(page, '기록')
  await button(page, '백업').click()
}

async function checkFit(page, label) {
  const result = await page
    .locator('#backup-dialog')
    .evaluate((dialog) => [dialog.scrollWidth - dialog.clientWidth, dialog.scrollHeight - dialog.clientHeight])
  assert.deepEqual(result, [0, 0], label)
}

async function enable(page) {
  await openBackup(page)
  await checkFit(page, '메뉴')
  await button(page, '켜기').click()
  const key = await page.locator('#auto-key').textContent()
  assert.match(key, /^([0-9A-HJKMNP-TV-Z]{4}-){6}[0-9A-HJKMNP-TV-Z]{4}$/)
  await checkFit(page, '켜기')
  await page.locator('#enable-auto').click()
  await expect(status(page)).toContainText('먼저 복구 키를 보관')
  await page.getByLabel('복구 키를 보관했어요').check()
  await page.locator('#enable-auto').click()
  await expect(toast(page)).toHaveText('자동 백업을 켰어요. 첫 백업도 올렸어요.')
  await expect(status(page)).toBeEmpty()
  await expect(page.locator('#auto-summary')).toContainText('켜짐 · 마지막')
  return key
}

async function findWithKey(page, key) {
  await page.locator('#auto-restore').click()
  await page.getByLabel('복구 키', { exact: true }).fill(key)
  await button(page, '백업 찾기').click()
}

test('a second phone restores an encrypted backup with the recovery key', async () => {
  const first = await openPhone()
  await createCheckRoutine(first, '비밀 루틴 이름')
  await button(first, '완료 기록').click()
  await expect(first.locator('#week-count')).toHaveText('1일 · 1회 완료')
  assert.equal(first.saves, 0)
  const key = await enable(first)
  const [row] = await readRows()
  const plain = Buffer.from(row.data, 'base64')
  assert.ok(!plain.includes('비밀') && !plain.includes('workout'))
  assert.notDeepEqual([...plain.subarray(0, 2)], [0x1f, 0x8b])
  assert.ok(!service.output().includes(key))
  await button(first, '닫기').click()

  ageBackups(DAY)
  await go(first, '운동')
  await button(first, '완료 기록').click()
  await expect.poll(async () => (await readRows()).length).toBe(2)

  const second = await openPhone()
  await createCheckRoutine(second, '새 폰 루틴')
  await openBackup(second)
  await findWithKey(second, ` ${key.toLowerCase().replaceAll('-', ' ')} `)
  const versions = second.locator('#restore-versions button')
  await expect(versions).toHaveText([/루틴 1개·기록 2개/, /루틴 1개·기록 1개/])
  await checkFit(second, '복원 목록')
  await versions.last().click()
  await expect(second.locator('#import-summary')).toHaveText('현재 루틴 1개·기록 0개 → 서버 백업 루틴 1개·기록 1개')
  await button(second, '취소').click()
  await expect(toast(second)).toHaveText('가져오기를 취소했어요.')
  await findWithKey(second, key)
  await versions.first().click()
  await button(second, '교체하기').click()
  await expect(toast(second)).toHaveText('루틴 1개·기록 2개를 가져왔어요. 이 휴대폰에서도 자동 백업을 이어서 켰어요.')
  await expect(second.locator('#auto-summary')).toContainText('켜짐')
  await button(second, '닫기').click()
  await go(second, '운동')
  await expect(second.locator('#training-list h2')).toHaveText(['비밀 루틴 이름'])
  await expect(second.locator('#week-count')).toHaveText('1일 · 2회 완료')
  await second.reload()
  await second.waitForTimeout(500)
  assert.equal(second.saves, 0)
})

test('restoring another key stops pending and future uploads only after confirmation', async () => {
  const other = await openPhone()
  await createCheckRoutine(other, '복원할 루틴')
  const otherKey = await enable(other)
  const page = await openPhone()
  await createCheckRoutine(page, '기존 루틴')
  const key = await enable(page)
  await button(page, '닫기').click()
  await go(page, '운동')
  await page.clock.install()
  await button(page, '완료 기록').click()
  await openBackup(page)
  await expect(page.locator('#auto-summary')).toContainText('백업 대기 중')
  const saves = page.saves
  const config = () => page.evaluate(() => JSON.parse(localStorage.getItem('workout-auto-backup')))
  await findWithKey(page, otherKey)
  await page.locator('#restore-versions button').first().click()
  await expect(status(page)).toContainText('자동 백업이 꺼져요')
  await button(page, '취소').click()
  assert.equal((await config()).key, key)
  assert.equal((await config()).pending, true)

  await findWithKey(page, otherKey)
  await page.locator('#restore-versions button').first().click()
  await button(page, '교체하기').click()
  await expect(toast(page)).toContainText('자동 백업을 껐어요')
  await expect(page.locator('#auto-summary')).toHaveText('꺼짐')
  assert.equal(await config(), null)
  await button(page, '닫기').click()
  await go(page, '운동')
  await expect(page.locator('#training-list h2')).toHaveText(['복원할 루틴'])
  await page.clock.fastForward(61000)
  await button(page, '완료 기록').click()
  await expect(page.locator('#week-count')).toHaveText('1일 · 1회 완료')
  await openBackup(page)
  await findWithKey(page, key)
  await expect(page.locator('#restore-versions button')).toHaveText([/루틴 1개·기록 0개/])
  assert.equal(page.saves, saves)
})

test('restoring the same normalized key keeps automatic backup enabled', async () => {
  const page = await openPhone()
  await createCheckRoutine(page, '걷기')
  const key = await enable(page)
  await findWithKey(page, key.toLowerCase().replaceAll('-', ' '))
  await page.locator('#restore-versions button').first().click()
  await expect(status(page)).toBeEmpty()
  await button(page, '교체하기').click()
  await expect(toast(page)).toHaveText('루틴 1개·기록 0개를 가져왔어요.')
  await expect(page.locator('#auto-summary')).toContainText('켜짐 · 마지막')
  await button(page, '설정').click()
  await expect(page.locator('#auto-key')).toHaveText(key)
})

test('server restore still works when the browser cannot remember the recovery key', async () => {
  const first = await openPhone()
  await createCheckRoutine(first, '복원할 루틴')
  await button(first, '완료 기록').click()
  await expect(first.locator('#week-count')).toHaveText('1일 · 1회 완료')
  const key = await enable(first)

  const second = await openPhone(() => {
    const set = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key === 'workout-auto-backup') throw new DOMException('Storage is full', 'QuotaExceededError')
      return set.call(this, key, value)
    }
  })
  await openBackup(second)
  await findWithKey(second, key)
  await second.locator('#restore-versions button').first().click()
  await button(second, '교체하기').click()
  await expect(status(second)).toContainText('루틴 1개·기록 1개를 가져왔어요.')
  await expect(status(second)).toContainText('설정 저장소를 쓸 수 없어')
  await expect(second.locator('#auto-summary')).toHaveText('꺼짐')
  await button(second, '닫기').click()
  await second.reload()
  await expect(second.locator('#record-list li')).toContainText('복원할 루틴')
})

test('mistyped and unknown keys never reveal or change data', async () => {
  const owner = await openPhone()
  await createCheckRoutine(owner, '주인 루틴')
  const key = await enable(owner)
  const other = await openPhone()
  await createCheckRoutine(other, '내 루틴')
  await openBackup(other)
  const changed = key.replace(/.$/, (last) => (last === '7' ? '8' : '7'))
  for (const wrong of [changed, key.slice(0, -1), `${key}A`, 'UUUU-UUUU', key.replace(/^./, '!')]) {
    await findWithKey(other, wrong)
    await expect(status(other)).toContainText('복구 키가 올바르지 않아요')
    await other.locator('#restore-view [data-backup-back]').click()
  }
  await button(other, '켜기').click()
  const unknown = await other.locator('#auto-key').textContent()
  await other.locator('#auto-view [data-backup-back]').click()
  await findWithKey(other, unknown)
  await expect(status(other)).toHaveText('이 복구 키로 찾은 백업이 없어요.')
  await expect(other.locator('#restore-versions button')).toHaveCount(0)
  await other.keyboard.press('Escape')
  await go(other, '운동')
  await expect(other.locator('#training-list h2')).toHaveText(['내 루틴'])
})

test('the app keeps working and retries when the server is unavailable', async () => {
  const page = await openPhone()
  await createCheckRoutine(page, '계단 오르기')
  await openBackup(page)
  await button(page, '켜기').click()
  await page.getByLabel('복구 키를 보관했어요').check()
  await page.route('**/api/vault/*', (route) => route.abort())
  await page.locator('#enable-auto').click()
  await expect(status(page)).toContainText('서버에 연결하지 못했어요')
  assert.equal(await page.evaluate(() => localStorage.getItem('workout-auto-backup')), null)
  await page.unroute('**/api/vault/*')
  await page.route('**/api/vault/*', (route) => route.fulfill({ contentType: 'text/html', body: '<h1>waking up</h1>' }))
  await page.locator('#enable-auto').click()
  await expect(status(page)).toContainText('서버에 연결하지 못했어요')
  assert.equal(await page.evaluate(() => localStorage.getItem('workout-auto-backup')), null)
  await page.unroute('**/api/vault/*')
  await page.locator('#enable-auto').click()
  await expect(toast(page)).toContainText('자동 백업을 켰어요')
  await button(page, '닫기').click()

  ageBackups(61000)
  await page.route('**/api/vault/*', (route) => route.abort())
  await go(page, '운동')
  await button(page, '완료 기록').click()
  await expect(page.locator('#week-count')).toHaveText('1일 · 1회 완료')
  await openBackup(page)
  await expect(page.locator('#auto-summary')).toContainText('최근 백업을 올리지 못했어요')
  await page.unroute('**/api/vault/*')
  await button(page, '닫기').click()
  const before = page.saves
  await page.reload()
  await expect.poll(() => page.saves).toBe(before + 1)
  await expect(page.locator('#auto-summary')).toContainText('켜짐 · 마지막')
})

test('changes are uploaded once a day and after each workout', async () => {
  const page = await openPhone()
  await createCheckRoutine(page, '걷기')
  await enable(page)
  await button(page, '닫기').click()
  assert.equal(page.saves, 1)
  await createCheckRoutine(page, '달리기')
  await page.reload()
  await page.waitForTimeout(400)
  assert.equal(page.saves, 1)
  ageBackups(DAY)
  await page.clock.setFixedTime(Date.now() + DAY)
  await page.reload()
  await expect.poll(() => page.saves).toBe(2)
  await page.clock.setFixedTime(Date.now() + 2 * DAY)
  await page.reload()
  await page.waitForTimeout(400)
  assert.equal(page.saves, 2)
  ageBackups(61000)
  await button(page, '완료 기록').first().click()
  await expect.poll(() => page.saves).toBe(3)
  await expect
    .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('workout-auto-backup')).pending))
    .toBe(undefined)
  await button(page, '완료 기록').last().click()
  await expect
    .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('workout-auto-backup')).pending))
    .toBe(true)
  ageBackups(61000)
  await page.reload()
  await expect
    .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('workout-auto-backup')).pending))
    .toBe(undefined)
  assert.equal(page.saves, 5)
})

test('deleting all local data uploads an empty latest backup', async () => {
  const page = await openPhone()
  await createCheckRoutine(page, '걷기')
  const key = await enable(page)
  await button(page, '닫기').click()
  await go(page, '루틴')
  await page.locator('#routine-list').getByRole('button', { name: '삭제' }).click()
  await page.locator('#delete-routine-dialog button[value="delete"]').click()
  await expect(page.locator('#routine-list article')).toHaveCount(0)

  ageBackups(DAY)
  await page.clock.setFixedTime(Date.now() + DAY)
  await page.reload()
  await expect.poll(() => page.saves).toBe(2)
  await openBackup(page)
  await findWithKey(page, key)
  await expect(page.locator('#restore-versions button')).toHaveText([/루틴 0개·기록 0개/, /루틴 1개·기록 0개/])
})

test('a rate-limited backup retries without reopening the app', async () => {
  const page = await openPhone()
  await createCheckRoutine(page, '걷기')
  const key = await enable(page)
  await button(page, '닫기').click()
  await go(page, '운동')
  await page.clock.install()
  await button(page, '완료 기록').click()
  const pending = () => page.evaluate(() => JSON.parse(localStorage.getItem('workout-auto-backup')).pending)
  await expect.poll(pending).toBe(true)
  await expect(page.locator('#auto-summary')).toContainText('백업 대기 중 · 마지막')
  await button(page, '완료 기록').click()
  await expect(page.locator('#week-count')).toHaveText('1일 · 2회 완료')
  assert.equal(page.saves, 2)

  ageBackups(61000)
  await page.clock.fastForward(61000)
  await expect.poll(pending).toBe(undefined)
  await expect(page.locator('#auto-summary')).toContainText('켜짐 · 마지막')
  assert.equal(page.saves, 3)
  await openBackup(page)
  await findWithKey(page, key)
  await expect(page.locator('#restore-versions button').first()).toHaveText(/루틴 1개·기록 2개/)
})

test('a pending backup does not block offline records and retries on reconnect', async () => {
  const page = await openPhone()
  await createCheckRoutine(page, '걷기')
  const key = await enable(page)
  await button(page, '닫기').click()
  await go(page, '운동')
  await page.clock.install()
  await button(page, '완료 기록').click()
  const config = () => page.evaluate(() => JSON.parse(localStorage.getItem('workout-auto-backup')))
  await expect.poll(async () => (await config()).pending).toBe(true)

  await page.context().setOffline(true)
  await button(page, '완료 기록').click()
  await expect(page.locator('#week-count')).toHaveText('1일 · 2회 완료')
  await page.clock.fastForward(61000)
  await expect.poll(async () => (await config()).failed).toBe(true)

  ageBackups(61000)
  await page.context().setOffline(false)
  await expect.poll(async () => (await config()).pending).toBe(undefined)
  await openBackup(page)
  await findWithKey(page, key)
  await expect(page.locator('#restore-versions button').first()).toHaveText(/루틴 1개·기록 2개/)
})

test('finishing a guided routine uploads its record', async () => {
  const page = await openPhone()
  await createCheckRoutine(page, '걷기')
  await go(page, '루틴')
  await button(page, '새 루틴 만들기').click()
  await page.getByLabel('루틴 이름').fill('짧은 루틴')
  await page.locator('select[name="exercise"]').selectOption('squat')
  await page.getByLabel('세트', { exact: true }).fill('1')
  await button(page, '루틴 등록').click()
  const key = await enable(page)
  await button(page, '닫기').click()
  ageBackups(61000)
  await go(page, '운동')
  const now = Date.now()
  await page.clock.install({ time: now })
  await page.clock.pauseAt(now + 60000)
  await button(page, '루틴 시작').click()
  await page.clock.runFor(70000)
  await expect(page.locator('#session')).toHaveAttribute('data-phase', 'complete')
  await expect(page.locator('#session-elapsed')).toHaveText('실제 소요 시간 1분 10초')
  await expect.poll(() => page.saves).toBe(2)

  const other = await openPhone()
  await openBackup(other)
  await findWithKey(other, key)
  const latest = other.locator('#restore-versions button').first()
  await expect(latest).toHaveText(/루틴 2개·기록 1개/)
  await latest.click()
  await button(other, '교체하기').click()
  await button(other, '닫기').click()
  await expect(other.locator('#record-list li')).toContainText('실제 소요 시간 1분 10초')
})

test('turning off can keep or delete the server backups', async () => {
  const before = (await readRows()).length
  const page = await openPhone()
  await createCheckRoutine(page, '걷기')
  const key = await enable(page)
  await button(page, '설정').click()
  await expect(page.locator('#auto-key')).toHaveText(key)
  await checkFit(page, '설정')
  await button(page, '지금 백업').click()
  await expect(status(page)).toHaveText('방금 백업했어요. 1분 뒤에 다시 해 주세요.')
  await button(page, '끄기').click()
  await checkFit(page, '끄기')
  await button(page, '끄고 서버 백업은 남기기').click()
  await expect(page.locator('#auto-summary')).toHaveText('꺼짐')
  assert.equal((await readRows()).length, before + 1)
  await findWithKey(page, key)
  await page.locator('#restore-versions button').click()
  await button(page, '교체하기').click()
  await expect(toast(page)).toContainText('자동 백업을 이어서 켰어요')
  await button(page, '설정').click()
  await button(page, '끄기').click()
  await page.route('**/api/vault/*', (route) => route.abort())
  await button(page, '끄고 서버 백업도 지우기').click()
  await expect(status(page)).toContainText('서버에 연결하지 못했어요')
  await expect(page.locator('#auto-off-view')).toBeVisible()
  assert.notEqual(await page.evaluate(() => localStorage.getItem('workout-auto-backup')), null)
  await page.unroute('**/api/vault/*')
  await button(page, '끄고 서버 백업도 지우기').click()
  await expect(toast(page)).toContainText('모두 지웠어요')
  assert.equal((await readRows()).length, before)
  assert.equal(await page.evaluate(() => localStorage.getItem('workout-auto-backup')), null)
})
