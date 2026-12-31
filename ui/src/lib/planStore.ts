import {
  cleanIspMbps,
  cleanIspPort,
  cleanKeepDays,
  cleanName,
  DEFAULT_PLAN_NAME,
  MAX_NAME,
  parsePlan,
  serializeLine,
  type PlanLine,
} from './plan';
import { parseDevices, type PlanDevice } from './devices';
import type { IspPort } from './ispPort';
import { movePlugs, parsePlugs, prunePlugs, type Plugs } from './plugs';
import type { Powering } from './powering';
import { HOSTED_ROLES, type Hosting } from './roles';

const KEY = 'restock-radar.plans';

/** More plans than anyone keeps; a bound so the list stays a list. */
export const MAX_PLANS = 20;

/** A plan, with its name, how its controllers run and its switches are powered, and the devices described in it that aren't store products. */
export interface NamedPlan {
  id: string;
  name: string;
  lines: PlanLine[];
  hosting: Hosting;
  powering: Powering;
  devices: PlanDevice[];
  /** How many days of footage its NVRs are to keep; absent when there is no target. */
  keepDays?: number;
  /** The speed of its internet connection, in Mbps; absent when it isn't given. */
  ispMbps?: number;
  /** The kind of port its internet connection comes in on; absent when it isn't given. */
  ispPort?: IspPort;
  /** What its devices are said to plug into, by line key; only for what the plan holds. */
  plugs: Plugs;
}

interface State {
  plans: NamedPlan[];
  /** The id of the plan being edited. */
  active: string;
}

let state: State | undefined;
const listeners = new Set<() => void>();

const newId = (): string => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

const blank = (name = DEFAULT_PLAN_NAME): NamedPlan => ({
  id: newId(),
  name,
  lines: [],
  hosting: {},
  powering: {},
  devices: [],
  plugs: {},
});

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** Whether a plan other than `exceptId` already has this name (capitals don't tell names apart). */
export const nameTaken = (plans: NamedPlan[], name: string, exceptId?: string): boolean =>
  plans.some((p) => p.id !== exceptId && same(p.name, cleanName(name)));

/** The name, or, when a plan has it, the name with " (2)", " (3)"... after it, cut to fit MAX_NAME. */
export function uniqueName(plans: NamedPlan[], name: string, exceptId?: string): string {
  const base = cleanName(name) || DEFAULT_PLAN_NAME;
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? '' : ` (${n})`;
    const candidate = (
      Array.from(base)
        .slice(0, MAX_NAME - suffix.length)
        .join('')
        .trim() + suffix
    ).trim();
    if (!nameTaken(plans, candidate, exceptId)) {
      return candidate;
    }
  }
}

function parseHosting(raw: unknown): Hosting {
  const out: Hosting = {};
  if (raw && typeof raw === 'object') {
    for (const role of HOSTED_ROLES) {
      if ((raw as Record<string, unknown>)[role] === 'self') {
        out[role] = 'self';
      }
    }
  }
  return out;
}

function parsePowering(raw: unknown): Powering {
  const out: Powering = {};
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 0xffff) {
        out[k] = v;
      }
    }
  }
  return out;
}

function parsePlans(raw: unknown): State | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const { plans, active } = raw as { plans?: unknown; active?: unknown };
  if (!Array.isArray(plans)) {
    return null;
  }
  const out: NamedPlan[] = [];
  const ids = new Set<string>();
  for (const p of plans as Record<string, unknown>[]) {
    if (!p || typeof p !== 'object' || typeof p.id !== 'string' || p.id === '' || ids.has(p.id)) {
      continue;
    }
    ids.add(p.id);
    const lines = parsePlan(p.lines);
    const devices = parseDevices(p.devices);
    out.push({
      id: p.id,
      name: uniqueName(out, cleanName(p.name) || DEFAULT_PLAN_NAME),
      lines,
      hosting: parseHosting(p.hosting),
      powering: parsePowering(p.powering),
      devices,
      keepDays: cleanKeepDays(p.keepDays),
      ispMbps: cleanIspMbps(p.ispMbps),
      ispPort: cleanIspPort(p.ispPort),
      plugs: prunePlugs(parsePlugs(p.plugs), lines, devices),
    });
    if (out.length >= MAX_PLANS) {
      break;
    }
  }
  const first = out[0];
  if (!first) {
    return null;
  }
  return { plans: out, active: out.some((p) => p.id === active) ? (active as string) : first.id };
}

function load(): State {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? parsePlans(JSON.parse(raw)) : null;
    if (parsed) {
      return parsed;
    }
  } catch {
    // No storage (a private window, blocked site data) or a damaged value: start with an empty plan.
  }
  const first = blank();
  return { plans: [first], active: first.id };
}

const read = (): State => (state ??= load());

const activePlan = (s: State): NamedPlan => s.plans.find((p) => p.id === s.active) ?? s.plans[0]!;

/** Replaces the state. It is kept in memory even when the browser won't store it. */
function commit(next: State): void {
  state = next;
  try {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        active: next.active,
        plans: next.plans.map((p) => ({
          id: p.id,
          name: p.name,
          lines: p.lines.map(serializeLine),
          hosting: p.hosting,
          powering: p.powering,
          ...(p.devices.length > 0 ? { devices: p.devices } : {}),
          ...(p.keepDays !== undefined ? { keepDays: p.keepDays } : {}),
          ...(p.ispMbps !== undefined ? { ispMbps: p.ispMbps } : {}),
          ...(p.ispPort !== undefined ? { ispPort: p.ispPort } : {}),
          ...(Object.keys(p.plugs).length > 0 ? { plugs: p.plugs } : {}),
        })),
      }),
    );
  } catch {
    // The plans last until the tab closes.
  }
  listeners.forEach((l) => l());
}

function updateActive(
  change: Partial<
    Pick<
      NamedPlan,
      'name' | 'lines' | 'hosting' | 'powering' | 'devices' | 'keepDays' | 'ispMbps' | 'ispPort' | 'plugs'
    >
  >,
): void {
  const s = read();
  const changed = (p: NamedPlan): NamedPlan => {
    const next = { ...p, ...change };
    // A row or a switch that has left the plan takes the choices with it.
    return { ...next, plugs: prunePlugs(next.plugs, next.lines, next.devices) };
  };
  commit({ ...s, plans: s.plans.map((p) => (p.id === s.active ? changed(p) : p)) });
}

/** The plan being edited: its lines. The same array is returned until it changes, as useSyncExternalStore needs. */
export const getPlan = (): PlanLine[] => activePlan(read()).lines;

export const setPlan = (next: PlanLine[]): void => updateActive({ lines: next });

/** Sets the lines where some (`from`, by key) gave way to others: their choices of what plugs into what go to `to` (see movePlugs). */
export const setPlanMoving = (next: PlanLine[], from: string[], to: { row?: string; host?: string }): void =>
  updateActive({ lines: next, plugs: movePlugs(getPlugs(), from, to) });

/** What the plan's devices are said to plug into, by line key. The same object is returned until it changes. */
export const getPlugs = (): Plugs => activePlan(read()).plugs;

export const setPlugs = (next: Plugs): void => updateActive({ plugs: next });

/** The controllers the plan runs elsewhere (self-hosted). The same object is returned until it changes. */
export const getHosting = (): Hosting => activePlan(read()).hosting;

export const setHosting = (next: Hosting): void => updateActive({ hosting: next });

/** How the plan's switches are powered, by line key. The same object is returned until it changes. */
export const getPowering = (): Powering => activePlan(read()).powering;

export const setPowering = (next: Powering): void => updateActive({ powering: next });

/** The devices described in the plan (not store products). The same array is returned until it changes. */
export const getDevices = (): PlanDevice[] => activePlan(read()).devices;

export const setDevices = (next: PlanDevice[]): void => updateActive({ devices: next });

/** How many days of footage the plan's NVRs are to keep; undefined when there is no target. */
export const getKeepDays = (): number | undefined => activePlan(read()).keepDays;

export const setKeepDays = (next: number | undefined): void => updateActive({ keepDays: next });

/** The speed of the plan's internet connection, in Mbps; undefined when it isn't given. */
export const getIspMbps = (): number | undefined => activePlan(read()).ispMbps;

export const setIspMbps = (next: number | undefined): void => updateActive({ ispMbps: next });

/** The kind of port the plan's internet connection comes in on; undefined when it isn't given. */
export const getIspPort = (): IspPort | undefined => activePlan(read()).ispPort;

export const setIspPort = (next: IspPort | undefined): void => updateActive({ ispPort: next });

/** The name of the plan being edited. */
export const getPlanName = (): string => activePlan(read()).name;

/** Renames the plan being edited. A blank name, or one another plan has, leaves it as it was and says so (false). */
export function renamePlan(name: string): boolean {
  const clean = cleanName(name);
  if (!clean || nameTaken(read().plans, clean, read().active)) {
    return false;
  }
  updateActive({ name: clean });
  return true;
}

/** All the plans. The same array is returned until one changes. */
export const getPlans = (): NamedPlan[] => read().plans;

export const getActiveId = (): string => read().active;

/** Switches to another plan, by id. */
export function selectPlan(id: string): void {
  const s = read();
  if (id !== s.active && s.plans.some((p) => p.id === id)) {
    commit({ ...s, active: id });
  }
}

/** Adds a plan and switches to it; null when there are already as many as there can be, or another has the name. */
export function createPlan(
  name: string,
  lines: PlanLine[] = [],
  hosting: Hosting = {},
  powering: Powering = {},
  devices: PlanDevice[] = [],
  keepDays?: number,
  ispMbps?: number,
  ispPort?: IspPort,
  plugs: Plugs = {},
): string | null {
  const s = read();
  const clean = cleanName(name) || DEFAULT_PLAN_NAME;
  if (s.plans.length >= MAX_PLANS || nameTaken(s.plans, clean)) {
    return null;
  }
  const plan: NamedPlan = {
    ...blank(clean),
    lines,
    hosting,
    powering,
    devices,
    keepDays,
    ispMbps,
    ispPort,
    plugs: prunePlugs(plugs, lines, devices),
  };
  commit({ plans: [...s.plans, plan], active: plan.id });
  return plan.id;
}

/** Removes the plan being edited and moves to the one before it; the last one left is emptied instead, since there is always a plan. */
export function deletePlan(): void {
  const s = read();
  if (s.plans.length <= 1) {
    updateActive({
      lines: [],
      hosting: {},
      powering: {},
      devices: [],
      keepDays: undefined,
      ispMbps: undefined,
      ispPort: undefined,
      plugs: {},
      name: DEFAULT_PLAN_NAME,
    });
    return;
  }
  const at = s.plans.findIndex((p) => p.id === s.active);
  const plans = s.plans.filter((p) => p.id !== s.active);
  commit({ plans, active: plans[Math.max(0, at - 1)]!.id });
}

/** Listens for changes here and, through the storage event, from other tabs. */
export function subscribePlan(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key !== KEY && e.key !== null) {
      return;
    }
    state = undefined;
    listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

/** For tests: forget what was loaded. */
export function resetPlanStore(): void {
  state = undefined;
  listeners.clear();
}
