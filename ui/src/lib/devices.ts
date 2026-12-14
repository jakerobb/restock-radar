import type { Derived, Port } from '../api/types'
import type { LineView } from './plan'
import type { DerivedLine } from './planChecks'
import { POE_CLASSES } from './requirements'

/**
 * Devices and drops that aren't store products (a desktop, a TV, a NAS, wall drops to rooms), described by the port each
 * needs. They count as port demand, and PoE demand when they take PoE, in every check and finder, and appear in the topology,
 * but have no price or stock and are never bought.
 */

/** The kinds of port a described device can have: copper, or an SFP-style cage. */
export const DEVICE_MEDIA = ['rj45', 'sfp', 'sfp+', 'sfp28'] as const
export type DeviceMedia = (typeof DEVICE_MEDIA)[number]

export const MEDIA_LABEL: Record<DeviceMedia, string> = { rj45: 'RJ45', sfp: 'SFP', 'sfp+': 'SFP+', sfp28: 'SFP28' }

/** The speeds each kind of port can be given, in Mbps. A cage's speed is its kind's. */
export const MEDIA_SPEEDS: Record<DeviceMedia, readonly number[]> = { rj45: [100, 1000, 2500, 5000, 10000], sfp: [1000], 'sfp+': [10000], sfp28: [25000] }

export type DevicePoe = '' | (typeof POE_CLASSES)[number]

/** The most a powered device of each class can draw, in watts (IEEE 802.3af, at, bt Type 3 and Type 4): what one is taken to draw when no figure is given. */
export const POE_CLASS_WATTS: Record<(typeof POE_CLASSES)[number], number> = { PoE: 12.95, 'PoE+': 25.5, 'PoE++': 51, 'PoE+++': 71.3 }

export interface PlanDevice {
  /** Tells devices apart in this browser; not part of a share link. */
  id: string
  /** What the user calls it ("Office drops", "NAS"); may be empty. */
  name: string
  media: DeviceMedia
  speedMbps: number
  /** The PoE class it is powered by; '' for none. Only a copper port takes PoE. */
  poe: DevicePoe
  /** What one draws over PoE, in watts; absent for the class's maximum. */
  watts?: number
  count: number
}

export const MAX_DEVICES = 20
export const MAX_DEVICE_COUNT = 99
export const MAX_DEVICE_NAME = 40

/** Starting points for the add form: they fill the fields, and the device is kept as those fields. */
export const DEVICE_PRESETS: readonly { label: string; device: Omit<PlanDevice, 'id' | 'count'> }[] = [
  { label: 'Wall drop', device: { name: 'Wall drops', media: 'rj45', speedMbps: 1000, poe: '' } },
  { label: 'Desktop', device: { name: 'Desktop', media: 'rj45', speedMbps: 1000, poe: '' } },
  { label: 'TV or console', device: { name: 'TV', media: 'rj45', speedMbps: 1000, poe: '' } },
  { label: 'NAS', device: { name: 'NAS', media: 'rj45', speedMbps: 10000, poe: '' } },
  { label: 'Server (SFP+)', device: { name: 'Server', media: 'sfp+', speedMbps: 10000, poe: '' } },
  { label: 'PoE camera or phone', device: { name: 'PoE device', media: 'rj45', speedMbps: 100, poe: 'PoE' } },
]

export const newDeviceId = (): string => Math.random().toString(36).slice(2, 10)

const cleanText = (raw: unknown): string =>
  typeof raw !== 'string' ? '' : Array.from(raw.replace(/\p{Cc}+/gu, ' ').replace(/\s+/g, ' ').trim()).slice(0, MAX_DEVICE_NAME).join('').trim()

/** A device as it is kept, or null for anything that doesn't describe one: the name trimmed, the count clamped, PoE only on copper, watts within the class. */
export function cleanDevice(raw: unknown): PlanDevice | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const media = DEVICE_MEDIA.find((m) => m === r.media)
  if (!media) return null
  const speedMbps = typeof r.speedMbps === 'number' && MEDIA_SPEEDS[media].includes(r.speedMbps) ? r.speedMbps : MEDIA_SPEEDS[media].includes(1000) ? 1000 : MEDIA_SPEEDS[media][0]!
  const count = typeof r.count === 'number' && Number.isFinite(r.count) ? Math.min(MAX_DEVICE_COUNT, Math.max(1, Math.round(r.count))) : 1
  const poe: DevicePoe = media === 'rj45' ? (POE_CLASSES.find((c) => c === r.poe) ?? '') : ''
  const watts = poe && typeof r.watts === 'number' && Number.isFinite(r.watts) && r.watts > 0 ? Math.min(POE_CLASS_WATTS[poe], Math.round(r.watts * 10) / 10) : undefined
  const id = typeof r.id === 'string' && /^[a-z0-9]{1,16}$/.test(r.id) ? r.id : newDeviceId()
  return { id, name: cleanText(r.name), media, speedMbps, poe, ...(watts !== undefined ? { watts } : {}), count }
}

/** The devices in a list, skipping what isn't one and giving repeated ids new ones. */
export function parseDevices(list: unknown): PlanDevice[] {
  if (!Array.isArray(list)) return []
  const out: PlanDevice[] = []
  const ids = new Set<string>()
  for (const item of list) {
    const d = cleanDevice(item)
    if (!d) continue
    if (ids.has(d.id)) d.id = newDeviceId()
    ids.add(d.id)
    out.push(d)
    if (out.length >= MAX_DEVICES) break
  }
  return out
}

/** "1 GbE", "2.5 GbE", "100 Mbps". */
export const speedLabel = (mbps: number): string => (mbps >= 1000 ? `${mbps / 1000} GbE` : `${mbps} Mbps`)

/** What a device's port is, as "RJ45 1 GbE, PoE+ (up to 25.5 W)". */
export function portSummary(d: Pick<PlanDevice, 'media' | 'speedMbps' | 'poe' | 'watts'>): string {
  const poe = d.poe ? `, ${d.poe} (${d.watts !== undefined ? `${d.watts} W` : `up to ${POE_CLASS_WATTS[d.poe]} W`})` : ''
  return `${MEDIA_LABEL[d.media]} ${speedLabel(d.speedMbps)}${poe}`
}

/** What a device is called in the checks and the topology: its name, or what its port is. */
export const deviceTitle = (d: PlanDevice): string => d.name || `${MEDIA_LABEL[d.media]} ${speedLabel(d.speedMbps)} device`

/** A described device's line ref. It names no region (nothing before the slash), so it is never counted as one of the plan's stores. */
const refOf = (d: PlanDevice) => `/device-${d.id}`

export const isDescribed = (l: DerivedLine): boolean => l.view.line.ref.startsWith('/device-')

/** The specification a described device stands for: one data port of its kind, and, with PoE, the class and draw. */
function derivedOf(d: PlanDevice): Derived {
  const port: Port = {
    label: `${speedLabel(d.speedMbps)} ${MEDIA_LABEL[d.media]}`,
    media: d.media,
    role: 'data',
    count: 1,
    max_speed_mbps: d.speedMbps,
    speeds_mbps: [d.speedMbps],
    poe_class: d.poe,
    poe_direction: d.poe ? 'in' : '',
  }
  const watts = d.poe ? (d.watts ?? POE_CLASS_WATTS[d.poe]) : null
  return {
    region: '',
    product_id: '',
    slug: '',
    title: deviceTitle(d),
    category: '',
    version: 0,
    derived_at: '',
    ports: [port],
    poe_budget: [],
    poe_max_class: '',
    radios: [],
    // Mains power is left out: a device's plug isn't the plan's to count, any more than its price.
    power: d.poe ? [{ kind: 'poe', poe_class: d.poe, detail: '' }] : [],
    metrics: watts === null ? [] : [{ name: 'power_draw_max_w', value: watts, unit: 'W', at_least: false, raw: '' }],
    rack: { mountable: false, units: 0, full_depth: false },
    dims: { min_mm: 0, mid_mm: 0, max_mm: 0 },
    known: { ports: true, poe: true, radios: false, rack: false, dims: false },
    issues: [],
    overridden: { ports: false, poe_budget: false, radios: false, rack: false, dims: false, metrics: [] },
  }
}

/** A described device as a line the checks take like any other: always to hand (nothing to buy), with no price. */
export function deviceLine(d: PlanDevice): DerivedLine {
  const view: LineView = {
    line: { ref: refOf(d), sku: 'device', qty: d.count, addedCents: null, owned: d.count },
    unitCents: null,
    totalCents: null,
    buy: 0,
    currency: 'USD',
    state: 'in',
    wasCents: null,
  }
  return { view, derived: derivedOf(d), label: deviceTitle(d) }
}

export const deviceLines = (devices: readonly PlanDevice[]): DerivedLine[] => devices.map(deviceLine)
