'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { collectDatabaseTableUsages } = require('../packages/language-service/database-table-usage')

/** 찾은 이름과 그 위치의 원본 글자를 함께 돌려준다. */
function collect(text) {
  return collectDatabaseTableUsages(text, {
    collectionNames: ['books', 'shelves', 'users'],
    collectionMethodNames: ['findRecordById'],
  }).map((usage) => `${usage.methodName} ${usage.collectionName} ${text.slice(usage.start, usage.end)}`)
}

test('SQL 문자열의 테이블을 원본 위치와 함께 찾는다', () => {
  for (const [text, expected] of [
    ["db.newQuery('SELECT * FROM books')", ['books']],
    ["db.newQuery('select * from books b, users as u, shelves left join users on 1')", ['books', 'users', 'shelves', 'users']],
    ["db.newQuery('UPDATE books SET a = (SELECT 1 FROM shelves)')", ['books', 'shelves']],
    ["db.newQuery('INSERT INTO books (id) VALUES (1)')", ['books']],
    ["db.newQuery('DELETE FROM \"books\"')", ['books']],
    ["db.newQuery('SELECT 1 FROM ' + 'books' + where)", ['books']],
    ["db.newQuery('SELECT (' + (all ? 'SELECT 1 FROM users' : '1') + ') FROM books')", ['users', 'books']],
    ["db.newQuery('SELECT 1\\nFROM books\\nJOIN users')", ['books', 'users']],
    ['db.newQuery(`\n  SELECT ${columns}\n  FROM books WHERE ${a} JOIN users`)', ['books', 'users']],
    ["const exists = 'EXISTS (SELECT 1 FROM shelves WHERE 1)'", ['shelves']],
  ]) {
    assert.deepEqual(collect(text), expected.map((name) => `sql ${name} ${name}`), text)
  }
})

test('query builder의 테이블 인자를 찾는다', () => {
  assert.deepEqual(
    collect("$app.db().select('id').from('books b', 'users').innerJoin('shelves', on).leftJoin('users', on)").sort(),
    ['from books books b', 'from users users', 'innerJoin shelves shelves', 'leftJoin users users']
  )
  assert.deepEqual(collect("query.innerJoin('books', on)"), ['innerJoin books books'])
  for (const method of ['delete', 'insert', 'update', 'upsert']) {
    assert.deepEqual(collect(`txApp.db().${method}('books', values).execute()`), [`${method} books books`])
  }
})

test('상수로 쓴 컬렉션 이름은 값이 확실할 때만 찾는다', () => {
  const table = "const TABLE = 'books'\n"
  assert.deepEqual(collect(`${table}$app.findRecordById(TABLE, id)`), ['findRecordById books TABLE'])
  assert.deepEqual(collect(`${table}$app.db().delete(TABLE, where)`), ['delete books TABLE'])
  assert.deepEqual(collect(`${table}db.newQuery('SELECT 1 FROM ' + TABLE)`).map((entry) => entry.slice(0, 9)), ['sql books'])
  assert.deepEqual(collect(`${table}db.newQuery(\`SELECT 1 FROM \${TABLE}\`)`).map((entry) => entry.slice(0, 9)), ['sql books'])
  assert.deepEqual(collect("let TABLE = 'books'\n$app.findRecordById(TABLE, id)"), [])
  assert.deepEqual(collect(`${table}function run(TABLE) { $app.findRecordById(TABLE, id) }`), [])
})

test('SQL이 아니거나 컬렉션이 아닌 이름은 제외한다', () => {
  for (const text of [
    "const label = 'Choose from books and update users'",
    '// SELECT * FROM books\n/* UPDATE users */',
    "db.newQuery('WITH ordered AS (SELECT 1) SELECT * FROM ordered')",
    "db.newQuery('SELECT * FROM books_archive')",
    "Array.from('books')",
    "cache.delete('books'); headers.update('users', 1)",
    'db.newQuery(`SELECT 1 FROM ${table}`)',
  ]) {
    assert.deepEqual(collect(text), [], text)
  }
})
