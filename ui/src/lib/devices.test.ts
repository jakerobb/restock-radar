import { derived, port, product, variant } from '../test/fixtures'
import { cleanDevice, deviceLine, deviceLines, parseDevices, portSummary, MAX_DEVICES, type PlanDevice } from './devices'
import { decodePlan, encodePlan, MAX_SLUG, viewLine, type PlanLine } from './plan'
import { planChecks, type DerivedLine } from './planChecks'
import { findSwitches } from './switchFinder'
import { buildTopology } from './topology'
import type { CatalogRow } from './catalog'

const known = { ports: true, poe: true, radios: true, rack: true, dims: true }
const metric = (name: string, value: number) => ({ name, value, unit: 'W', at_least: false, raw: '' })
const dev = (over: Partial<PlanDevice> = {}): PlanDevice => ({ id: 'a1', name: 'Office drops', media: 'rj45', speedMbps: 1000, poe: '', count: 1, ...over })
const item = (slug: string, qty: number, type: string, d: Parameters<typeof derived>[0]): DerivedLine => {
  const l: PlanLine = { ref: `us/${slug}`, sku: 'SKU-1', qty, addedCents: null }
  return { view: viewLine(l, new Map([[l.ref, product({ slug, title: slug.toUpperCase(), type })]])), derived: derived({ slug, known, ...d }) }
}
const sw = (ports: Parameters<typeof port>[0][]) => item('sw', 1, 'Switches', { ports: ports.map((p) => port(p)), metrics: [metric('poe_budget_w', 30)] })

describe('cleanDevice', () => {
  it('keeps a device as described, tidying the name', () => {
    expect(cleanDevice(dev({ name: '  NAS \n box ' }))).toEqual(dev({ name: 'NAS box' }))
  })

  it('refuses what is not a device, and corrects what it can', () => {
    expect(cleanDevice(null)).toBeNull()
    expect(cleanDevice({ ...dev(), media: 'coax' })).toBeNull()
    // A speed the port can't have, a count out of range, PoE on a cage, watts over the class.
    expect(cleanDevice(dev({ media: 'sfp+', speedMbps: 1000, poe: 'PoE' }))).toMatchObject({ speedMbps: 10000, poe: '' })
    expect(cleanDevice(dev({ count: 500 }))!.count).toBe(99)
    expect(cleanDevice(dev({ count: 0 }))!.count).toBe(1)
    expect(cleanDevice(dev({ poe: 'PoE', watts: 40 }))!.watts).toBe(12.95)
    expect(cleanDevice(dev({ watts: 5 }))!.watts).toBeUndefined()
  })

  it('reads a list, skipping junk and giving a repeated id a new one', () => {
    const list = parseDevices([dev(), 'junk', dev({ name: 'TV' })])
    expect(list.map((d) => d.name)).toEqual(['Office drops', 'TV'])
    expect(list[0]!.id).not.toBe(list[1]!.id)
    expect(parseDevices(Array.from({ length: 30 }, () => dev()))).toHaveLength(MAX_DEVICES)
  })

  it('says what the port is', () => {
    expect(portSummary(dev())).toBe('RJ45 1 GbE')
    expect(portSummary(dev({ poe: 'PoE+' }))).toBe('RJ45 1 GbE, PoE+ (up to 25.5 W)')
    expect(portSummary(dev({ poe: 'PoE+', watts: 9 }))).toBe('RJ45 1 GbE, PoE+ (9 W)')
    expect(portSummary(dev({ media: 'sfp28', speedMbps: 25000 }))).toBe('SFP28 25 GbE')
  })
})

describe('described devices in the checks', () => {
  it('take switch ports, so a plan can come up short', () => {
    const plan = [sw([{ count: 4, max_speed_mbps: 1000 }])]
    expect(planChecks([...plan, ...deviceLines([dev({ count: 2 })])]).find((c) => c.id === 'net-ports')?.verdict).toBe('ok')
    const short = planChecks([...plan, ...deviceLines([dev({ count: 6 })])]).find((c) => c.id === 'net-ports')!
    expect(short.verdict).toBe('bad')
    expect(short.text).toContain('Office drops')
  })

  it('take PoE ports and budget when powered over PoE, the class maximum when no draw is given', () => {
    const plan = [sw([{ count: 4, max_speed_mbps: 1000, poe_class: 'PoE+', poe_direction: 'out' }])]
    expect(planChecks([...plan, deviceLine(dev({ poe: 'PoE+' }))]).find((c) => c.id === 'poe-power')).toMatchObject({ verdict: 'ok', text: expect.stringContaining('25.5 W') })
    expect(planChecks([...plan, deviceLine(dev({ poe: 'PoE+', count: 2 }))]).find((c) => c.id === 'poe-power')?.verdict).toBe('bad')
    expect(planChecks([...plan, deviceLine(dev({ poe: 'PoE+', watts: 10, count: 2 }))]).find((c) => c.id === 'poe-power')?.verdict).toBe('ok')
  })

  it('need an SFP cage when that is their only port', () => {
    const copper = [sw([{ count: 8, max_speed_mbps: 1000 }])]
    const checks = planChecks([...copper, deviceLine(dev({ media: 'sfp+', speedMbps: 10000 }))])
    expect(checks.find((c) => c.id === 'net-ports')).toMatchObject({ verdict: 'bad', text: expect.stringContaining('Office drops needs an SFP-style port') })
    const caged = [sw([{ count: 8, max_speed_mbps: 1000 }, { count: 2, media: 'sfp+', max_speed_mbps: 10000 }])]
    expect(planChecks([...caged, deviceLine(dev({ media: 'sfp+', speedMbps: 10000 }))]).find((c) => c.id === 'net-ports')?.verdict).toBe('ok')
  })

  it('are always to hand, and never named as missing specs, a stock problem, a rack or outlet need, or a Network controller to find', () => {
    const checks = planChecks(deviceLines([dev()]))
    expect(checks.find((c) => c.id === 'stock')?.verdict).toBe('info')
    expect(checks.some((c) => c.id === 'specs' || c.id === 'role-network' || c.id === 'outlets' || c.id === 'rack')).toBe(false)
    // Anything on a network still needs something to route it.
    expect(checks.find((c) => c.id === 'role-gateway')?.verdict).toBe('warn')
  })

  it('hang in the topology under their switch, marked as described', () => {
    const t = buildTopology([sw([{ count: 8, max_speed_mbps: 1000 }]), deviceLine(dev({ name: 'NAS', count: 2 }))])!
    const nas = t.roots[0]!.children[0]!
    expect(nas).toMatchObject({ title: 'NAS', qty: 2, described: true, kind: 'device' })
  })

  it('make the switch finder offer a switch with enough ports', () => {
    const row = (slug: string, count: number, cents: number): CatalogRow => {
      const p = product({ slug, title: slug, type: 'Switches', variants: [variant({ sku: slug, price_cents: cents })] })
      return { product: p, derived: derived({ slug, known, ports: [port({ count, max_speed_mbps: 1000 })], power: [{ kind: 'ac', poe_class: '', detail: '' }] }), price: null } as unknown as CatalogRow
    }
    const rows = [row('small', 5, 5000), row('big', 16, 9000)]
    const products = new Map(rows.map((r) => [`us/${r.product.slug}`, r.product]))
    const s = findSwitches(deviceLines([dev({ count: 10 })]), rows, products)
    // The small one needs three of itself (one port each for two uplinks); the big one does it alone.
    expect(s.options[0]).toMatchObject({ qty: 1, row: { product: { slug: 'big' } } })
  })
})

describe('described devices in a share link', () => {
  const p = product({ variants: [variant({ sku: 'SKU-1', num: 9 })] })
  const l: PlanLine = { ref: 'us/' + p.slug, sku: 'SKU-1', qty: 2, addedCents: null }
  const strip = (ds: PlanDevice[]) => ds.map((d) => ({ ...d, id: undefined }))

  it('travel, name, port, PoE and all, with or without products', () => {
    const devices = [dev({ name: 'Café 🙂' }), dev({ name: '', media: 'sfp28', speedMbps: 25000, count: 3 }), dev({ name: 'Cams', poe: 'PoE++', watts: 33.3, speedMbps: 2500 })]
    const slug = encodePlan([l], [p], {}, {}, 'Garage', devices)
    expect(decodePlan(slug, [p])).toMatchObject({ name: 'Garage', lines: [{ sku: 'SKU-1', qty: 2 }] })
    expect(strip(decodePlan(slug, [p])!.devices)).toEqual(strip(devices))
    expect(strip(decodePlan(encodePlan([], [p], {}, {}, '', devices), [p])!.devices)).toEqual(strip(devices))
    expect(decodePlan(encodePlan([l], [p]), [p])!.devices).toEqual([])
  })

  it('fit the longest plan in a slug we will read', () => {
    const many = Array.from({ length: MAX_DEVICES }, (_, i) => dev({ id: `d${i}`, name: '🙂'.repeat(40), poe: 'PoE+++', watts: 71.3, count: 99 }))
    const ps = Array.from({ length: 100 }, (_, i) => product({ slug: `p${i}`, variants: [variant({ sku: 'S', num: 2 ** 28 + i })] }))
    const lines = ps.map((x) => ({ ref: `us/${x.slug}`, sku: 'S', qty: 99, addedCents: null, owned: 50 }))
    const slug = encodePlan(lines, ps, { network: 'self' }, {}, '🙂'.repeat(50), many)
    expect(slug.length).toBeLessThanOrEqual(MAX_SLUG)
    expect(decodePlan(slug, ps)!.devices).toHaveLength(MAX_DEVICES)
  })

  it('refuses a device record that is cut short or out of range', () => {
    const slug = encodePlan([], [p], {}, {}, '', [dev({ name: 'Garage drops' })])
    expect(decodePlan(slug.slice(0, slug.length - 4), [p])).toBeNull()
    // A speed an SFP28 port can't have.
    const bytes = [0x80 | 1, 0x80, 0x80, 0x80, 6, 3, 0xe8, 0x07, 0, 0, 0] // DEVICE_BASE + 1, sfp28, 1000 Mbps, no PoE, no draw, no name
    expect(decodePlan(btoa(String.fromCharCode(...bytes)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_'), [p])).toBeNull()
  })
})
