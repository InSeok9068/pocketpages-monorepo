import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { after, before, test } from 'node:test'

import { startFreshService } from './fresh-service.mjs'

const DAY = 86400000
let service

const createToken = () => randomBytes(32).toString('hex')
const toVault = (token) => createHash('sha256').update(token).digest('hex')

async function call(action, body, options = {}) {
  const response = await fetch(`${service.baseUrl}/api/vault/${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    ...options,
  })
  return { status: response.status, headers: response.headers, body: await response.json() }
}

function age(token, milliseconds) {
  const database = new DatabaseSync(service.databasePath, { timeout: 5000 })
  const shift = (value) => new Date(Date.parse(value) - milliseconds).toISOString().replace('T', ' ')
  for (const row of database.prepare('SELECT id, created, updated FROM backups WHERE vault = ?').all(toVault(token))) {
    database
      .prepare('UPDATE backups SET created = ?, updated = ? WHERE id = ?')
      .run(shift(row.created), shift(row.updated), row.id)
  }
  database.close()
}

before(async () => {
  service = await startFreshService({ port: 8096 })
})

after(async () => {
  if (service) await service.stop()
})

test('backups are stored by a hashed token and isolated between vaults', async () => {
  const first = createToken()
  const second = createToken()
  const saved = await call('save', { token: first, data: 'Zmlyc3Q=' })
  assert.equal(saved.status, 200)
  assert.ok(!Number.isNaN(Date.parse(saved.body.savedAt)))
  assert.equal(saved.headers.get('cache-control'), 'no-store')
  await call('save', { token: second, data: 'c2Vjb25k' })
  assert.deepEqual(
    (await call('load', { token: first })).body.backups.map(({ data }) => data),
    ['Zmlyc3Q=']
  )
  assert.deepEqual((await call('load', { token: createToken() })).body, { ok: true, backups: [] })
  const { items } = await service.admin('GET', 'collections/backups/records')
  assert.ok(items.some(({ vault }) => vault === toVault(first)))
  assert.ok(!JSON.stringify(items).includes(first))
  assert.ok(!service.output().includes(first))
  assert.equal((await call('load', { token: toVault(first) })).body.backups.length, 0)

  assert.equal((await call('delete', { token: first })).status, 200)
  assert.equal((await call('load', { token: first })).body.backups.length, 0)
  assert.equal((await call('load', { token: second })).body.backups.length, 1)
  assert.equal((await fetch(`${service.baseUrl}/api/collections/backups/records`)).status, 403)
})

test('invalid, oversized and frequent requests are rejected', async () => {
  const token = createToken()
  for (const action of ['save', 'load', 'delete']) {
    assert.equal((await call(action, { token: 'abc', data: 'eA==' })).status, 400)
    assert.equal((await call(action, undefined, { method: 'GET', body: undefined })).status, 405)
  }
  assert.equal((await call('save', { token, data: '' })).status, 400)
  assert.equal((await call('save', { token, data: '<script>' })).status, 400)
  assert.equal((await call('save', { token, data: 'A'.repeat(300001) })).status, 413)
  assert.equal((await call('save', { token, data: 'A'.repeat(2000000) })).status, 413)
  assert.equal((await call('save', { token, data: 'A'.repeat(300000) })).status, 200)
  assert.equal((await call('save', { token, data: 'eA==' })).status, 429)
  assert.equal((await call('load', { token })).body.backups[0].data.length, 300000)
})

test('one backup per day is kept for the five latest days', async () => {
  const token = createToken()
  for (let day = 1; day <= 7; day += 1) {
    assert.equal((await call('save', { token, data: `day${day}` })).status, 200)
    age(token, day === 7 ? 61000 : DAY)
  }
  const list = async () => (await call('load', { token })).body.backups.map(({ data }) => data)
  assert.deepEqual(await list(), ['day7', 'day6', 'day5', 'day4', 'day3'])
  assert.equal((await call('save', { token, data: 'again' })).status, 200)
  const backups = await list()
  assert.equal(backups.length, 5)
  assert.equal(backups[0], 'again')
})

test('only a limited number of new vaults can be created per day', async () => {
  const existing = createToken()
  assert.equal((await call('save', { token: existing, data: 'eA==' })).status, 200)
  age(existing, 61000)
  const statuses = []
  for (let index = 0; index < 25; index += 1) {
    statuses.push((await call('save', { token: createToken(), data: 'eA==' })).status)
  }
  assert.ok(statuses.includes(503))
  assert.equal(statuses.at(-1), 503)
  assert.equal((await call('save', { token: existing, data: 'eQ==' })).status, 200)
})

test('no new vaults are created once the total limit is reached', async () => {
  const database = new DatabaseSync(service.databasePath, { timeout: 5000 })
  const twoDaysAgo = new Date(Date.now() - 2 * DAY).toISOString().replace('T', ' ')
  database.prepare('UPDATE backups SET created = ?, updated = ?').run(twoDaysAgo, twoDaysAgo)
  const { total } = database.prepare('SELECT COUNT(DISTINCT vault) AS total FROM backups').get()
  const filler = []
  const insert = database.prepare('INSERT INTO backups (id, vault, data, created, updated) VALUES (?, ?, ?, ?, ?)')
  for (let index = total; index < 200; index += 1) {
    const id = randomBytes(8).toString('hex').slice(0, 15)
    filler.push(id)
    insert.run(id, toVault(createToken()), 'eA==', twoDaysAgo, twoDaysAgo)
  }
  database.close()

  try {
    assert.equal((await call('save', { token: createToken(), data: 'eA==' })).status, 503)
    const existing = createToken()
    const opened = new DatabaseSync(service.databasePath, { timeout: 5000 })
    opened.prepare('UPDATE backups SET vault = ? WHERE id = ?').run(toVault(existing), filler[0])
    opened.close()
    assert.equal((await call('save', { token: existing, data: 'eQ==' })).status, 200)

    const cleanup = new DatabaseSync(service.databasePath, { timeout: 5000 })
    cleanup.prepare('DELETE FROM backups WHERE id = ?').run(filler.pop())
    cleanup.close()
    assert.equal((await call('save', { token: createToken(), data: 'eA==' })).status, 200)
  } finally {
    const cleanup = new DatabaseSync(service.databasePath, { timeout: 5000 })
    for (const id of filler) cleanup.prepare('DELETE FROM backups WHERE id = ?').run(id)
    cleanup.close()
  }
})
