/* Service worker. Caches the app itself, never API answers: those are kept by the app and removed at sign-out. */
const CACHE = 'intervals-__VERSION__'
const FILES = "__FILES__"

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))))
})
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith('intervals-') && key !== CACHE) await caches.delete(key)
    await self.clients.claim()
  })())
})
self.addEventListener('message', (event) => { if (event.data === 'activate') self.skipWaiting() })
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (event.request.method !== 'GET' || url.origin !== location.origin || /^\/(api|oauth|mcp|\.well-known)(\/|$)/.test(url.pathname)) return
  event.respondWith((async () => {
    const cache = await caches.open(CACHE)
    // Every page is the same document; the address is handled inside the app.
    const hit = await cache.match(event.request.mode === 'navigate' ? '/' : event.request, { ignoreSearch: event.request.mode === 'navigate' })
    return hit ?? fetch(event.request)
  })())
})
