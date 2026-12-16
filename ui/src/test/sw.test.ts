import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// The service worker (pwa/sw.js) is plain JavaScript published as is, so it's run here against a stand-in for its
// global scope.
const source = readFileSync(join(__dirname, '../../pwa/sw.js'), 'utf8')

function load() {
  const handlers: Record<string, (event: unknown) => void> = {}
  const shown: { title: string; options: NotificationOptions & { renotify?: boolean; actions?: unknown[] } }[] = []
  const opened: string[] = []
  const self = {
    location: new URL('https://restock-radar.dev/sw.js'),
    addEventListener: (type: string, f: (event: unknown) => void) => (handlers[type] = f),
    skipWaiting: () => Promise.resolve(),
    registration: { showNotification: async (title: string, options: never) => void shown.push({ title, options }) },
    clients: { claim: () => Promise.resolve(), openWindow: async (url: string) => void opened.push(url) },
  }
  new Function('self', source)(self)
  const waits: Promise<unknown>[] = []
  const fire = async (type: string, event: object) => {
    handlers[type]!({ ...event, waitUntil: (p: Promise<unknown>) => waits.push(p) })
    await Promise.all(waits)
  }
  return { fire, shown, opened }
}

const data = (payload: unknown) => ({ json: () => (typeof payload === 'string' ? JSON.parse(payload) : payload) })

describe('the service worker', () => {
  it("shows a push as the home server's payload says", async () => {
    const sw = load()
    await sw.fire('push', {
      data: data({ v: 1, kind: 'restock', title: 'Widget is in stock', body: '$109', url: 'https://store.ui.com/us/en/products/widget', tag: 'rABC', subscriptions: ['s1'], at: '2026-12-16T12:00:00Z' }),
    })
    expect(sw.shown).toHaveLength(1)
    const { title, options } = sw.shown[0]!
    expect(title).toBe('Widget is in stock')
    expect(options).toMatchObject({ body: '$109', tag: 'rABC', renotify: true, icon: '/icon-192.png', timestamp: Date.parse('2026-12-16T12:00:00Z') })
    expect(options.data).toEqual({ url: 'https://store.ui.com/us/en/products/widget', kind: 'restock', subscriptions: ['s1'] })
  })

  it("still shows something for a payload it can't read", async () => {
    const sw = load()
    await sw.fire('push', { data: data('not json') })
    await sw.fire('push', { data: null })
    expect(sw.shown.map((s) => s.title)).toEqual(['Restock Radar', 'Restock Radar'])
    expect(sw.shown[0]!.options.tag).toBeUndefined()
  })

  it("opens the alert's page when tapped, and the alerts page for its action", async () => {
    const sw = load()
    const notification = (url: string) => ({ close: () => {}, data: { url } })
    await sw.fire('notificationclick', { notification: notification('https://store.ui.com/us/en/products/widget'), action: '' })
    await sw.fire('notificationclick', { notification: notification('https://store.ui.com/x'), action: 'manage' })
    await sw.fire('notificationclick', { notification: notification('javascript:alert(1)'), action: '' })
    expect(sw.opened).toEqual(['https://store.ui.com/us/en/products/widget', 'https://restock-radar.dev/alerts', 'https://restock-radar.dev/alerts'])
  })
})
