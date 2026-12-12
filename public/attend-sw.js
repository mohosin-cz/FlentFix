// Service worker for the vendor portal, scoped to /attend.
//
// It exists for two reasons, in this order:
//   1. Chrome will not offer to install a site without one. Without this file
//      an Android vendor gets a browser bookmark that opens in a tab with the
//      address bar on top — not an app.
//   2. A vendor in a stairwell with no signal can still open the portal.
//      Punching in still needs the network; the shell opening and saying so is
//      a great deal better than the offline dinosaur.
//
// What it deliberately does not do: touch anything that is not a same-origin
// GET. Every punch, selfie upload, break and RPC is a cross-origin request to
// Supabase, and an attendance record is not something to answer from a cache
// or replay out of one — a punch served from cache is a lie about where
// somebody was. Those requests are left completely alone.

const CACHE = 'flent-attend-v4'  // v4: drops caches poisoned with HTML-as-JS

// A missing /assets/ file is answered by vercel.json's catch-all rewrite with
// index.html and a 200. Cached under the asset's name, that HTML is served
// cache-first forever and the app never boots (a blank screen, no error) —
// it happened on 2026-12-09. Only keep a build file if it really is one.
const isHtml = (res) => (res.headers.get('content-type') || '').includes('text/html')


// The shell, never the data. '/attend' is the document itself (Vercel rewrites
// it to attend.html); the icons are what the splash screen draws.
const SHELL = ['/attend', '/attend-manifest.json', '/icon-192.png', '/icon-512.png']

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE)
    // One unreachable URL must not fail the whole install — a service worker
    // that never activates is a vendor who never gets offered the app.
    await Promise.all(SHELL.map(u => cache.add(new Request(u, { cache: 'reload' })).catch(() => {})))
    await self.skipWaiting()
  })())
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys()
    await Promise.all(names.filter(n => n !== CACHE).map(n => caches.delete(n)))
    await self.clients.claim()
  })())
})

// Build assets carry a content hash in the filename, so they can never go
// stale and cache-first makes a cold start on a bad connection quick.
// Everything else same-origin is network-first: a deploy is picked up the
// moment there is signal, and the cache is only the fallback. The document in
// particular is never served stale while online, which is what stops a vendor
// being stuck on a version of the app from last week.
self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return

  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return   // Supabase, Google Fonts — not ours to hold

  const navigating = req.mode === 'navigate'
  const immutable  = url.pathname.startsWith('/assets/')

  event.respondWith((async () => {
    const cache = await caches.open(CACHE)
    // However the document was requested, it is the portal — keep one copy of
    // it under the URL the manifest starts at.
    const key = navigating ? '/attend' : req

    if (immutable) {
      const hit = await cache.match(req)
      if (hit && !isHtml(hit)) return hit
      if (hit) await cache.delete(req)
    }

    try {
      const res = await fetch(req)
      // Only full, same-origin successes are worth keeping. An opaque or 404
      // response cached here would outlive the outage that produced it.
      if (res && res.ok && res.type === 'basic' && !(immutable && isHtml(res))) cache.put(key, res.clone())
      return res
    } catch (err) {
      const hit = await cache.match(key)
      if (hit) return hit
      throw err
    }
  })())
})

// ── push notifications ──────────────────────────────────────────────────────
// Sent by the vendor-push edge function. The payload is { title, body, url,
// tag, kind }; url is a portal deep link such as /attend?tab=wo&wo=<token>.
self.addEventListener('push', (event) => {
  let d = {}
  try { d = event.data ? event.data.json() : {} } catch { d = { body: event.data && event.data.text() } }
  const title = d.title || 'Flent'
  event.waitUntil(self.registration.showNotification(title, {
    body: d.body || '',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    tag: d.tag || undefined,
    renotify: !!d.tag,
    data: { url: d.url || '/attend' },
  }))
})

// Tapping a notification lands on the screen it is about. An open portal is
// brought forward and told where to go (no reload, so nothing in progress is
// lost); otherwise the portal opens at the deep link.
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = (event.notification.data && event.notification.data.url) || '/attend'
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const portal = wins.find(w => new URL(w.url).pathname.startsWith('/attend'))
    if (portal) {
      await portal.focus()
      portal.postMessage({ type: 'flent:open', url })
      return
    }
    await self.clients.openWindow(url)
  })())
})

// The push service rotated this device's subscription. Re-subscribing needs
// the vendor's session, which only the page has, so the page re-registers on
// its next open (see attendPush.js) — nothing more to do here.
