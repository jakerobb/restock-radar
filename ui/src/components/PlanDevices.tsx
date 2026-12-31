import { useState } from 'react';
import {
  cleanDevice,
  DEVICE_MEDIA,
  DEVICE_PRESETS,
  deviceSummary,
  deviceTitle,
  KIND_LABEL,
  MAX_BUDGET_W,
  MAX_DEPTH_MM,
  MAX_DEVICE_COUNT,
  MAX_DEVICE_NAME,
  MAX_GROUP_PORTS,
  MAX_PORT_GROUPS,
  MAX_RACK_UNITS,
  maxPassedOn,
  MEDIA_LABEL,
  MEDIA_SPEEDS,
  newDeviceId,
  POE_CLASS_WATTS,
  speedLabel,
  type DeviceMedia,
  type DevicePoe,
  type EndDevice,
  type GearKind,
  type NetGear,
  type PlanDevice,
  type PortGroup,
  type RackGear,
} from '../lib/devices';
import { POE_CLASSES } from '../lib/requirements';
import { Dialog } from './Dialog';
import { Button } from './ui/Button';
import { Select } from './ui/Select';
import { TextInput } from './ui/TextInput';

const BLANK: Omit<EndDevice, 'id'> = { kind: 'device', name: '', media: 'rj45', speedMbps: 1000, poe: '', count: 1 };

/**
 * Adds a device or drop that isn't a store product to the plan, or changes one: what its port is (kind and speed), its PoE
 * if it takes any, and how many. A preset fills the fields in.
 */
export function DeviceDialog({
  initial,
  onSave,
  onClose,
}: {
  /** The device to change; absent to add one. */ initial?: EndDevice;
  onSave: (d: PlanDevice) => void;
  onClose: () => void;
}) {
  const [form, setForm] = useState<Omit<EndDevice, 'id'>>(initial ?? BLANK);
  const [count, setCount] = useState(String((initial ?? BLANK).count));
  const [watts, setWatts] = useState(initial?.watts !== undefined ? String(initial.watts) : '');
  const set = (patch: Partial<Omit<EndDevice, 'id'>>) => setForm((f) => ({ ...f, ...patch }));
  const speeds = MEDIA_SPEEDS[form.media];
  const max = form.poe ? POE_CLASS_WATTS[form.poe] : 0;
  const wattsNum = watts.trim() === '' ? undefined : Number(watts);
  const wattsBad = form.poe !== '' && wattsNum !== undefined && !(wattsNum > 0 && wattsNum <= max);
  const countNum = Number(count);
  const countBad = !Number.isInteger(countNum) || countNum < 1 || countNum > MAX_DEVICE_COUNT;
  const device = cleanDevice({
    ...form,
    id: initial?.id ?? newDeviceId(),
    count: countNum,
    ...(form.poe && wattsNum !== undefined ? { watts: wattsNum } : {}),
  });
  return (
    <Dialog title={initial ? 'Change device' : 'Add a device or drop'} onClose={onClose}>
      <p className="hint mb-3">
        Something that needs a port but isn't bought from the store: a desktop, a TV, a NAS, wall drops to rooms. It
        counts towards the plan's ports and PoE, and has no price.
      </p>
      {!initial && (
        <div className="mb-3 flex flex-wrap gap-1.5" aria-label="Presets">
          {DEVICE_PRESETS.map((p) => (
            <button
              key={p.label}
              type="button"
              className="cursor-pointer rounded-full border border-line px-2.5 py-0.5 text-xs hover:border-accent"
              onClick={() => {
                setForm((f) => ({ ...p.device, count: f.count }));
                setWatts('');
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
          e.preventDefault();
          if (device && !countBad && !wattsBad) {
            onSave(device);
          }
        }}
      >
        <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-3">
          <label className="flex flex-col gap-1 text-sm">
            Name <span className="sr-only">(optional)</span>
            <TextInput
              data-autofocus
              autoFocus
              maxLength={MAX_DEVICE_NAME}
              placeholder="Office drops"
              value={form.name}
              onChange={(e) => set({ name: e.target.value })}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            How many
            <TextInput
              type="number"
              inputMode="numeric"
              min={1}
              max={MAX_DEVICE_COUNT}
              value={count}
              onChange={(e) => setCount(e.target.value)}
              aria-invalid={countBad}
            />
          </label>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1 text-sm">
            Port
            <Select
              value={form.media}
              onChange={(e) => {
                const media = e.target.value as DeviceMedia;
                const options = MEDIA_SPEEDS[media];
                set({
                  media,
                  speedMbps: options.includes(form.speedMbps)
                    ? form.speedMbps
                    : options.includes(1000)
                      ? 1000
                      : options[0]!,
                  ...(media !== 'rj45' ? { poe: '' } : {}),
                });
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
            <Select
              value={form.speedMbps}
              disabled={speeds.length < 2}
              onChange={(e) => set({ speedMbps: Number(e.target.value) })}
            >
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
                <TextInput
                  type="number"
                  inputMode="decimal"
                  min={0.1}
                  max={max}
                  step={0.1}
                  placeholder={`up to ${max}`}
                  value={watts}
                  onChange={(e) => setWatts(e.target.value)}
                  aria-invalid={wattsBad}
                  aria-describedby={wattsBad ? 'device-watts-bad' : undefined}
                />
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
  );
}

const isWhole = (s: string, lo: number, hi: number): boolean =>
  /^\d+$/.test(s.trim()) && Number(s) >= lo && Number(s) <= hi;
/** Blank, or a whole number from lo to hi. */
const isOptional = (s: string, lo: number, hi: number): boolean => s.trim() === '' || isWhole(s, lo, hi);
const optionalNum = (s: string): number | undefined => (s.trim() === '' ? undefined : Number(s));

const NEW_GROUP: PortGroup = { count: 8, media: 'rj45', speedMbps: 1000, poe: '' };
const BLANK_GEAR: Record<GearKind, Omit<NetGear, 'id'> | Omit<RackGear, 'id'>> = {
  switch: {
    kind: 'switch',
    name: '',
    count: 1,
    ports: [NEW_GROUP, { count: 2, media: 'sfp+', speedMbps: 10000, poe: '' }],
    rackUnits: 1,
  },
  gateway: { kind: 'gateway', name: '', count: 1, ports: [{ ...NEW_GROUP, count: 4 }], rackUnits: 0 },
  rack: { kind: 'rack', name: '', count: 1, units: 12, posts: 4 },
};

/** One run of alike ports in the gear form: how many, their kind and speed, and the PoE they give out. */
function GroupRow({
  group,
  n,
  onChange,
  onRemove,
}: {
  group: { count: string } & Omit<PortGroup, 'count'>;
  n: number;
  onChange: (g: Partial<{ count: string } & Omit<PortGroup, 'count'>>) => void;
  onRemove?: () => void;
}) {
  const speeds = MEDIA_SPEEDS[group.media];
  return (
    // Two fields to a row on a phone, where a line keeps one run of ports apart from the next; all in one row when there is room.
    <fieldset
      className="grid grid-cols-2 items-end gap-2 border-b border-line pb-3 sm:grid-cols-[4.5rem_1fr_1fr_1fr_auto] sm:border-0 sm:pb-0"
      aria-label={`Ports ${n}`}
    >
      <label className="flex flex-col gap-1 text-xs">
        Ports
        <TextInput
          type="number"
          inputMode="numeric"
          min={1}
          max={MAX_GROUP_PORTS}
          value={group.count}
          onChange={(e) => onChange({ count: e.target.value })}
          aria-invalid={!isWhole(group.count, 1, MAX_GROUP_PORTS)}
        />
      </label>
      <label className="flex flex-col gap-1 text-xs">
        Kind
        <Select
          value={group.media}
          onChange={(e) => {
            const media = e.target.value as DeviceMedia;
            const options = MEDIA_SPEEDS[media];
            onChange({
              media,
              speedMbps: options.includes(group.speedMbps)
                ? group.speedMbps
                : options.includes(1000)
                  ? 1000
                  : options[0]!,
              ...(media !== 'rj45' ? { poe: '' } : {}),
            });
          }}
        >
          {DEVICE_MEDIA.map((m) => (
            <option key={m} value={m}>
              {MEDIA_LABEL[m]}
            </option>
          ))}
        </Select>
      </label>
      <label className="flex flex-col gap-1 text-xs">
        Speed
        <Select
          value={group.speedMbps}
          disabled={speeds.length < 2}
          onChange={(e) => onChange({ speedMbps: Number(e.target.value) })}
        >
          {speeds.map((s) => (
            <option key={s} value={s}>
              {speedLabel(s)}
            </option>
          ))}
        </Select>
      </label>
      <label className="flex flex-col gap-1 text-xs">
        PoE out
        <Select
          value={group.poe}
          disabled={group.media !== 'rj45'}
          onChange={(e) => onChange({ poe: e.target.value as DevicePoe })}
        >
          <option value="">None</option>
          {POE_CLASSES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </Select>
      </label>
      {onRemove && (
        <button
          type="button"
          className="col-span-2 cursor-pointer justify-self-end sm:col-span-1 sm:mb-2 text-sm text-muted underline underline-offset-2 hover:text-ink"
          aria-label={`Remove ports ${n}`}
          onClick={onRemove}
        >
          Remove
        </button>
      )}
    </fieldset>
  );
}

/** The width of rack that a rack is, or that equipment goes in. */
function WidthField({ widthIn, onChange }: { widthIn: 10 | undefined; onChange: (w: 10 | undefined) => void }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      Rack width
      <Select value={widthIn ?? 19} onChange={(e) => onChange(Number(e.target.value) === 10 ? 10 : undefined)}>
        <option value={19}>19-inch</option>
        <option value={10}>10-inch</option>
      </Select>
    </label>
  );
}

/**
 * Adds a third-party switch, gateway or rack to the plan, or changes one, with only what the checks need: a switch's or gateway's
 * ports and PoE budget, what powers a switch, and its rack height, width and depth, or a rack's height, width, posts and depth. A gateway is described by its LAN
 * ports; the internet side isn't modelled.
 */
export function GearDialog({
  initial,
  onSave,
  onClose,
}: {
  /** The equipment to change; absent to add some. */ initial?: NetGear | RackGear;
  onSave: (d: PlanDevice) => void;
  onClose: () => void;
}) {
  const [kind, setKind] = useState<GearKind>(initial?.kind ?? 'switch');
  const start = (k: GearKind) => (initial?.kind === k ? initial : BLANK_GEAR[k]);
  const net = (k: GearKind) => start(k) as Omit<NetGear, 'id'>;
  const rack = (k: GearKind) => start(k) as Omit<RackGear, 'id'>;
  const [name, setName] = useState(initial?.name ?? '');
  const [count, setCount] = useState(String(initial?.count ?? 1));
  const [groups, setGroups] = useState(() =>
    (kind === 'rack' ? (BLANK_GEAR.switch as Omit<NetGear, 'id'>) : net(kind)).ports.map((g) => ({
      ...g,
      count: String(g.count),
    })),
  );
  const [budget, setBudget] = useState(
    initial?.kind !== 'rack' && initial?.budgetW !== undefined ? String(initial.budgetW) : '',
  );
  const [poeIn, setPoeIn] = useState<DevicePoe>((initial?.kind === 'switch' && initial.poeIn) || '');
  const [draw, setDraw] = useState(
    initial?.kind === 'switch' && initial.drawW !== undefined ? String(initial.drawW) : '',
  );
  const [rackUnits, setRackUnits] = useState(kind === 'rack' ? 1 : net(kind).rackUnits);
  const [units, setUnits] = useState(String(kind === 'rack' ? rack(kind).units : 12));
  const [widthIn, setWidthIn] = useState<10 | undefined>(initial?.widthIn);
  const [posts, setPosts] = useState<2 | 4>(kind === 'rack' ? rack(kind).posts : 4);
  const [depth, setDepth] = useState(initial?.depthMm !== undefined ? String(initial.depthMm) : '');
  const switchKind = (k: GearKind) => {
    setKind(k);
    if (k !== 'rack') {
      setGroups(net(k).ports.map((g) => ({ ...g, count: String(g.count) })));
      setRackUnits(net(k).rackUnits);
    }
  };
  const poe = groups.some((g) => g.poe);
  // Only a switch is asked, and only one with a copper port to take the power on.
  const canTakePoe = kind === 'switch' && groups.some((g) => g.media === 'rj45');
  const input = canTakePoe ? poeIn : '';
  const drawNum = optionalNum(draw);
  const drawBad = input !== '' && drawNum !== undefined && !(drawNum > 0 && drawNum <= POE_CLASS_WATTS[input]);
  // What it passes on comes out of what its class allows.
  const maxBudget = input ? Math.max(0, maxPassedOn(input, drawBad ? 0 : drawNum)) : MAX_BUDGET_W;
  const bad = {
    draw: drawBad,
    count: !isWhole(count, 1, MAX_DEVICE_COUNT),
    groups: kind !== 'rack' && groups.some((g) => !isWhole(g.count, 1, MAX_GROUP_PORTS)),
    budget: kind !== 'rack' && poe && !isOptional(budget, 1, maxBudget),
    units: kind === 'rack' && !isWhole(units, 1, MAX_RACK_UNITS),
    depth: !isOptional(depth, 1, MAX_DEPTH_MM),
  };
  const invalid = Object.values(bad).some(Boolean);
  const id = initial?.id ?? newDeviceId();
  const device = invalid
    ? null
    : cleanDevice(
        kind === 'rack'
          ? { kind, id, name, count: Number(count), units: Number(units), widthIn, posts, depthMm: optionalNum(depth) }
          : {
              kind,
              id,
              name,
              count: Number(count),
              ports: groups.map((g) => ({ ...g, count: Number(g.count) })),
              budgetW: optionalNum(budget),
              ...(input ? { poeIn: input, drawW: drawNum } : {}),
              rackUnits,
              widthIn,
              depthMm: optionalNum(depth),
            },
      );
  const title = initial ? `Change ${KIND_LABEL[initial.kind].toLowerCase()}` : 'Add third-party gear';
  return (
    <Dialog title={title} size="wide" onClose={onClose}>
      <p className="hint mb-3">
        A switch, gateway or rack that isn't from the UniFi store. Describe only what the checks need; it has no price
        and isn't in the store cart.
      </p>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (device) {
            onSave(device);
          }
        }}
      >
        {!initial && (
          <label className="flex flex-col gap-1 text-sm">
            What it is
            <Select value={kind} onChange={(e) => switchKind(e.target.value as GearKind)}>
              <option value="switch">Switch</option>
              <option value="gateway">Gateway (router)</option>
              <option value="rack">Rack</option>
            </Select>
          </label>
        )}
        <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-3">
          <label className="flex flex-col gap-1 text-sm">
            Name <span className="sr-only">(optional)</span>
            <TextInput
              data-autofocus
              autoFocus
              maxLength={MAX_DEVICE_NAME}
              placeholder={kind === 'switch' ? 'MikroTik CRS326' : kind === 'gateway' ? 'OPNsense box' : 'Wall rack'}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            How many
            <TextInput
              type="number"
              inputMode="numeric"
              min={1}
              max={MAX_DEVICE_COUNT}
              value={count}
              onChange={(e) => setCount(e.target.value)}
              aria-invalid={bad.count}
            />
          </label>
        </div>
        {kind !== 'rack' && (
          <>
            <div className="flex flex-col gap-2">
              <span className="text-sm">{kind === 'gateway' ? "LAN ports (the WAN side isn't counted)" : 'Ports'}</span>
              {groups.map((g, i) => (
                <GroupRow
                  key={i}
                  n={i + 1}
                  group={g}
                  onChange={(patch) => setGroups((gs) => gs.map((x, j) => (j === i ? { ...x, ...patch } : x)))}
                  onRemove={groups.length > 1 ? () => setGroups((gs) => gs.filter((_, j) => j !== i)) : undefined}
                />
              ))}
              {groups.length < MAX_PORT_GROUPS && (
                <button
                  type="button"
                  className="self-start cursor-pointer text-sm underline underline-offset-2"
                  onClick={() => setGroups((gs) => [...gs, { ...NEW_GROUP, count: String(NEW_GROUP.count) }])}
                >
                  Add more ports
                </button>
              )}
            </div>
            {canTakePoe && (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <label className="flex flex-col gap-1 text-sm">
                  Powered by
                  <Select value={poeIn} onChange={(e) => setPoeIn(e.target.value as DevicePoe)}>
                    <option value="">Mains</option>
                    {POE_CLASSES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </Select>
                </label>
                {input && (
                  <label className="flex flex-col gap-1 text-sm">
                    Own draw, watts
                    <TextInput
                      type="number"
                      inputMode="decimal"
                      min={0.1}
                      max={POE_CLASS_WATTS[input]}
                      step={0.1}
                      placeholder="not known"
                      value={draw}
                      onChange={(e) => setDraw(e.target.value)}
                      aria-invalid={bad.draw}
                      aria-describedby={bad.draw ? 'gear-draw-bad' : undefined}
                    />
                  </label>
                )}
              </div>
            )}
            {input && (
              <p className="hint">
                It takes its power on one of its RJ45 ports, which no device can then use. Leave its draw blank to count
                the {POE_CLASS_WATTS[input]} W that {input} allows.
              </p>
            )}
            {input && bad.draw && (
              <p id="gear-draw-bad" role="alert" className="text-sm text-bad">
                A {input} switch draws at most {POE_CLASS_WATTS[input]} W.
              </p>
            )}
            {input && bad.budget && (
              <p id="gear-budget-bad" role="alert" className="text-sm text-bad">
                {maxBudget > 0
                  ? `On ${input} it can pass on at most ${maxBudget} W.`
                  : `On ${input}, its own draw leaves nothing to pass on.`}
              </p>
            )}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {poe && (
                <label className="flex flex-col gap-1 text-sm">
                  PoE budget, watts
                  <TextInput
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={maxBudget}
                    placeholder="not known"
                    value={budget}
                    onChange={(e) => setBudget(e.target.value)}
                    aria-invalid={bad.budget}
                    aria-describedby={bad.budget && input ? 'gear-budget-bad' : undefined}
                  />
                </label>
              )}
              {/* Its options are the longest here, and don't fit in one column until the dialog is at its full width. */}
              <label className="col-span-2 flex flex-col gap-1 text-sm md:col-span-1">
                Mounting
                <Select value={rackUnits} onChange={(e) => setRackUnits(Number(e.target.value))}>
                  <option value={0}>Desktop or shelf</option>
                  {[1, 2, 3, 4].map((u) => (
                    <option key={u} value={u}>
                      {u}U rack-mount
                    </option>
                  ))}
                </Select>
              </label>
              {rackUnits > 0 && <WidthField widthIn={widthIn} onChange={setWidthIn} />}
              {rackUnits > 0 && (
                <label className="flex flex-col gap-1 text-sm">
                  Depth, mm
                  <TextInput
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={MAX_DEPTH_MM}
                    placeholder="not known"
                    value={depth}
                    onChange={(e) => setDepth(e.target.value)}
                    aria-invalid={bad.depth}
                  />
                </label>
              )}
            </div>
          </>
        )}
        {kind === 'rack' && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <label className="flex flex-col gap-1 text-sm">
              Height, U
              <TextInput
                type="number"
                inputMode="numeric"
                min={1}
                max={MAX_RACK_UNITS}
                value={units}
                onChange={(e) => setUnits(e.target.value)}
                aria-invalid={bad.units}
              />
            </label>
            <WidthField widthIn={widthIn} onChange={setWidthIn} />
            <label className="flex flex-col gap-1 text-sm">
              Posts
              <Select value={posts} onChange={(e) => setPosts(Number(e.target.value) === 2 ? 2 : 4)}>
                <option value={4}>4-post</option>
                <option value={2}>2-post</option>
              </Select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              Mounting depth, mm
              <TextInput
                type="number"
                inputMode="numeric"
                min={1}
                max={MAX_DEPTH_MM}
                placeholder="not known"
                value={depth}
                onChange={(e) => setDepth(e.target.value)}
                aria-invalid={bad.depth}
              />
            </label>
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!device}>
            {initial ? 'Save' : 'Add'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** A described device as a row of the plan's table: no price or stock, and, when it can be changed, ways to change or remove it. */
export function DeviceRow({
  device,
  editable,
  onEdit,
  onRemove,
  plugsInto,
}: {
  device: PlanDevice;
  editable: boolean;
  /** Where it says, or lets be chosen, what the device plugs into. */
  plugsInto?: React.ReactNode;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const title = deviceTitle(device);
  return (
    <tr className="border-b border-line align-top last:border-0">
      <td>
        <span className="font-medium">{title}</span>
        <div className="text-xs text-muted">
          {device.kind === 'device' ? '' : `Third-party ${KIND_LABEL[device.kind].toLowerCase()}: `}
          {deviceSummary(device)}; your own, not a store product
        </div>
        {plugsInto}
      </td>
      <td className="text-right text-muted">—</td>
      <td className="num">{device.count}</td>
      <td className="text-right text-muted">—</td>
      <td className="text-muted">—</td>
      {editable && (
        <td className="text-right whitespace-nowrap">
          <button
            type="button"
            className="mr-3 cursor-pointer text-sm text-muted underline underline-offset-2 hover:text-ink"
            aria-label={`Change ${title}`}
            onClick={onEdit}
          >
            Change
          </button>
          <button
            type="button"
            className="cursor-pointer text-sm text-muted underline underline-offset-2 hover:text-ink"
            aria-label={`Remove ${title} from the plan`}
            onClick={onRemove}
          >
            Remove
          </button>
        </td>
      )}
    </tr>
  );
}
