import type { PlanDevice } from './devices';
import { deviceKey } from './devices';
import { lineKey, type PlanLine } from './plan';
import type { DerivedLine } from './planChecks';
import { activeQty, isGatewayLine, isSwitchLine, shadowPair } from './roles';

/**
 * What the plan's owner says devices plug into: the switch or gateway (by line key) for each row chosen for (by line key, a
 * described device's included). A row without one is "Automatic": the checks put it where they find a port.
 */
export type Plugs = Readonly<Record<string, string>>;

/** Whether things on the network can plug into a line: a switch or a gateway. */
export const isHost = (l: DerivedLine): boolean => isSwitchLine(l) || isGatewayLine(l);

const keyOf = (l: DerivedLine): string => lineKey(l.view.line);

/** The plan's switches and gateways that a device can be said to plug into. The shadow of a pair, when it is a line of its own, isn't one. */
export function hostsOf(lines: DerivedLine[]): DerivedLine[] {
  const pair = shadowPair(lines);
  return lines.filter((l) => isHost(l) && activeQty(l, pair) > 0);
}

/** The lines, each with what was chosen for it. */
export const withPlugs = (lines: DerivedLine[], plugs: Plugs): DerivedLine[] =>
  lines.map((l) => {
    const to = plugs[keyOf(l)];
    return to === undefined ? l : { ...l, plugsInto: to };
  });

/**
 * What each line that has a choice is to be plugged into, by line key. A choice counts only for a device, and only while what was
 * chosen is a switch or gateway of the plan; what a switch uplinks to isn't chosen.
 */
export function chosenHosts(lines: DerivedLine[]): Map<DerivedLine, string> {
  const chosen = lines.filter((l) => l.plugsInto !== undefined && !isHost(l));
  if (chosen.length === 0) {
    return new Map();
  }
  const keys = new Set(hostsOf(lines).map(keyOf));
  return new Map(chosen.flatMap((l) => (keys.has(l.plugsInto!) ? [[l, l.plugsInto!] as const] : [])));
}

/**
 * For a finder: the plan with `added` in it. A choice of a switch or gateway that has been taken out goes to the first one added, which
 * is what replaces it.
 */
export function planWith(plan: DerivedLine[], added: DerivedLine[]): DerivedLine[] {
  const heir = added.find(isHost);
  if (!heir || !plan.some((l) => l.plugsInto !== undefined)) {
    return [...plan, ...added];
  }
  const keys = new Set(plan.map(keyOf));
  return [
    ...plan.map((l) => (l.plugsInto !== undefined && !keys.has(l.plugsInto) ? { ...l, plugsInto: keyOf(heir) } : l)),
    ...added,
  ];
}

/** The choices without those of a row, or for a switch or gateway, that isn't in the plan: its devices are back to automatic. */
export function prunePlugs(plugs: Plugs, lines: readonly PlanLine[], devices: readonly PlanDevice[]): Plugs {
  const entries = Object.entries(plugs);
  if (entries.length === 0) {
    return plugs;
  }
  const products = lines.map(lineKey);
  const from = new Set([...products, ...devices.filter((d) => d.kind === 'device' || d.kind === 'ap').map(deviceKey)]);
  const to = new Set([
    ...products,
    ...devices.filter((d) => d.kind === 'switch' || d.kind === 'gateway').map(deviceKey),
  ]);
  const kept = entries.filter(([k, host]) => k !== host && from.has(k) && to.has(host));
  return kept.length === entries.length ? plugs : Object.fromEntries(kept);
}

/**
 * The choices once lines have given way to others: `row` has a line's own choice, and `host` those of the devices on it. Either
 * is dropped when it goes to nothing, and a row that already has a choice keeps its own.
 */
export function movePlugs(plugs: Plugs, from: readonly string[], to: { row?: string; host?: string }): Plugs {
  const gone = new Set(from);
  const out: Record<string, string> = {};
  const moved: [string, string][] = [];
  for (const [k, h] of Object.entries(plugs)) {
    const host = gone.has(h) ? to.host : h;
    if (host === undefined) {
      continue;
    }
    if (!gone.has(k)) {
      out[k] = host;
    } else if (to.row !== undefined) {
      moved.push([to.row, host]);
    }
  }
  for (const [k, h] of moved) {
    out[k] ??= h;
  }
  return out;
}

/** The choices kept in the browser, as read back: only texts. */
export const parsePlugs = (raw: unknown): Plugs =>
  raw && typeof raw === 'object'
    ? Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === 'string'))
    : {};
