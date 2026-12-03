/*
 * 저장된 화면을 바로 열고, 뒤에서 새 버전을 받아 다음에 열 때 적용합니다.
 * 화면 HTML에 모든 파일의 해시 주소가 있으므로 HTML이 달라지면 새 버전으로 봅니다.
 * 파일을 모두 받은 뒤 마지막에 화면을 저장하므로, 화면이 있는 저장본만 사용합니다.
 * 바뀐 파일만 받고, 열려 있는 예전 화면을 위해 직전 저장본 하나는 남겨 둡니다.
 */
const CACHE_PREFIX = 'workout-'
const ASSET_PATTERN = /\/assets\/[\w./-]+\.[0-9a-f]{64}\.\w+/g

let updating = null

async function listCaches() {
  return (await caches.keys()).filter((name) => name.startsWith(CACHE_PREFIX))
}

async function findCurrent() {
  for (const name of (await listCaches()).reverse()) {
    const page = await (await caches.open(name)).match('/', { ignoreVary: true })
    if (page) return { name, page }
  }
}

async function saveAsset(cache, url) {
  const saved = await caches.match(url, { ignoreVary: true })
  await (saved ? cache.put(url, saved) : cache.add(url))
}

async function downloadVersion() {
  const response = await fetch('/', { cache: 'no-store' })
  const html = await response.clone().text()
  if (!response.ok || !html.includes('id="routine-form"')) throw new Error('Unexpected page')
  const current = await findCurrent()
  if ((await current?.page.text()) === html) return

  const previous = await listCaches()
  const name = `${CACHE_PREFIX}${Date.now()}`
  try {
    const cache = await caches.open(name)
    await Promise.all([...new Set(html.match(ASSET_PATTERN))].map((url) => saveAsset(cache, url)))
    await cache.put('/', response)
  } catch (error) {
    await caches.delete(name)
    throw error
  }
  await Promise.all(previous.filter((old) => old !== current?.name).map((old) => caches.delete(old)))
}

function update() {
  updating ??= downloadVersion().finally(() => {
    updating = null
  })
  return updating
}

self.addEventListener('install', (event) => {
  self.skipWaiting()
  event.waitUntil(update())
})

self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin) return
  if (request.mode === 'navigate' && url.pathname === '/') {
    event.respondWith(findCurrent().then((current) => current?.page ?? fetch(request)))
    event.waitUntil(update().catch(() => {}))
  } else if (url.pathname.startsWith('/assets/')) {
    event.respondWith(caches.match(request, { ignoreVary: true }).then((asset) => asset ?? fetch(request)))
  }
})
