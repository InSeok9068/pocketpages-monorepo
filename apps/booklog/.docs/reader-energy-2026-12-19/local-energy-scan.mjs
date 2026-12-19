/* global process, console */
import fs from 'node:fs'
import path from 'node:path'
import { unzipSync, strFromU8 } from 'fflate'
const dir = process.env.BOOKLOG_REAL_EPUB_DIR
if (!dir) throw new Error('BOOKLOG_REAL_EPUB_DIR에 로컬 EPUB 폴더를 지정하세요.')
const files = fs
  .readdirSync(dir)
  .filter((n) => /\.epub$/i.test(n))
  .sort()
const list = []
for (const [id, name] of files.entries()) {
  try {
    const raw = fs.readFileSync(path.join(dir, name))
    const html = unzipSync(raw, { filter: (f) => /\.x?html?$/i.test(f.name) })
    const pages = Object.values(html).map((b) => {
      const body = strFromU8(b)
        .split(/<body\b[^>]*>/i)
        .at(-1)
        .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
      const chars = body.replace(/<[^>]*>|\s/g, '').length
      const paras = (body.match(/<(p|li|h[1-6]|blockquote|pre)\b/gi) || []).length
      const imgs = (body.match(/<(img|image)\b/gi) || []).length
      return { chars, paras, imgs }
    })
    const max = (k) => Math.max(0, ...pages.map((p) => p[k]))
    const sum = (k) => pages.reduce((s, p) => s + p[k], 0)
    list.push({
      id,
      MiB: +(raw.length / 1048576).toFixed(1),
      docs: pages.length,
      chars: sum('chars'),
      maxChars: max('chars'),
      maxP: max('paras'),
      maxImg: max('imgs'),
      imgs: sum('imgs'),
    })
  } catch (e) {
    console.log('unreadable', id, e.code)
  }
}
if (!list.length) throw new Error('분석할 수 있는 EPUB이 없습니다.')
fs.mkdirSync('.cache/booklog-energy-rerun', { recursive: true })
fs.writeFileSync('.cache/booklog-energy-rerun/scan.json', JSON.stringify(list, null, 2))
console.log('scanned', list.length)
const shortlist = new Set()
for (const k of ['MiB', 'maxChars', 'maxP', 'imgs', 'maxImg']) {
  const sorted = list.slice().sort((a, b) => a[k] - b[k])
  const median = sorted[Math.floor(sorted.length / 2)]
  console.log(k, 'median', median[k])
  for (const s of [median, ...sorted.slice(-2), sorted[0]]) shortlist.add(s)
}
console.table([...shortlist])
