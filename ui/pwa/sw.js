// The public site's service worker (published at /sw.js): it shows Restock
// Radar's push alerts and opens them when tapped. It caches nothing, since the
// data changes every few minutes; the site works as it does without it.
//
// A push's payload is the home server's push.Payload (src/internal/push/match.go):
// { v, kind, title, body, url, tag, region, product, slug, sku, plan, subscriptions, at }.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  event.waitUntil(showAlert(event.data));
});

function readPayload(data) {
  try {
    const p = data ? data.json() : null;
    return p && typeof p === 'object' ? p : {};
  } catch {
    return {};
  }
}

// Every push must show a notification: browsers stop delivering to a site whose
// pushes show nothing.
function showAlert(data) {
  const p = readPayload(data);
  const options = {
    body: typeof p.body === 'string' ? p.body : '',
    icon: '/icon-192.png',
    timestamp: typeof p.at === 'string' && !Number.isNaN(Date.parse(p.at)) ? Date.parse(p.at) : Date.now(),
    data: {
      url: typeof p.url === 'string' ? p.url : '',
      region: typeof p.region === 'string' ? p.region : '',
      slug: typeof p.slug === 'string' ? p.slug : '',
      plan: typeof p.plan === 'string' ? p.plan : '',
      kind: p.kind,
      subscriptions: Array.isArray(p.subscriptions) ? p.subscriptions : [],
    },
    actions: [{ action: 'manage', title: 'Change alerts' }],
  };
  // An alert replaces an earlier one with the same tag (a variant's restock, say), and still sounds.
  if (typeof p.tag === 'string' && p.tag !== '') {
    options.tag = p.tag;
    options.renotify = true;
  }
  return self.registration.showNotification(
    typeof p.title === 'string' && p.title !== '' ? p.title : 'Restock Radar',
    options,
  );
}

const page = (path) => new URL(path, self.location.origin).href;

// The site's page for the alert's product, when it is about one (a grouped
// alert, or one sent before alerts said which, isn't).
function productPage(data) {
  if (typeof data.region !== 'string' || data.region === '' || typeof data.slug !== 'string' || data.slug === '') {
    return null;
  }
  return page(`/p/${encodeURIComponent(data.region)}/${encodeURIComponent(data.slug)}`);
}

// Only the store's https pages, or a page of this site, are opened.
function target(url) {
  try {
    const u = new URL(url, self.location.origin);
    if (u.protocol === 'https:' || u.origin === self.location.origin) {
      return u.href;
    }
  } catch {
    // Not a URL.
  }
  return page('/alerts');
}

// Shows a page of this site in its window, if it has one open, rather than a
// second copy of it; otherwise in a new one.
async function showPage(url) {
  const windows = await self.clients.matchAll({ type: 'window' });
  for (const w of windows) {
    try {
      const focused = (await w.focus()) || w;
      await focused.navigate(url);
      return;
    } catch {
      // This one can't be brought forward or sent there: try the next.
    }
  }
  await self.clients.openWindow(url);
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  if (event.action === 'manage') {
    return event.waitUntil(showPage(page('/alerts')));
  }
  // A watched plan's alert opens the plan, on the device that keeps it (elsewhere the plan page opens as it is).
  if (typeof data.plan === 'string' && data.plan !== '') {
    return event.waitUntil(showPage(page(`/plan?open=${encodeURIComponent(data.plan)}`)));
  }
  const product = productPage(data);
  if (product) {
    return event.waitUntil(showPage(product));
  }
  const url = target(data.url || '/alerts');
  event.waitUntil(new URL(url).origin === self.location.origin ? showPage(url) : self.clients.openWindow(url));
});
