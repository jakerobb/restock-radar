// The public site's service worker (published at /sw.js): it shows Restock
// Radar's push alerts and opens them when tapped. It caches nothing, since the
// data changes every few minutes; the site works as it does without it.
//
// A push's payload is the home server's push.Payload (src/internal/push/match.go):
// { v, kind, title, body, url, tag, region, product, sku, subscriptions, at }.

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('push', (event) => {
  event.waitUntil(showAlert(event.data))
})

function readPayload(data) {
  try {
    const p = data ? data.json() : null
    return p && typeof p === 'object' ? p : {}
  } catch {
    return {}
  }
}

// Every push must show a notification: browsers stop delivering to a site whose
// pushes show nothing.
function showAlert(data) {
  const p = readPayload(data)
  const options = {
    body: typeof p.body === 'string' ? p.body : '',
    icon: '/icon-192.png',
    timestamp: typeof p.at === 'string' && !Number.isNaN(Date.parse(p.at)) ? Date.parse(p.at) : Date.now(),
    data: { url: typeof p.url === 'string' ? p.url : '', kind: p.kind, subscriptions: Array.isArray(p.subscriptions) ? p.subscriptions : [] },
    actions: [{ action: 'manage', title: 'Change alerts' }],
  }
  // An alert replaces an earlier one with the same tag (a variant's restock, say), and still sounds.
  if (typeof p.tag === 'string' && p.tag !== '') {
    options.tag = p.tag
    options.renotify = true
  }
  return self.registration.showNotification(typeof p.title === 'string' && p.title !== '' ? p.title : 'Restock Radar', options)
}

// Only the store's https pages, or a page of this site, are opened.
function target(url) {
  try {
    const u = new URL(url, self.location.origin)
    if (u.protocol === 'https:' || u.origin === self.location.origin) return u.href
  } catch {
    // Not a URL.
  }
  return new URL('/alerts', self.location.origin).href
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const data = event.notification.data || {}
  const url = event.action === 'manage' ? new URL('/alerts', self.location.origin).href : target(data.url || '/alerts')
  event.waitUntil(self.clients.openWindow(url))
})
