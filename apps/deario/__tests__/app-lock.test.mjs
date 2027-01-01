import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { load } from 'cheerio'
import { createBrowser, startDeario } from './deario-service.mjs'

let service

before(async () => {
  service = await startDeario({ port: 18118 })
})

after(() => service?.stop())

const flash = (response) => new URL(response.headers.get('location'), service.baseUrl).searchParams.get('__flash')
const setPin = (user, pin, current_pin = '') => user.post('/xapi/app-lock/pin', { pin, pin_confirm: pin, current_pin })
const unlock = (user, pin) => user.post('/xapi/app-lock/unlock', { pin })

test('PWA 시작 주소는 PIN이 없으면 일기로, 해제 쿠키가 남아도 PIN이 있으면 잠금 화면으로 간다', async () => {
  const user = await service.signUp('launch@example.com')
  const $ = load(await (await user.get('/')).text())
  const manifest = await (await user.get($('link[rel=manifest]').attr('href'))).json()
  assert.equal((await user.get(manifest.start_url)).headers.get('location'), '/')
  await setPin(user, '0012')
  const home = load(await (await user.get('/')).text())
  assert.equal(home('script[data-unlocked]').attr('data-unlocked'), '1')
  const launch = load(await (await user.get(manifest.start_url)).text())
  assert.equal(launch('#app-lock-form').length, 1)
  assert.equal(launch('#diary-main').length, 0)
  assert.equal((await user.get('/api/diary/month?month=202601')).status, 423)
  await unlock(user, '0012')
  assert.equal((await user.get('/')).status, 200)
})

test('PIN을 켜면 잠근 뒤 모든 일기 주소를 막고, 맞는 PIN으로만 푼다', async () => {
  const user = await service.signUp('lock@example.com')
  assert.deepEqual(await (await user.post('/api/app-lock/lock', {})).json(), { ok: true, locked: false })
  assert.match(flash(await setPin(user, '12')), /4자리 이상/)
  assert.match(flash(await setPin(user, '0012')), /저장했습니다/)
  assert.equal((await user.get('/')).status, 200, 'PIN을 정한 브라우저는 바로 잠기지 않는다')

  assert.equal((await (await user.post('/api/app-lock/lock', {})).json()).locked, true)
  for (const path of ['/', '/settings', '/statistic', '/xapi/diary/file?date=20260101&name=a.png']) {
    assert.equal((await user.get(path)).headers.get('location'), '/app-lock', path)
  }
  assert.equal((await user.get('/api/diary/month?month=202601')).status, 423)
  assert.equal((await user.htmx('/xapi/diary/list')).headers.get('hx-redirect'), '/app-lock')
  assert.equal(
    (await user.post('/xapi/app-lock/disable', { current_pin: '0012' })).headers.get('location'),
    '/app-lock'
  )
  const page = await user.get('/app-lock')
  assert.equal(page.status, 200)
  const $ = load(await page.text())
  assert.equal($('header, script[src], link[rel="stylesheet"], link[rel="preload"]').length, 0)
  assert.equal($('#app-lock-form input[name="pin"][type="hidden"]').length, 1)
  assert.equal($('#app-lock-form input:not([type="hidden"])').length, 0)
  assert.equal(
    $('.keypad button[value]')
      .map((_, button) => $(button).val())
      .get()
      .join(''),
    '1234567890'
  )
  assert.equal($('.keypad button[type="submit"][disabled]').length, 1)
  assert.equal($('form[action="/xapi/auth/sign-out"]').length, 1)

  assert.match(flash(await unlock(user, '9999')), /올바르지 않습니다/)
  assert.equal((await unlock(user, '0012')).headers.get('location'), '/')
  assert.equal((await user.get('/')).status, 200)
})

test('설정의 PIN 입력란은 숫자 키패드와 용도별 비밀번호 자동완성을 사용한다', async () => {
  const user = await service.signUp('pin-fields@example.com')
  await setPin(user, '0012')
  const $ = load(await (await user.get('/settings')).text())
  assert.equal($('script[src^="/assets/js/deario."][defer]').length, 1)

  for (const [id, name, form, autocomplete] of [
    ['pin-current', 'current_pin', 'app-lock-pin-form', 'current-password'],
    ['pin-new', 'pin', 'app-lock-pin-form', 'new-password'],
    ['pin-confirm', 'pin_confirm', 'app-lock-pin-form', 'new-password'],
    ['pin-disable', 'current_pin', 'app-lock-disable-form', 'current-password'],
  ]) {
    const input = $(`input#${id}`)
    assert.equal(input.attr('name'), name, id)
    assert.equal(input.attr('form'), form, id)
    assert.equal(input.attr('type'), 'password', id)
    assert.equal(input.attr('inputmode'), 'numeric', id)
    assert.equal(input.attr('autocomplete'), autocomplete, id)
    assert.equal(input.attr('pattern'), '[0-9]{4,20}', id)
    assert.equal(input.attr('minlength'), '4', id)
    assert.equal(input.attr('maxlength'), '20', id)
    assert.ok(input.is('[required]'), id)
  }
})

test('PIN을 바꾸면 다른 브라우저의 잠금 해제가 풀리고, 끄려면 현재 PIN이 필요하다', async () => {
  const first = await service.signUp('change@example.com')
  await setPin(first, '1234')
  const second = createBrowser(service.baseUrl)
  await second.post('/xapi/auth/sign-in', { email: 'change@example.com', password: 'deario-test-password' })
  assert.equal((await second.get('/')).headers.get('location'), '/app-lock', '새로 로그인하면 잠겨 있다')
  await unlock(second, '1234')
  assert.equal((await second.get('/')).status, 200)

  assert.match(flash(await setPin(first, '5678', '0000')), /올바르지 않습니다/)
  assert.match(flash(await setPin(first, '5678', '1234')), /저장했습니다/)
  assert.equal((await second.get('/')).headers.get('location'), '/app-lock')
  assert.match(flash(await first.post('/xapi/app-lock/disable', { current_pin: '1234' })), /올바르지 않습니다/)
  assert.match(flash(await first.post('/xapi/app-lock/disable', { current_pin: '5678' })), /껐습니다/)
  assert.equal((await second.get('/')).status, 200)
})

test('PIN을 다섯 번 틀리면 맞는 PIN도 잠시 막는다', async () => {
  const user = await service.signUp('lockout@example.com')
  await setPin(user, '1234')
  await user.post('/api/app-lock/lock', {})
  await Promise.all(Array.from({ length: 5 }, () => unlock(user, '0000')))
  assert.match(flash(await unlock(user, '1234')), /초 후 다시/)
  assert.equal((await user.get('/')).headers.get('location'), '/app-lock')
  assert.match((await user.post('/xapi/auth/sign-out', {})).headers.get('location'), /^\/sign-in/)
})

test('두 기기의 PIN 실패를 합산하고 5회마다 최대 15분까지 막으며 성공하면 초기화한다', async () => {
  const email = 'shared-lockout@example.com'
  const phone = await service.signUp(email)
  await setPin(phone, '1234')
  await phone.post('/api/app-lock/lock', {})
  const pc = createBrowser(service.baseUrl)
  await pc.post('/xapi/auth/sign-in', { email, password: 'deario-test-password' })
  const records = 'collections/user_settings/records'
  const filter = encodeURIComponent(`user_id = '${phone.id}'`)
  const { items } = await service.admin('GET', `${records}?filter=${filter}`)
  const path = `${records}/${items[0].id}`
  let failures = 0
  for (const [seconds, label] of [
    [30, '30초'],
    [60, '1분'],
    [300, '5분'],
    [900, '15분'],
    [900, '15분'],
  ]) {
    for (let i = 0; i < 4; i++) assert.match(flash(await unlock(phone, '0000')), /올바르지 않습니다/)
    const start = Date.now()
    assert.ok(flash(await unlock(pc, '0000')).includes(label + ' 후 다시'))
    assert.match(flash(await unlock(phone, '1234')), /후 다시/)
    failures += 5
    const settings = await service.admin('GET', path)
    assert.equal(settings.app_lock_failures, failures)
    const expiry = Date.parse(settings.app_lock_until) - seconds * 1000
    assert.ok(expiry >= start && expiry <= Date.now())
    await service.admin('PATCH', path, { app_lock_until: '' })
  }
  assert.equal((await unlock(phone, '1234')).headers.get('location'), '/')
  assert.equal((await service.admin('GET', path)).app_lock_failures, 0)
})

test('설정은 기본값을 보여 주고 잘못된 값을 거절한다', async () => {
  const user = await service.signUp('settings@example.com')
  const read = async () => load(await (await user.get('/settings')).text())
  assert.equal((await read())('[name=random_range]').val(), '365')
  const save = (fields) => user.post('/xapi/settings/save', fields)
  assert.match(flash(await save({ push_enabled: '1', push_time: '', random_range: '10' })), /시간을 선택/)
  assert.match(flash(await save({ push_time: '25:00', random_range: '10' })), /올바르지 않습니다/)
  assert.match(flash(await save({ push_time: '', random_range: '3651' })), /3650/)
  assert.match(flash(await save({ push_enabled: '1', push_time: '21:30', random_range: '0' })), /저장 되었습니다/)
  const $ = await read()
  assert.equal($('[name=random_range]').val(), '0')
  assert.equal($('[name=push_time]').val(), '21:30')
  assert.equal($('[name=push_enabled]').attr('checked'), 'checked')
})
