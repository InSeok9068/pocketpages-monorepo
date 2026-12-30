import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { after, before, test } from 'node:test'
import { load } from 'cheerio'
import { createBrowser, htmxError, startDeario } from './deario-service.mjs'

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
)
const versionOf = (content) => createHash('sha256').update(content).digest('hex')
let service
let owner
let stranger

before(async () => {
  service = await startDeario({ port: 18117 })
  owner = await service.signUp('owner@example.com')
  stranger = await service.signUp('stranger@example.com')
})

after(() => service?.stop())

const flash = (response) => new URL(response.headers.get('location'), service.baseUrl).searchParams.get('__flash')
const save = (user, date, content, previous = '') =>
  user.post('/api/diary/save', { date, content, version: versionOf(previous) })

function imageForm(date, bytes = png, type = 'image/png', field = 'file') {
  const form = new FormData()
  form.append('date', date)
  form.append(field, new Blob([bytes], { type }), 'photo.png')
  return form
}

async function readDay(user, date) {
  const response = await user.get(`/?date=${date}`)
  assert.equal(response.status, 200)
  return load(await response.text())
}

test('로그인하지 않으면 화면과 데이터에 접근할 수 없다', async () => {
  const guest = createBrowser(service.baseUrl)
  for (const path of ['/', '/settings', '/statistic', '/app-lock']) {
    const response = await guest.get(path)
    assert.equal(response.status, 303, path)
    assert.equal(response.headers.get('location'), '/sign-in', path)
  }
  assert.equal((await guest.get('/api/diary/month?month=202601')).status, 401)
  assert.equal((await save(guest, '20260101', '몰래')).status, 401)
  assert.equal((await guest.htmx('/xapi/diary/list')).headers.get('hx-redirect'), '/sign-in')
  assert.equal((await guest.get('/sign-in')).status, 200)

  assert.equal((await guest.get('/OneSignalSDKWorker.js')).status, 200)
})

test('관리자가 승인하기 전에는 안내만 보고, 스스로 승인할 수 없다', async () => {
  const user = await service.signUp('pending@example.com', { approved: false })
  const html = await (await user.get('/')).text()
  assert.match(html, /승인을 기다리고 있습니다/)
  assert.match(html, /로그아웃/)
  assert.doesNotMatch(html, /diary-main|search-dialog|app-lock/)

  for (const path of ['/settings', '/statistic', '/app-lock']) {
    assert.equal((await user.get(path)).headers.get('location'), '/', path)
  }
  assert.equal((await user.htmx('/xapi/diary/list')).headers.get('hx-redirect'), '/')
  assert.equal((await save(user, '20260101', '몰래')).status, 403)
  assert.equal((await user.post('/api/diary/transcribe', { mimeType: 'audio/webm', data: 'AAAA' })).status, 403)
  assert.equal(
    (await user.post('/xapi/diary/ai-generate', { type: '4', content: '몰래' })).headers.get('location'),
    '/'
  )

  const record = `collections/users/records`
  const send = (method, path, body) =>
    fetch(`${service.baseUrl}/api/${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'authorization': user.token },
      body: JSON.stringify(body),
    })
  assert.equal((await send('PATCH', `${record}/${user.id}`, { name: '이름' })).status, 200)
  assert.equal((await send('PATCH', `${record}/${user.id}`, { deario_enabled: true })).status, 404)
  const account = {
    email: 'self@example.com',
    password: 'deario-test-password',
    passwordConfirm: 'deario-test-password',
  }
  assert.equal((await send('POST', record, { ...account, deario_enabled: true })).status, 400)
  assert.equal((await service.admin('GET', `${record}/${user.id}`)).deario_enabled, false)

  await service.admin('PATCH', `${record}/${user.id}`, { deario_enabled: true })
  assert.equal((await user.get('/settings')).status, 200)
})

test('로그인, 로그인 실패, 로그아웃이 동작한다', async () => {
  const user = createBrowser(service.baseUrl)
  const failed = await user.post('/xapi/auth/sign-in', { email: 'owner@example.com', password: 'wrong-password' })
  assert.equal(flash(failed), '이메일 또는 비밀번호가 올바르지 않습니다.')
  assert.equal(flash(await user.post('/xapi/auth/sign-in', { email: '', password: 'x' })), '이메일이 필요합니다.')
  assert.equal(user.cookies.has('pb_auth'), false)
  await user.post('/xapi/auth/sign-in', { email: 'owner@example.com', password: 'deario-test-password' })
  assert.equal((await user.get('/')).status, 200)
  await user.post('/xapi/auth/sign-out', {})
  assert.equal((await user.get('/')).status, 303)
})

test('가입하지 못한 이유를 한국어로 알려 준다', async () => {
  const guest = createBrowser(service.baseUrl)
  const password = 'deario-test-password'
  for (const [fields, message] of [
    [{ email: 'owner@example.com' }, '이미 가입한 이메일입니다.'],
    [{ email: 'wrong' }, '이메일 형식이 올바르지 않습니다.'],
    [{ password: 'short', passwordConfirm: 'short' }, '비밀번호는 8자 이상이어야 합니다.'],
    [{ password: 'a'.repeat(72), passwordConfirm: 'a'.repeat(72) }, '비밀번호는 71자 이하여야 합니다.'],
    [{ passwordConfirm: 'different-password' }, '비밀번호 확인이 일치하지 않습니다.'],
  ]) {
    const response = await guest.post('/xapi/auth/sign-up', {
      email: 'new@example.com',
      password,
      passwordConfirm: password,
      ...fields,
    })
    assert.equal(flash(response), message)
  }
  assert.equal(guest.cookies.has('pb_auth'), false)
})

test('외부 UI 초기화 없이 하루 일기와 메뉴가 표시된다', async () => {
  const $ = await readDay(owner, '20260105')
  assert.equal($('header .wordmark').text().trim(), 'Deario')
  assert.equal($('script[src*="flatpickr"], link[href*="flatpickr"], script[src*="marked-"]').length, 0)
  for (const name of ['deario', 'editor', 'calendar', 'voice', 'image-upload']) {
    assert.equal($(`script[defer][src^="/assets/js/${name}."]`).length, 1, name)
  }
  assert.equal($('link[href*="beercss"],script[src*="app-appearance"],script[src*="beercss"]').length, 0)
  assert.equal($('link[href^="/assets/css/day."][href$=".css"]').length, 1)
  assert.equal($('#diary-main').attr('data-deario-date'), '20260105')
  assert.equal($('[data-deario-date-chip] span').text().trim(), '1월 5일')
  assert.equal($('#prev-day').attr('href'), '/?date=20260104')
  assert.equal($('#next-day').attr('href'), '/?date=20260106')
  assert.equal($('nav.bottom a').length, 4)
  assert.equal($('#diary-mood button').length, 5)
  assert.match((await owner.get('/')).headers.get('cache-control'), /no-store/)
})

test('본문은 특수 문자와 첫 줄바꿈까지 그대로 저장된다', async () => {
  const content = '\n첫 줄은 비움 </textarea><script>alert(1)</script> & "따옴표"\n끝 😀'
  const response = await save(owner, '20260110', content.replace(/\n/g, '\r\n'))
  assert.deepEqual(await response.json(), { ok: true, version: versionOf(content) })
  const $ = await readDay(owner, '20260110')
  assert.equal($('textarea[name=content]').text(), content)
  assert.equal($('input[name=version]').val(), versionOf(content))

  for (const literal of ['true', '0012', '1234', '[1]', '{"a":1}', 'null']) {
    await save(owner, '20260111', literal, '')
    assert.equal((await readDay(owner, '20260111'))('input[name=version]').val(), versionOf(literal), literal)
    await save(owner, '20260111', '', literal)
  }
})

test('다른 화면에서 바꾼 일기는 덮어쓰지 않는다', async () => {
  await save(owner, '20260112', '처음')
  const conflict = await save(owner, '20260112', '늦은 저장')
  assert.equal(conflict.status, 409)
  assert.match((await conflict.json()).message, /다른 화면에서/)
  assert.equal((await save(owner, '20260112', '처음')).status, 200, '응답이 유실된 저장은 재시도할 수 있다')
  const results = await Promise.all(
    Array.from({ length: 8 }, (_, index) => save(owner, '20260112', `동시 ${index}`, '처음'))
  )
  assert.deepEqual(results.map((response) => response.status).sort(), [200, ...Array(7).fill(409)])
})

test('기분을 저장하고, 모두 비우면 일기가 지워진다', async () => {
  const mood = (value) => owner.post('/api/diary/mood', { date: '20260201', mood: value })
  const days = async () => (await (await owner.get('/api/diary/month?month=202602')).json()).dates
  assert.equal((await mood('3')).status, 200)
  assert.equal((await readDay(owner, '20260201'))('input[name=mood]').val(), '3')
  assert.equal((await mood('6')).status, 400)
  await save(owner, '20260201', '내용')
  await mood('0')
  assert.deepEqual(await days(), ['20260201'])
  await save(owner, '20260201', '  \n ', '내용')
  assert.deepEqual(await days(), [])
})

test('잘못된 날짜와 버전을 거절한다', async () => {
  assert.equal((await save(owner, '20260230', '없는 날')).status, 400)
  assert.equal((await owner.post('/api/diary/save', { date: '20260101', content: 'x', version: '' })).status, 400)
  assert.equal((await owner.get('/api/diary/month?month=202613')).status, 400)
  assert.ok(htmxError(await owner.htmx('/xapi/diary/day?date=2026')))
  assert.equal((await save(owner, '20260101', '가'.repeat(100001))).status, 413)
  assert.equal((await save(owner, '20260101', '가'.repeat(100000))).status, 200)
})

test('날짜 조각은 주소를 함께 바꾸고 레이아웃을 포함하지 않는다', async () => {
  const response = await owner.htmx('/xapi/diary/day?date=20260301')
  const html = await response.text()
  assert.equal(response.headers.get('hx-push-url'), '/?date=20260301')
  assert.match(html.trim(), /^<main\s+id="diary-main"/)
  assert.doesNotMatch(html, /<html/)
})

test('목록은 7개씩, 검색은 앞뒤 글자와 함께 보여 준다', async () => {
  const user = await service.signUp('list@example.com')
  assert.match(await (await user.htmx('/xapi/diary/list')).text(), /작성한 일기가 없습니다/)
  for (let day = 1; day <= 9; day += 1) await save(user, `2026040${day}`, `오늘은 ${day}번째 Happy 산책을 다녀왔다`)
  const first = load(await (await user.htmx('/xapi/diary/list')).text())
  assert.equal(first('a').length, 7)
  assert.equal(first('a').first().text().trim(), '2026년 04월 09일 목요일')
  const second = load(await (await user.htmx(first('button').attr('hx-get'))).text())
  assert.equal(second('a').length, 2)
  assert.equal(second('button').length, 0)

  const found = load(await (await user.htmx('/xapi/diary/search?q=happy')).text())
  assert.equal(found('li').length, 9)
  assert.equal(found('span.primary').first().text(), 'Happy')
  assert.equal(found('li').first().find('a > span').eq(1).text(), '...번째 Happy 산책을...')
  for (const query of ['%25', '_']) {
    assert.match(await (await user.htmx(`/xapi/diary/search?q=${query}`)).text(), /검색 결과가 없습니다/)
  }
  assert.doesNotMatch(await (await owner.htmx('/xapi/diary/search?q=happy')).text(), /<li>/)

  const literals = ['0012', '1.50', '1e3', 'true', 'null', '[1]', '007']
  await save(user, '20260420', literals.join(' '))
  for (const query of literals) {
    const $ = load(await (await user.htmx(`/xapi/diary/search?q=${encodeURIComponent(query)}`)).text())
    assert.equal($('span.primary').first().text(), query, query)
  }
})

test('랜덤은 설정한 기간 안에서만 고른다', async () => {
  const user = await service.signUp('random@example.com')
  assert.match(htmxError(await user.htmx('/xapi/diary/random')), /작성한 일기가 없습니다/)
  await save(user, '20000101', '아주 오래된 일기')
  assert.ok(htmxError(await user.htmx('/xapi/diary/random')))
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date()).replaceAll('-', '')
  await save(user, today, '오늘')
  await user.post('/xapi/settings/save', { push_time: '', random_range: '0' })
  assert.equal((await user.htmx('/xapi/diary/random')).headers.get('hx-push-url'), `/?date=${today}`)
  assert.equal((await user.get('/xapi/diary/random')).headers.get('location'), `/?date=${today}`)
})

test('이미지는 본인만 보고, 3장과 형식 제한을 지킨다', async () => {
  const date = '20260501'
  assert.match(htmxError(await owner.postForm('/xapi/diary/image-upload', imageForm(date))), /먼저 기록/)
  await save(owner, date, '사진')
  for (const bad of [
    imageForm(date, Buffer.from('<svg/>'), 'image/png'),
    imageForm(date, Buffer.alloc(5242881, png)),
  ]) {
    assert.match(htmxError(await owner.postForm('/xapi/diary/image-upload', bad)), /5MB 이하/)
  }
  let $
  for (let count = 1; count <= 3; count += 1) {
    $ = load(await (await owner.postForm('/xapi/diary/image-upload', imageForm(date))).text())
    assert.equal($('img').length, count)
  }
  assert.match(htmxError(await owner.postForm('/xapi/diary/image-upload', imageForm(date))), /최대 3장/)
  assert.ok((await readDay(owner, date))('#diary-image-action').hasClass('diary-data-dot'))

  const src = $('a').first().attr('href')
  assert.equal($('img').first().attr('src'), `${src}&thumb=1`)
  const file = await owner.get(src)
  assert.equal(file.status, 200)
  assert.equal(file.headers.get('content-type'), 'image/png')
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), png)
  assert.equal((await stranger.get(src)).status, 404)
  assert.equal((await createBrowser(service.baseUrl).get(src)).headers.get('location'), '/sign-in')
  assert.equal((await owner.get(`/xapi/diary/file?date=${date}&name=../../data.db`)).status, 404)

  const { items } = await service.admin('GET', `collections/diaries/records?filter=(entry_date='${date}')`)
  const direct = await fetch(`${service.baseUrl}/api/files/diaries/${items[0].id}/${items[0].images[0]}`)
  assert.equal(direct.status, 404, 'PocketBase 파일 주소로도 볼 수 없어야 한다')

  const values = JSON.parse($('button').first().attr('hx-vals'))
  const removed = await owner.post('/xapi/diary/image-delete', values)
  assert.equal(load(await removed.text())('img').length, 2)
  assert.match(htmxError(await owner.post('/xapi/diary/image-delete', values)), /변경되었습니다/)
})

test('미리보기는 작게 만들고, 바뀌지 않은 이미지는 다시 보내지 않는다', async () => {
  const date = '20260502'
  await save(owner, date, '사진')
  const upload = async (bytes, type) => {
    const html = await (await owner.postForm('/xapi/diary/image-upload', imageForm(date, bytes, type))).text()
    return load(html)
  }
  let $ = await upload(png)
  const original = $('a').attr('href')
  const thumb = await owner.get($('img').attr('src'))
  assert.equal(Buffer.from(await thumb.arrayBuffer()).readUInt32BE(16), 384)

  for (const path of [original, `${original}&thumb=1`]) {
    const response = await owner.get(path)
    assert.equal(response.headers.get('cache-control'), 'private, no-cache')
    const again = { 'if-modified-since': response.headers.get('last-modified') }
    assert.equal((await owner.get(path, again)).status, 304)
    assert.equal((await stranger.get(path, again)).status, 404)
  }

  const stored = () => readdirSync(service.storageDir, { recursive: true }).filter((file) => file.includes(name))
  const name = new URL(original, service.baseUrl).searchParams.get('name')
  assert.ok(stored().some((file) => file.includes('384x384')))
  await owner.post('/xapi/diary/image-delete', { date, name })
  assert.deepEqual(stored(), [])

  const avif = Buffer.concat([Buffer.from([0, 0, 0, 28]), Buffer.from('ftypavif'), Buffer.alloc(16)])
  $ = await upload(avif, 'image/avif')
  assert.deepEqual(Buffer.from(await (await owner.get($('img').attr('src'))).arrayBuffer()), avif)
})

test('일기요정 결과는 글과 그림 중 하나만 남는다', async () => {
  const date = '20260601'
  const saveText = () => owner.post('/api/diary/ai-save', { date, 'ai-feedback': '**잘했어요** <b>x</b>' })
  assert.equal((await saveText()).status, 404)
  await save(owner, date, '내용')
  assert.equal((await owner.post('/api/diary/ai-save', { date })).status, 400)
  assert.equal((await saveText()).status, 200)
  const feedback = () => owner.htmx(`/xapi/diary/ai-feedback?date=${date}`)
  let $ = load(await (await feedback()).text())
  assert.equal($('#ai-feedback-markdown').text(), '**잘했어요** <b>x</b>')

  assert.equal((await owner.postForm('/api/diary/ai-save', imageForm(date, png, 'image/png', 'ai-image'))).status, 200)
  $ = load(await (await feedback()).text())
  assert.equal($('#ai-feedback-markdown').length, 0)
  assert.equal((await owner.get($('img').attr('src'))).status, 200)

  await owner.post('/api/diary/ai-delete', { date })
  assert.match(htmxError(await feedback()), /저장된 일기요정이 없습니다/)
  assert.equal((await readDay(owner, date))('#ai-feedback-delete-action').attr('hidden'), 'hidden')
})

test('AI 키가 없거나 입력이 잘못되면 안내만 보낸다', async () => {
  const generate = (type, content) => owner.post('/xapi/diary/ai-generate', { type, content })
  assert.match(htmxError(await generate('1', ' ')), /내용을 입력/)
  assert.match(htmxError(await generate('9', '내용')), /올바르지 않습니다/)
  assert.match(htmxError(await generate('1', '내용')), /생성하지 못했습니다/)
  const voice = (mimeType, data) => owner.post('/api/diary/transcribe', { mimeType, data })
  assert.equal((await voice('text/plain', 'AAAA')).status, 415)
  assert.equal((await voice('audio/webm', '!!')).status, 400)
  assert.equal((await voice('audio/webm', 'AAAA')).status, 502)
})

test('다른 사용자의 일기와 PocketBase 기본 API로는 읽을 수 없다', async () => {
  await save(owner, '20260701', '비밀 이야기')
  assert.equal((await readDay(stranger, '20260701'))('textarea').first().text().trim(), '')
  await save(stranger, '20260701', '내 이야기')
  assert.match((await readDay(owner, '20260701'))('textarea').first().text(), /비밀 이야기/)
  const { token } = JSON.parse(decodeURIComponent(owner.cookies.get('pb_auth')))
  for (const name of ['diaries', 'user_settings']) {
    const response = await fetch(`${service.baseUrl}/api/collections/${name}/records`, {
      headers: { authorization: token },
    })
    assert.equal(response.status, 403, name)
  }
})

test('통계는 월별 작성 수와 기분을 오름차순으로 준다', async () => {
  const user = await service.signUp('stats@example.com')
  for (const [date, mood] of [
    ['20250101', '1'],
    ['20250601', '1'],
    ['20250602', '5'],
    ['20250701', '0'],
  ]) {
    await save(user, date, '기록')
    await user.post('/api/diary/mood', { date, mood })
  }
  const $ = load(await (await user.get('/statistic')).text())
  const data = $('[data-statistics]').data('statistics')
  assert.deepEqual(data.months, ['202501', '202506', '202507'])
  assert.deepEqual(data.diaryCount, [1, 2, 1])
  assert.deepEqual(data.mood1, [1, 1, 0])
  assert.deepEqual(data.mood5, [0, 1, 0])
  const rows = $('.mood-map tbody tr')
  assert.equal(rows.length, 5)
  assert.equal(rows.first().find('th').attr('aria-label'), '매우 좋음')
  assert.equal(rows.first().find('td').text(), '11·')
  assert.equal(rows.last().find('td').text(), '·1·')
  assert.equal($('.mood-map thead th').last().attr('aria-label'), '2025년 7월')
  const headers = $('.paper-table thead th').slice(2)
  assert.equal(headers.length, 5)
  headers.each((index, header) => {
    const mood = rows.eq(index).find('th')
    assert.equal($(header).attr('aria-label'), mood.attr('aria-label'))
    assert.equal($(header).find('use').attr('href'), mood.find('use').attr('href'))
  })
})
