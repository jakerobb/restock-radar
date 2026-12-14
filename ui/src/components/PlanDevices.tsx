import { useState } from 'react'
import { cleanDevice, DEVICE_MEDIA, DEVICE_PRESETS, deviceTitle, MAX_DEVICE_COUNT, MAX_DEVICE_NAME, MEDIA_LABEL, MEDIA_SPEEDS, newDeviceId, POE_CLASS_WATTS, portSummary, speedLabel, type DeviceMedia, type DevicePoe, type PlanDevice } from '../lib/devices'
import { POE_CLASSES } from '../lib/requirements'
import { Dialog } from './Dialog'
import { Button } from './ui/Button'
import { Select } from './ui/Select'
import { TextInput } from './ui/TextInput'

const BLANK: Omit<PlanDevice, 'id'> = { name: '', media: 'rj45', speedMbps: 1000, poe: '', count: 1 }

/**
 * Adds a device or drop that isn't a store product to the plan, or changes one: what its port is (kind and speed), its PoE
 * if it takes any, and how many. A preset fills the fields in.
 */
export function DeviceDialog({ initial, onSave, onClose }: { /** The device to change; absent to add one. */ initial?: PlanDevice; onSave: (d: PlanDevice) => void; onClose: () => void }) {
  const [form, setForm] = useState<Omit<PlanDevice, 'id'>>(initial ?? BLANK)
  const [count, setCount] = useState(String((initial ?? BLANK).count))
  const [watts, setWatts] = useState(initial?.watts !== undefined ? String(initial.watts) : '')
  const set = (patch: Partial<Omit<PlanDevice, 'id'>>) => setForm((f) => ({ ...f, ...patch }))
  const speeds = MEDIA_SPEEDS[form.media]
  const max = form.poe ? POE_CLASS_WATTS[form.poe] : 0
  const wattsNum = watts.trim() === '' ? undefined : Number(watts)
  const wattsBad = form.poe !== '' && wattsNum !== undefined && !(wattsNum > 0 && wattsNum <= max)
  const countNum = Number(count)
  const countBad = !Number.isInteger(countNum) || countNum < 1 || countNum > MAX_DEVICE_COUNT
  const device = cleanDevice({ ...form, id: initial?.id ?? newDeviceId(), count: countNum, ...(form.poe && wattsNum !== undefined ? { watts: wattsNum } : {}) })
  return (
    <Dialog title={initial ? 'Change device' : 'Add a device or drop'} onClose={onClose}>
      <p className="mb-3 text-sm text-muted">Something that needs a port but isn't bought from the store: a desktop, a TV, a NAS, wall drops to rooms. It counts towards the plan's ports and PoE, and has no price.</p>
      {!initial && (
        <div className="mb-3 flex flex-wrap gap-1.5" aria-label="Presets">
          {DEVICE_PRESETS.map((p) => (
            <button
              key={p.label}
              type="button"
              className="cursor-pointer rounded-full border border-line px-2.5 py-0.5 text-xs hover:border-accent"
              onClick={() => {
                setForm((f) => ({ ...p.device, count: f.count }))
                setWatts('')
              }}
            >
              {p.label}
            </button>
          ))}
        </div>
      )}
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          if (device && !countBad && !wattsBad) onSave(device)
        }}
      >
        <div className="grid grid-cols-[1fr_6rem] gap-3">
          <label className="flex flex-col gap-1 text-sm">
            Name <span className="sr-only">(optional)</span>
            <TextInput data-autofocus autoFocus maxLength={MAX_DEVICE_NAME} placeholder="Office drops" value={form.name} onChange={(e) => set({ name: e.target.value })} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            How many
            <TextInput type="number" inputMode="numeric" min={1} max={MAX_DEVICE_COUNT} value={count} onChange={(e) => setCount(e.target.value)} aria-invalid={countBad} />
          </label>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1 text-sm">
            Port
            <Select
              value={form.media}
              onChange={(e) => {
                const media = e.target.value as DeviceMedia
                const options = MEDIA_SPEEDS[media]
                set({ media, speedMbps: options.includes(form.speedMbps) ? form.speedMbps : (options.includes(1000) ? 1000 : options[0]!), ...(media !== 'rj45' ? { poe: '' } : {}) })
              }}
            >
              {DEVICE_MEDIA.map((m) => (
                <option key={m} value={m}>
                  {MEDIA_LABEL[m]}
                </option>
              ))}
            </Select>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Speed
            <Select value={form.speedMbps} disabled={speeds.length < 2} onChange={(e) => set({ speedMbps: Number(e.target.value) })}>
              {speeds.map((s) => (
                <option key={s} value={s}>
                  {speedLabel(s)}
                </option>
              ))}
            </Select>
          </label>
        </div>
        {form.media === 'rj45' && (
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1 text-sm">
              Powered by PoE
              <Select value={form.poe} onChange={(e) => set({ poe: e.target.value as DevicePoe })}>
                <option value="">No</option>
                {POE_CLASSES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </Select>
            </label>
            {form.poe && (
              <label className="flex flex-col gap-1 text-sm">
                Draw, watts (optional)
                <TextInput type="number" inputMode="decimal" min={0.1} max={max} step={0.1} placeholder={`up to ${max}`} value={watts} onChange={(e) => setWatts(e.target.value)} aria-invalid={wattsBad} aria-describedby={wattsBad ? 'device-watts-bad' : undefined} />
              </label>
            )}
          </div>
        )}
        {wattsBad && (
          <p id="device-watts-bad" role="alert" className="text-sm text-bad">
            A {form.poe} device draws at most {max} W.
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!device || countBad || wattsBad}>
            {initial ? 'Save' : 'Add'}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

/** A described device as a row of the plan's table: no price or stock, and, when it can be changed, ways to change or remove it. */
export function DeviceRow({ device, editable, onEdit, onRemove }: { device: PlanDevice; editable: boolean; onEdit: () => void; onRemove: () => void }) {
  const title = deviceTitle(device)
  return (
    <tr className="border-b border-line align-top last:border-0">
      <td className="px-2 py-2">
        <span className="font-medium">{title}</span>
        <div className="text-xs text-muted">{portSummary(device)}; your own, not a store product</div>
      </td>
      <td className="px-2 py-2 text-right text-muted">—</td>
      <td className="px-2 py-2 text-right tabular-nums">{device.count}</td>
      <td className="px-2 py-2 text-right text-muted">—</td>
      <td className="px-2 py-2 text-muted">—</td>
      {editable && (
        <td className="px-2 py-2 text-right whitespace-nowrap">
          <button type="button" className="mr-3 cursor-pointer text-sm text-muted underline underline-offset-2 hover:text-ink" aria-label={`Change ${title}`} onClick={onEdit}>
            Change
          </button>
          <button type="button" className="cursor-pointer text-sm text-muted underline underline-offset-2 hover:text-ink" aria-label={`Remove ${title} from the plan`} onClick={onRemove}>
            Remove
          </button>
        </td>
      )}
    </tr>
  )
}
