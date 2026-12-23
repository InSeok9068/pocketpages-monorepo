import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { ESLint } from 'eslint'

const eslint = new ESLint({ cwd: fileURLToPath(new URL('../', import.meta.url)) })
const assets = 'apps/todo/pb_hooks/pages/assets'

async function lint(filePath, text) {
  const [result] = await eslint.lintText(text, { filePath, warnIgnored: false })
  assert.ok(result, `Expected ESLint to check ${filePath}`)
  return result.messages
}

test('브라우저 JS의 문법 오류, 오타, 상수 재할당은 차단하고 미사용 변수는 경고한다', async () => {
  const file = `${assets}/nested/app.js`
  assert.ok((await lint(file, 'const value = ;')).some((m) => m.fatal))
  const messages = await lint(file, 'const value = 1; value = 2; documnt.title = value; function run() { const unused = 1 } run()')
  assert.deepEqual(messages.map((m) => [m.ruleId, m.severity]), [['no-const-assign', 2], ['no-undef', 2], ['no-unused-vars', 1]])
  assert.deepEqual(await lint(file, 'try { window.alert(document.body?.id) } catch (err) {}'), [])
})

test('브라우저·서버·서비스 워커 전역과 Alpine의 적용 범위를 분리한다', async () => {
  const worker = 'apps/booklog/pb_hooks/pages/assets/booklog-offline-worker.js'
  assert.deepEqual(await lint(worker, 'self.addEventListener("activate", () => clients.claim())'), [])
  assert.deepEqual(await lint(`${assets}/app-toast.js`, 'Alpine.data("toast", () => ({}))'), [])
  for (const [file, code] of [
    [worker, 'document.title'],
    [`${assets}/app.js`, 'Alpine.start()'],
    [`${assets}/app.js`, 'clients.claim()'],
    [`${assets}/app.js`, '$app.save(request.auth)'],
    [`${assets}/app.js`, 'require("fs")'],
    ['apps/todo/pb_hooks/pages/_private/logic.js', 'document.title'],
  ]) {
    assert.ok((await lint(file, code)).some((m) => m.ruleId === 'no-undef' && m.severity === 2), code)
  }
})

test('EJS 인라인 브라우저 스크립트를 원래 줄 위치로 검사한다', async () => {
  const page = 'apps/todo/pb_hooks/pages/(site)/inline.ejs'
  const text = [
    '<script server>',
    "  const label = 'x'",
    '</script>',
    '<div x-data="panel()"><%= label %></div>',
    '<script>',
    "  const title = '<%= label %>'",
    '  const count = <%- JSON.stringify(1) %>',
    '  if (<%= true %>) { document.title = title + count }',
    '  function panel() { return { open: false } }',
    '  documnt.title = title',
    '  title = 2',
    '</script>',
    '<!-- <script>brokenInComment(</script> -->',
    '<script type="application/json">{ "a": </script>',
    '<script src="/assets/app.js"></script>',
    '<script type="module">',
    '  export const url = new URL("./data", import.meta.url)',
    '  $app.save(request.auth)',
    '</script>',
  ].join('\n')
  const messages = (await lint(page, text)).map((m) => [m.ruleId, m.line, m.severity])
  assert.deepEqual(messages, [
    ['no-undef', 10, 2],
    ['no-const-assign', 11, 2],
    ['no-undef', 18, 2],
    ['no-undef', 18, 2],
  ])
})

test('Workout과 mjs는 모듈로 검사하고 일반 스크립트와 벤더는 구분한다', async () => {
  const code = 'export const url = new URL("./data", import.meta.url)'
  assert.deepEqual(await lint('apps/workout/pb_hooks/pages/assets/workout.js', code), [])
  assert.deepEqual(await lint(`${assets}/feature.mjs`, code), [])
  assert.ok((await lint(`${assets}/app.js`, code)).some((m) => m.fatal))
  for (const file of ['vendor/library.js', 'library.min.js', 'library.bundle.js']) {
    assert.ok(await eslint.isPathIgnored(`${assets}/${file}`), file)
  }
})
