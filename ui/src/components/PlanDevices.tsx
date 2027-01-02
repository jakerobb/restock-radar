import { useRef, useState, type ReactNode } from 'react';
import {
  AREA_UNIT,
  cleanDevice,
  DEVICE_MEDIA,
  DEVICE_PRESETS,
  deviceSummary,
  deviceTitle,
  KIND_LABEL,
  MAX_BUDGET_W,
  MAX_COVERAGE,
  MAX_DEPTH_MM,
  MAX_DEVICE_COUNT,
  MAX_DEVICE_NAME,
  MAX_DEVICES,
  MAX_GROUP_PORTS,
  MAX_PORT_GROUPS,
  MAX_RACK_UNITS,
  maxPassedOn,
  MEDIA_LABEL,
  MEDIA_SPEEDS,
  newDeviceId,
  POE_CLASS_WATTS,
  speedLabel,
  type ApGear,
  type AreaMetric,
  type DeviceMedia,
  type DevicePoe,
  type EndDevice,
  type GearKind,
  type NetGear,
  type PlanDevice,
  type PortGroup,
  type RackGear,
} from '../lib/devices';
import { cn } from '../lib/cn';
import { POE_CLASSES } from '../lib/requirements';
import { Dialog } from './Dialog';
import { PlanRow, RowAction, RowOption } from './PlanRow';
import { Button } from './ui/Button';
import { Notice } from './ui/Notice';
import { Select } from './ui/Select';
import { TextInput } from './ui/TextInput';

const BLANK: Omit<EndDevice, 'id'> = { kind: 'device', name: '', media: 'rj45', speedMbps: 1000, poe: '', count: 1 };

interface FormProps<T extends PlanDevice> {
  /** What to change; absent to add one. */
  initial?: T;
  onSave: (d: PlanDevice) => void;
  /** Leaves without saving, for a form that has a button for it. */
  onCancel?: () => void;
  /** The plan holds no more, so nothing can be added. */
  full?: boolean;
}

/** Why a form can't add anything. */
const FullNotice = () => (
  <Notice tone="warn" className="mb-3 text-sm">
    A plan holds up to {MAX_DEVICES} devices, drops and pieces of third-party gear, and this one is full.
  </Notice>
);

/**
 * A form's buttons: one that saves, and one that doesn't if it can be left from here. In the Add dialog (`adding`), whose
 * content scrolls, they stay in sight at its foot.
 */
function FormButtons({ adding, disabled, onCancel }: { adding: boolean; disabled: boolean; onCancel?: () => void }) {
  return (
    <div className={cn('flex justify-end gap-2', adding && 'sticky -bottom-4 -mb-4 bg-surface py-3')}>
      {onCancel && (
        <Button type="button" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
      )}
      <Button type="submit" disabled={disabled}>
        {adding ? 'Add' : 'Save'}
      </Button>
    </div>
  );
}

/** Changes something described in the plan. What it is can't be changed, only its facts. */
export function EditDeviceDialog({
  device,
  areaMetric,
  onSave,
  onClose,
}: {
  device: PlanDevice;
  areaMetric: AreaMetric;
  onSave: (d: PlanDevice) => void;
  onClose: () => void;
}) {
  return device.kind === 'device' ? (
    <Dialog title="Change device" onClose={onClose}>
      <DeviceForm initial={device} onSave={onSave} onCancel={onClose} />
    </Dialog>
  ) : (
    <Dialog title={`Change ${KIND_LABEL[device.kind].toLowerCase()}`} size="wide" onClose={onClose}>
      <GearForm initial={device} areaMetric={areaMetric} onSave={onSave} onCancel={onClose} />
    </Dialog>
  );
}

/**
 * Adds a device or drop that isn't a store product to the plan, or changes one: what its port is (kind and speed), its PoE
 * if it takes any, and how many. A preset fills the fields in. Once one is added the form is ready for another like it:
 * only the name and how many start again.
 */
export function DeviceForm({ initial, onSave, onCancel, full = false }: FormProps<EndDevice>) {
  const nameRef = useRef<HTMLInputElement>(null);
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
    <>
      {full && <FullNotice />}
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
          if (!device || countBad || wattsBad || full) {
            return;
          }
          onSave(device);
          if (!initial) {
            set({ name: '' });
            setCount('1');
            nameRef.current?.focus();
          }
        }}
      >
        <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-3">
          <label className="flex flex-col gap-1 text-sm">
            Name <span className="sr-only">(optional)</span>
            <TextInput
              ref={nameRef}
              data-autofocus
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
        <FormButtons adding={!initial} disabled={!device || countBad || wattsBad || full} onCancel={onCancel} />
      </form>
    </>
  );
}

const isWhole = (s: string, lo: number, hi: number): boolean =>
  /^\d+$/.test(s.trim()) && Number(s) >= lo && Number(s) <= hi;
/** Blank, or a whole number from lo to hi. */
const isOptional = (s: string, lo: number, hi: number): boolean => s.trim() === '' || isWhole(s, lo, hi);
const optionalNum = (s: string): number | undefined => (s.trim() === '' ? undefined : Number(s));

const NEW_GROUP: PortGroup = { count: 8, media: 'rj45', speedMbps: 1000, poe: '' };
const BLANK_GEAR: Record<GearKind, Omit<NetGear, 'id'> | Omit<RackGear, 'id'> | Omit<ApGear, 'id'>> = {
  switch: {
    kind: 'switch',
    name: '',
    count: 1,
    ports: [NEW_GROUP, { count: 2, media: 'sfp+', speedMbps: 10000, poe: '' }],
    rackUnits: 1,
  },
  gateway: { kind: 'gateway', name: '', count: 1, ports: [{ ...NEW_GROUP, count: 4 }], rackUnits: 0 },
  rack: { kind: 'rack', name: '', count: 1, units: 12, posts: 4 },
  ap: { kind: 'ap', name: '', count: 1, speedMbps: 1000, poe: 'PoE+' },
};
const NAME_EXAMPLE: Record<GearKind, string> = {
  switch: 'MikroTik CRS326',
  gateway: 'OPNsense box',
  rack: 'Wall rack',
  ap: 'Omada EAP',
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
 * Adds a third-party switch, gateway, rack or access point to the plan, or changes one, with only what the checks and finders need: a
 * switch's or gateway's ports and PoE budget, what powers a switch, and its rack height, width and depth; a rack's height, width, posts
 * and depth; or an access point's port, PoE, place and coverage. A gateway is described by its LAN ports; the internet side isn't modelled.
 * Like DeviceForm, it is ready for another once one is added.
 */
export function GearForm({
  initial,
  areaMetric,
  onSave,
  onCancel,
  full = false,
}: FormProps<NetGear | RackGear | ApGear> & {
  /** The unit a new access point's coverage is given in. */ areaMetric: AreaMetric;
}) {
  const nameRef = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<GearKind>(initial?.kind ?? 'switch');
  const start = (k: GearKind) => (initial?.kind === k ? initial : BLANK_GEAR[k]);
  const net = (k: GearKind) => start(k) as Omit<NetGear, 'id'>;
  const rack = (k: GearKind) => start(k) as Omit<RackGear, 'id'>;
  const isNet = kind === 'switch' || kind === 'gateway';
  const [name, setName] = useState(initial?.name ?? '');
  const [count, setCount] = useState(String(initial?.count ?? 1));
  const [groups, setGroups] = useState(() =>
    (isNet ? net(kind) : (BLANK_GEAR.switch as Omit<NetGear, 'id'>)).ports.map((g) => ({
      ...g,
      count: String(g.count),
    })),
  );
  const [budget, setBudget] = useState(
    initial && 'budgetW' in initial && initial.budgetW !== undefined ? String(initial.budgetW) : '',
  );
  const [poeIn, setPoeIn] = useState<DevicePoe>((initial?.kind === 'switch' && initial.poeIn) || '');
  const [draw, setDraw] = useState(
    initial?.kind === 'switch' && initial.drawW !== undefined ? String(initial.drawW) : '',
  );
  const [rackUnits, setRackUnits] = useState(isNet ? net(kind).rackUnits : 1);
  const [units, setUnits] = useState(String(kind === 'rack' ? rack(kind).units : 12));
  const [widthIn, setWidthIn] = useState<10 | undefined>(initial?.kind === 'ap' ? undefined : initial?.widthIn);
  const [posts, setPosts] = useState<2 | 4>(kind === 'rack' ? rack(kind).posts : 4);
  const [depth, setDepth] = useState(
    initial && initial.kind !== 'ap' && initial.depthMm !== undefined ? String(initial.depthMm) : '',
  );
  const [ap, setAp] = useState(() => {
    const a = start('ap') as Omit<ApGear, 'id'>;
    return {
      speedMbps: a.speedMbps,
      poe: a.poe,
      watts: a.watts !== undefined ? String(a.watts) : '',
      outdoor: !!a.outdoor,
      coverage: a.coverage ? String(a.coverage.size) : '',
      // One that has a coverage keeps the unit it was given in.
      metric: a.coverage?.metric ?? areaMetric,
    };
  });
  const switchKind = (k: GearKind) => {
    setKind(k);
    if (k === 'switch' || k === 'gateway') {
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
  const apWatts = ap.poe ? optionalNum(ap.watts) : undefined;
  const bad = {
    apWatts:
      kind === 'ap' && ap.poe !== '' && apWatts !== undefined && !(apWatts > 0 && apWatts <= POE_CLASS_WATTS[ap.poe]),
    coverage: kind === 'ap' && !isOptional(ap.coverage, 1, MAX_COVERAGE),
    draw: drawBad,
    count: !isWhole(count, 1, MAX_DEVICE_COUNT),
    groups: isNet && groups.some((g) => !isWhole(g.count, 1, MAX_GROUP_PORTS)),
    budget: isNet && poe && !isOptional(budget, 1, maxBudget),
    units: kind === 'rack' && !isWhole(units, 1, MAX_RACK_UNITS),
    depth: kind !== 'ap' && !isOptional(depth, 1, MAX_DEPTH_MM),
  };
  const invalid = Object.values(bad).some(Boolean);
  const id = initial?.id ?? newDeviceId();
  const device = invalid
    ? null
    : cleanDevice(
        kind === 'rack'
          ? { kind, id, name, count: Number(count), units: Number(units), widthIn, posts, depthMm: optionalNum(depth) }
          : kind === 'ap'
            ? {
                kind,
                id,
                name,
                count: Number(count),
                speedMbps: ap.speedMbps,
                poe: ap.poe,
                watts: apWatts,
                outdoor: ap.outdoor,
                coverage: { size: optionalNum(ap.coverage), metric: ap.metric },
              }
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
  return (
    <>
      {full && <FullNotice />}
      <p className="hint mb-3">
        A switch, gateway, rack or access point that isn't from the UniFi store. Describe only what the checks need; it
        has no price and isn't in the store cart.
      </p>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!device || full) {
            return;
          }
          onSave(device);
          if (!initial) {
            setName('');
            setCount('1');
            nameRef.current?.focus();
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
              <option value="ap">Access point</option>
            </Select>
          </label>
        )}
        <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-3">
          <label className="flex flex-col gap-1 text-sm">
            Name <span className="sr-only">(optional)</span>
            <TextInput
              ref={nameRef}
              data-autofocus
              maxLength={MAX_DEVICE_NAME}
              placeholder={NAME_EXAMPLE[kind]}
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
        {isNet && (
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
        {kind === 'ap' && (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <label className="flex flex-col gap-1 text-sm">
                Port speed
                <Select value={ap.speedMbps} onChange={(e) => setAp({ ...ap, speedMbps: Number(e.target.value) })}>
                  {MEDIA_SPEEDS.rj45.map((s) => (
                    <option key={s} value={s}>
                      {speedLabel(s)}
                    </option>
                  ))}
                </Select>
              </label>
              <label className="flex flex-col gap-1 text-sm">
                Powered by
                <Select value={ap.poe} onChange={(e) => setAp({ ...ap, poe: e.target.value as DevicePoe })}>
                  <option value="">Mains</option>
                  {POE_CLASSES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </Select>
              </label>
              {ap.poe && (
                <label className="flex flex-col gap-1 text-sm">
                  Draw, watts
                  <TextInput
                    type="number"
                    inputMode="decimal"
                    min={0.1}
                    max={POE_CLASS_WATTS[ap.poe]}
                    step={0.1}
                    placeholder={`up to ${POE_CLASS_WATTS[ap.poe]}`}
                    value={ap.watts}
                    onChange={(e) => setAp({ ...ap, watts: e.target.value })}
                    aria-invalid={bad.apWatts}
                    aria-describedby={bad.apWatts ? 'gear-ap-watts-bad' : undefined}
                  />
                </label>
              )}
              <label className="flex flex-col gap-1 text-sm">
                Where it goes
                <Select
                  value={ap.outdoor ? 'outdoor' : 'indoor'}
                  onChange={(e) => setAp({ ...ap, outdoor: e.target.value === 'outdoor' })}
                >
                  <option value="indoor">Indoors</option>
                  <option value="outdoor">Outdoors</option>
                </Select>
              </label>
              <label className="flex flex-col gap-1 text-sm">
                One covers, {AREA_UNIT[ap.metric]}
                <TextInput
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={MAX_COVERAGE}
                  placeholder="not known"
                  value={ap.coverage}
                  onChange={(e) => setAp({ ...ap, coverage: e.target.value })}
                  aria-invalid={bad.coverage}
                />
              </label>
            </div>
            {ap.poe && bad.apWatts && (
              <p id="gear-ap-watts-bad" role="alert" className="text-sm text-bad">
                A {ap.poe} access point draws at most {POE_CLASS_WATTS[ap.poe]} W.
              </p>
            )}
            <p className="hint">
              What one covers counts toward the area on the “Access points” tab. Leave it blank if you don't know.
            </p>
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
        <FormButtons adding={!initial} disabled={!device || full} onCancel={onCancel} />
      </form>
    </>
  );
}

/** A described device as a row of the plan's table: no price or stock, and, when it can be changed, ways to change or remove it. */
export function DeviceRow({
  device,
  editable,
  open,
  onToggle,
  onEdit,
  onRemove,
  plugsInto,
}: {
  device: PlanDevice;
  editable: boolean;
  /** Whether its options are shown. */ open: boolean;
  onToggle: () => void;
  onEdit: () => void;
  onRemove: () => void;
  /** What it plugs into, by name, and the choice of it. */ plugsInto?: { name: string | null; field: ReactNode };
}) {
  const title = deviceTitle(device);
  const kind = device.kind === 'device' ? '' : `Third-party ${KIND_LABEL[device.kind].toLowerCase()}: `;
  const none = <span className="text-muted">—</span>;
  return (
    <PlanRow
      name={title}
      open={open}
      onToggle={onToggle}
      title={<span className="font-medium">{title}</span>}
      summary={[
        `${kind}${deviceSummary(device)}; your own, not a store product`,
        ...(plugsInto?.name ? [`plugs into ${plugsInto.name}`] : []),
      ]}
      each={none}
      qty={<span className="tabular-nums">{device.count}</span>}
      total={none}
      stock={none}
      options={plugsInto?.field && <RowOption label="Plugs into">{plugsInto.field}</RowOption>}
      actions={
        editable ? (
          <>
            <RowAction label={`Change ${title}`} onClick={onEdit}>
              Change
            </RowAction>
            <RowAction label={`Remove ${title} from the plan`} onClick={onRemove}>
              Remove
            </RowAction>
          </>
        ) : undefined
      }
    />
  );
}
