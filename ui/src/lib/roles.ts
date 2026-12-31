import type { Derived, Product } from '../api/types';
import type { DerivedLine, PlanCheck, UnitRef } from './planChecks';
import { isDescribed } from './devices';
import { bestFit, fastestPort, fitText, ISP_PORT_NAME, ispPortFit, labelOf, type IspPort } from './ispPort';

/**
 * The roles a plan needs filled by something that runs them, besides the NVR check's Protect: a gateway
 * (routes and firewalls), and the UniFi Network, Access and Talk controllers (the applications that manage
 * switches and access points, door hubs and readers, and phones). Many products fill several: a Dream Machine
 * is a gateway and runs Network, Protect and Talk; a Cloud Key runs Network and more but routes nothing.
 */
export type Role = 'gateway' | 'network' | 'access' | 'talk';
export const ROLES: readonly Role[] = ['gateway', 'network', 'access', 'talk'];
export const ROLE_LABEL: Record<Role, string> = {
  gateway: 'Gateway',
  network: 'Network controller',
  access: 'Access controller',
  talk: 'Talk controller',
};

/** The controllers that can run somewhere other than on a product in the plan (Protect, which records, can't). */
export type HostedRole = Exclude<Role, 'gateway'>;
export const HOSTED_ROLES: readonly HostedRole[] = ['network', 'access', 'talk'];
/** Where a controller runs when it isn't on a product in the plan: on a machine you run yourself (UniFi's own cloud hosting is a product, below). */
export type HostedWhere = 'self';
/** The controllers the plan's owner has decided to run themselves; each is an entry in the plan, but not a product. */
export type Hosting = Partial<Record<HostedRole, HostedWhere>>;
export const APP_NAME: Record<HostedRole, string> = {
  network: 'UniFi Network',
  access: 'UniFi Access',
  talk: 'UniFi Talk',
};

/** What the store says of a product, as far as roles go. */
export type ProductInfo = Pick<Product, 'type' | 'slug'>;

/**
 * Products that are a hosted controller. The store gives them no specifications, so what they run and manage
 * is stated here: Official UniFi Hosting (a monthly subscription) runs UniFi Network for up to 1,000 devices.
 */
const HOSTED_PRODUCTS: Record<string, { roles: readonly HostedRole[]; managedDevices: number; note: string }> = {
  'unifi-hosting': {
    roles: ['network'],
    managedDevices: 1000,
    note: 'A monthly subscription: the price is per month.',
  },
};
/** A note about a product that is a hosted controller, or undefined. */
export const hostedNote = (p: ProductInfo | undefined): string | undefined =>
  p ? HOSTED_PRODUCTS[p.slug]?.note : undefined;

const metric = (d: Derived | null, n: string): number => {
  const v = d?.metrics.find((m) => m.name === n)?.value;
  return typeof v === 'number' ? v : 0;
};

/** "5 Gbps", "800 Mbps": a throughput as the store gives it, in Mbps. */
export function formatRate(mbps: number): string {
  return mbps >= 1000 ? `${Math.round((mbps / 1000) * 100) / 100} Gbps` : `${mbps} Mbps`;
}

/** The IDS/IPS throughput a product states, in Mbps: how much traffic it can inspect. 0 when it states none. */
export const idsMbps = (d: Derived | null): number => metric(d, 'ids_ips_throughput_mbps');

/** "5 Gbps gateway" (the figure is its IDS/IPS throughput, what it can inspect), or just "gateway" when that isn't known. */
export function gatewayLabel(d: Derived | null): string {
  const v = metric(d, 'ids_ips_throughput_mbps');
  return v > 0 ? `${formatRate(v)} gateway` : 'gateway';
}

/** A gateway: a product of that type, or any that states what it can inspect (the UXG gateways are filed as accessories). */
export const isGatewayProduct = (p: ProductInfo | undefined, d: Derived | null): boolean =>
  p?.type === 'Gateways' || metric(d, 'ids_ips_throughput_mbps') > 0;

/** Whether a line of the plan is a gateway: a gateway product, or a third-party gateway described in the plan. */
export const isGatewayLine = (l: DerivedLine): boolean =>
  l.stands === 'gateway' || (!l.stands && isGatewayProduct(l.view.product, l.derived));

/** Whether a product is a WAN switch: it goes between the internet connection and the gateways, so nothing on the network plugs into it. */
export const isWanSwitch = (p: Pick<Product, 'category'> | undefined): boolean => p?.category === 'switching-wan';
export const isWanSwitchLine = (l: DerivedLine): boolean => !l.stands && isWanSwitch(l.view.product);

/** Whether a line of the plan is a switch devices plug into: a switch product (but not a WAN switch), or a third-party switch described in the plan. */
export const isSwitchLine = (l: DerivedLine): boolean =>
  l.stands === 'switch' || (!l.stands && l.view.product?.type === 'Switches' && !isWanSwitchLine(l));

/** Whether a line is a gateway that can back up, or be backed up by, another of its model (shadow mode). */
export const canShadow = (l: DerivedLine): boolean => isGatewayLine(l) && metric(l.derived, 'shadow_mode') > 0;

/** Two gateways as a high-availability pair: the primary does the work, and the shadow stands by to take over from it. */
export interface ShadowPair {
  primary: UnitRef;
  shadow: UnitRef;
}

/**
 * The plan's shadow mode pair: the first two gateways of one model that support it (UniFi pairs only gateways of the same
 * model), on one line or two. Null when there are none. A site has one pair, so any gateway beyond the two is on its own.
 */
export function shadowPair(lines: DerivedLine[]): ShadowPair | null {
  const first = new Map<string, UnitRef>();
  for (const line of lines.filter(canShadow)) {
    const model = line.view.product?.slug ?? line.view.line.ref;
    for (let n = 0; n < line.view.line.qty; n++) {
      const primary = first.get(model);
      if (primary) {
        return { primary, shadow: { line, n } };
      }
      first.set(model, { line, n });
    }
  }
  return null;
}

/** How many of a line's units do any work: all of them, less the shadow of the plan's pair. */
export const activeQty = (l: DerivedLine, pair: ShadowPair | null): number =>
  l.view.line.qty - (pair?.shadow.line === l ? 1 : 0);

/** The plan without the shadow of its pair, for what a standby adds nothing to: controllers and recorders. */
export function withoutShadow(lines: DerivedLine[]): DerivedLine[] {
  const pair = shadowPair(lines);
  return lines.flatMap((l) => {
    const qty = activeQty(l, pair);
    if (qty === l.view.line.qty) {
      return [l];
    }
    return qty > 0 ? [{ ...l, view: { ...l.view, line: { ...l.view.line, qty } } }] : [];
  });
}

/** Whether a line fills a role: a third-party gateway fills the gateway role only, and runs no UniFi application. */
export const fillsLine = (l: DerivedLine, role: Role): boolean =>
  l.stands ? role === 'gateway' && l.stands === 'gateway' : fills(l.view.product, l.derived, role);

/** Whether a product fills a role: a gateway, or a controller that says it runs the application (or is a hosted controller). */
export function fills(p: ProductInfo | undefined, d: Derived | null, role: Role): boolean {
  if (role === 'gateway') {
    return isGatewayProduct(p, d);
  }
  return metric(d, `app_${role}`) > 0 || !!(p && HOSTED_PRODUCTS[p.slug]?.roles.includes(role));
}

/** The applications a product runs (Protect too, though that role is the NVR check's), in the store's order. */
export function appsRun(p: ProductInfo | undefined, d: Derived | null): string[] {
  return (['network', 'protect', 'access', 'talk'] as const).filter(
    (a) => metric(d, `app_${a}`) > 0 || !!(p && a !== 'protect' && HOSTED_PRODUCTS[p.slug]?.roles.includes(a)),
  );
}

/** How many devices (managed_devices) or access hubs (managed_access_hubs) a product manages, and whether that is a minimum; null when it doesn't say. */
export function managedOf(
  p: ProductInfo | undefined,
  d: Derived | null,
  name: string,
): { value: number; plus: boolean } | null {
  const m = d?.metrics.find((x) => x.name === name);
  if (m && m.value > 0) {
    return { value: m.value, plus: m.at_least };
  }
  const hosted = p && name === 'managed_devices' ? HOSTED_PRODUCTS[p.slug] : undefined;
  return hosted ? { value: hosted.managedDevices, plus: false } : null;
}

/** Store categories of door access products (hubs, intercoms, kits that contain a hub, readers), which are managed by UniFi Access. */
const ACCESS_CATEGORIES = new Set([
  'door-access-hub',
  'door-access-intercoms',
  'door-access-starter-kit',
  'door-access-readers',
]);
/** Store categories of phones and phone adapters, which are managed by UniFi Talk. */
const TALK_CATEGORIES = new Set(['managed-voip']);

const onNetwork = (l: DerivedLine): boolean =>
  !!l.derived?.known.ports &&
  l.derived.ports.some((p) => p.role === 'data' && (p.media === 'rj45' || p.media.startsWith('sfp')));

/**
 * The lines that need the role filled. A gateway is needed by anything on the network; a Network controller by anything on it
 * but the devices described in the plan (a desktop, a NAS), which UniFi doesn't manage.
 */
export function needers(lines: DerivedLine[], role: Role): DerivedLine[] {
  switch (role) {
    case 'gateway':
      return lines.filter(onNetwork);
    case 'network':
      return lines.filter((l) => onNetwork(l) && !isDescribed(l));
    case 'access':
      return lines.filter((l) => ACCESS_CATEGORIES.has(l.view.product?.category ?? ''));
    case 'talk':
      return lines.filter((l) => TALK_CATEGORIES.has(l.view.product?.category ?? ''));
  }
}

const name = (l: DerivedLine) => l.label ?? l.view.product?.title ?? l.view.line.ref;
const count = (ls: DerivedLine[]) => ls.reduce((n, l) => n + l.view.line.qty, 0);

const MISSING: Record<Role, (users: DerivedLine[]) => string> = {
  gateway: () => 'No gateway in the plan to route and protect the network.',
  network: () =>
    'No Network controller in the plan: something has to run UniFi Network (a gateway or console that does) to manage the switches and access points.',
  access: (u) =>
    `${count(u)} door access ${count(u) === 1 ? 'device needs' : 'devices need'} an Access controller (a console or NVR that runs UniFi Access), and nothing in the plan runs it.`,
  talk: (u) =>
    `${count(u)} ${count(u) === 1 ? 'phone needs' : 'phones need'} a Talk controller (a console that runs UniFi Talk), and nothing in the plan runs it.`,
};
const FILLED: Record<Role, (by: DerivedLine[]) => string> = {
  gateway: (all) => {
    const pair = shadowPair(all);
    const by = all.filter((l) => activeQty(l, pair) > 0);
    const names = by.map((l) => {
      const ids = idsMbps(l.derived);
      return `${l === pair?.primary.line ? 'a shadow mode pair of ' : ''}${name(l)}${ids > 0 ? ` (${formatRate(ids)} IDS/IPS)` : ''}`;
    });
    const text = `${names.join(', ')} ${by.length === 1 ? 'is' : 'are'} the gateway.`;
    return text.startsWith('a shadow') ? `A${text.slice(1)}` : text;
  },
  network: (by) => `${by.map(name).join(', ')} ${by.length === 1 ? 'runs' : 'run'} UniFi Network.`,
  access: (by) => `${by.map(name).join(', ')} ${by.length === 1 ? 'runs' : 'run'} UniFi Access.`,
  talk: (by) => `${by.map(name).join(', ')} ${by.length === 1 ? 'runs' : 'run'} UniFi Talk.`,
};

const NETWORK_TYPES = new Set(['Switches', 'WiFi', 'Gateways']);
/** Store categories UniFi Network manages that aren't of those types: internet backup, and UPSes, PDUs and redundant power. */
const NETWORK_CATEGORIES = new Set(['internet-solutions', 'integrations-power-tech']);
const HUB_CATEGORIES = new Set(['door-access-hub', 'door-access-intercoms', 'door-access-starter-kit']);
const qtyOf = (ls: DerivedLine[]) => ls.reduce((n, l) => n + l.view.line.qty, 0);

/** What a controller manages, and which lines in the plan count against it. */
const CAPACITY: Partial<
  Record<Role, { metric: string; noun: string; counted: (lines: DerivedLine[]) => DerivedLine[] }>
> = {
  // The devices UniFi Network manages: gateways, switches, access points, UPSes, PDUs and the like (cameras and door hubs have their own applications).
  network: {
    metric: 'managed_devices',
    noun: 'UniFi devices',
    counted: (ls) =>
      ls.filter(
        (l) =>
          !isDescribed(l) &&
          (NETWORK_TYPES.has(l.view.product?.type ?? '') ||
            isGatewayProduct(l.view.product, l.derived) ||
            NETWORK_CATEGORIES.has(l.view.product?.category ?? '')),
      ),
  },
  // A starter kit includes a hub, and an intercom is one.
  access: {
    metric: 'managed_access_hubs',
    noun: 'access hubs',
    counted: (ls) => ls.filter((l) => HUB_CATEGORIES.has(l.view.product?.category ?? '')),
  },
};

/** What the plan's controllers for a role manage, the largest (a console that says "100+" is at least 100), or null when none says. */
function capacityOf(live: DerivedLine[], metricName: string) {
  const known = live.flatMap((l) => {
    const m = managedOf(l.view.product, l.derived, metricName);
    return m ? [{ line: l, value: m.value, plus: m.plus }] : [];
  });
  return known.reduce<(typeof known)[number] | null>((a, b) => (a === null || b.value > a.value ? b : a), null);
}

/**
 * How a gateway keeps up with an internet connection: 'ok', 'port' when even its fastest port is slower, 'slower' when the ports are
 * fast enough (or aren't known) but its IDS/IPS isn't, and 'unknown' when it doesn't state its IDS/IPS throughput.
 */
export type SpeedFit = 'ok' | 'port' | 'slower' | 'unknown';
export function speedFit(d: Derived | null, ispMbps: number): SpeedFit {
  const port = fastestPort(d);
  if (port && port.max_speed_mbps < ispMbps) {
    return 'port';
  }
  const ids = idsMbps(d);
  return ids === 0 ? 'unknown' : ids < ispMbps ? 'slower' : 'ok';
}

/** Gateways in the plan that are slower than its internet connection, which a faster one would replace. None when any of them is fast enough. */
export function slowGateways(lines: DerivedLine[], ispMbps: number | undefined): DerivedLine[] {
  const live = lines.filter((l) => l.view.state === 'in' && isGatewayLine(l));
  return ispMbps !== undefined && live.length > 0 && gatewaySpeedCheck(live, ispMbps).verdict === 'warn' ? live : [];
}

/**
 * Whether a gateway in the plan can take in and inspect traffic (IDS/IPS) as fast as the internet connection brings it. The fastest
 * counts, as a site has one gateway doing the work. A slower one is only a warning: it still routes, up to the speed of its ports with
 * the inspection off. A third-party gateway is described by its LAN ports alone, so it can't be told.
 */
function gatewaySpeedCheck(live: DerivedLine[], ispMbps: number): PlanCheck {
  const base = { id: 'role-gateway-speed', label: 'Internet speed' };
  const isp = formatRate(ispMbps);
  const all = live.map((line) => {
    const d = line.stands ? null : line.derived;
    const port = fastestPort(d);
    const ids = idsMbps(d);
    return {
      line,
      port,
      ids,
      fit: speedFit(d, ispMbps),
      most: Math.min(port?.max_speed_mbps ?? Infinity, ids || Infinity),
    };
  });
  const fastest = (xs: typeof all) => xs.reduce((a, b) => (b.most > a.most ? b : a));
  const enough = all.filter((g) => g.fit === 'ok');
  if (enough.length > 0) {
    const best = fastest(enough);
    return {
      ...base,
      verdict: 'ok',
      text: `${name(best.line)} inspects traffic (IDS/IPS) at up to ${formatRate(best.ids)}, enough for your ${isp} connection.`,
    };
  }
  const silent = all.filter((g) => g.fit === 'unknown');
  if (silent.length > 0) {
    return {
      ...base,
      verdict: 'unknown',
      text: `Can't tell whether ${silent.map((g) => name(g.line)).join(', ')} can inspect traffic (IDS/IPS) as fast as your ${isp} connection: its throughput isn't known.`,
    };
  }
  const best = fastest(all);
  const warn = { ...base, verdict: 'warn' as const, roleShortfall: 'gateway' as const };
  if (best.fit === 'port' && best.port) {
    const inspected =
      best.ids > 0 && best.ids < best.port.max_speed_mbps
        ? ` With IDS/IPS on, you'll get up to ${formatRate(best.ids)}.`
        : '';
    return {
      ...warn,
      text: `${name(best.line)}'s fastest port is ${labelOf(best.port)}, slower than your ${isp} connection, so you won't get its full speed.${inspected}`,
    };
  }
  return {
    ...warn,
    text: `${name(best.line)} inspects traffic (IDS/IPS) at up to ${formatRate(best.ids)}, slower than your ${isp} connection. With IDS/IPS on, you won't get its full speed.`,
  };
}

/** "2 Gbps RJ45 connection": the plan's internet connection, as far as it is described. */
export const connectionName = (port: IspPort, ispMbps?: number): string =>
  `${ispMbps !== undefined ? `${formatRate(ispMbps)} ` : ''}${ISP_PORT_NAME[port]} connection`;

/**
 * Whether a gateway in the plan has a port for the internet connection. The one that takes it best counts. A third-party gateway is
 * described by its LAN ports alone, so it can't be told.
 */
function gatewayPortCheck(live: DerivedLine[], port: IspPort, ispMbps: number | undefined): PlanCheck {
  const base = { id: 'role-gateway-port', label: 'Internet port' };
  const connection = connectionName(port, ispMbps);
  const best = bestFit(live.map((l) => ({ l, fit: ispPortFit(l.stands ? null : l.derived, port, ispMbps) })))!;
  if (best.fit.fit === 'unknown' && best.l.stands) {
    return {
      ...base,
      verdict: 'unknown',
      text: `Can't tell whether ${name(best.l)} has a port for your ${connection}: only the LAN ports of a third-party gateway are given.`,
    };
  }
  const text = fitText(name(best.l), best.fit, port, connection);
  switch (best.fit.fit) {
    case 'ok':
    case 'module':
      return { ...base, verdict: 'ok', text };
    case 'unknown':
      return { ...base, verdict: 'unknown', text };
    default:
      return { ...base, verdict: 'warn', roleShortfall: 'gateway', text };
  }
}

/** Whether the internet connection goes into a WAN switch, which passes it to a shadow mode pair, rather than into a gateway. */
export const hasWanSplit = (lines: DerivedLine[]): boolean => shadowPair(lines) !== null && lines.some(isWanSwitchLine);

/** Gateways in the plan with no port for its internet connection, which one that has would replace. None when any of them has. */
export function portlessGateways(
  lines: DerivedLine[],
  ispPort: IspPort | undefined,
  ispMbps: number | undefined,
): DerivedLine[] {
  const live = lines.filter((l) => l.view.state === 'in' && isGatewayLine(l));
  return ispPort !== undefined &&
    live.length > 0 &&
    !hasWanSplit(lines) &&
    gatewayPortCheck(live, ispPort, ispMbps).verdict === 'warn'
    ? live
    : [];
}

/** Controllers in the plan that manage fewer devices than the plan has, which a bigger one would replace. */
export function undersized(lines: DerivedLine[], hosting: Hosting = {}): DerivedLine[] {
  return roleCheck(lines, hosting).flatMap((c) => {
    const role = c.roleShortfall;
    const cap = role && CAPACITY[role];
    if (!role || !cap || !c.id.endsWith('-capacity')) {
      return [];
    }
    return lines.filter(
      (l) =>
        l.view.state === 'in' &&
        fills(l.view.product, l.derived, role) &&
        managedOf(l.view.product, l.derived, cap.metric) !== null,
    );
  });
}

function capacityCheck(
  role: Role,
  noun: string,
  need: number,
  live: DerivedLine[],
  best: ReturnType<typeof capacityOf>,
): PlanCheck {
  const base = { id: `role-${role}-capacity`, label: `${ROLE_LABEL[role]} capacity` };
  if (!best) {
    return {
      ...base,
      verdict: 'unknown',
      text: `Can't tell how many ${noun} ${live.map(name).join(', ')} manages: the store doesn't say. The plan has ${need}.`,
    };
  }
  const shown = `${best.value.toLocaleString('en-US')}${best.plus ? '+' : ''}`;
  if (need <= best.value) {
    return { ...base, verdict: 'ok', text: `${need} ${noun} in the plan; ${name(best.line)} manages ${shown}.` };
  }
  if (best.plus) {
    return {
      ...base,
      verdict: 'warn',
      roleShortfall: role,
      text: `The plan has ${need} ${noun}, but ${name(best.line)} is only listed for ${shown}, so it may not manage them all.`,
    };
  }
  return {
    ...base,
    verdict: 'bad',
    roleShortfall: role,
    text: `The plan has ${need} ${noun}, over the ${shown} that ${name(best.line)} manages.`,
  };
}

/**
 * Whether the plan has something to fill each role it needs, and which role is missing when it hasn't. A role
 * only filled by something that can't be bought now counts as missing too (with a warning that says so). With
 * `ispMbps`, the speed of the internet connection, also whether the gateway keeps up with it, and with `ispPort`, the kind of port
 * it comes in on, whether the gateway has one.
 */
export function roleCheck(
  lines: DerivedLine[],
  hosting: Hosting = {},
  ispMbps?: number,
  ispPort?: IspPort,
): PlanCheck[] {
  const out: PlanCheck[] = [];
  for (const role of ROLES) {
    if (role === 'network') {
      // A site has one Network controller. Two probably means one belongs to another site (or a mistake), unless one is the other's shadow.
      const runners = withoutShadow(lines).filter((l) => fillsLine(l, 'network'));
      const count = qtyOf(runners) + (hosting.network ? 1 : 0);
      if (count > 1) {
        const names = [
          ...runners.map((l) => `${l.view.line.qty > 1 ? `${l.view.line.qty} × ` : ''}${name(l)}`),
          ...(hosting.network ? ['a self-hosted controller'] : []),
        ];
        out.push({
          id: 'role-network-many',
          label: 'Network controllers',
          verdict: 'warn',
          text: `${count} things in the plan run UniFi Network (${names.join(', ')}). A site has one Network controller, so the extra ones probably belong to another site; only the largest is counted here.`,
        });
      }
    }
    if (needers(lines, role).length === 0) {
      continue;
    }
    // A controller the owner has decided to run elsewhere is filled, whatever the plan holds.
    const where = role === 'gateway' ? undefined : hosting[role];
    if (role !== 'gateway' && where === 'self') {
      const text = `Self-hosted: you run ${APP_NAME[role]} yourself (UniFi OS Server, or the application on a machine of your own). How many devices it manages isn't checked.`;
      out.push({ id: `role-${role}`, label: ROLE_LABEL[role], verdict: 'ok', hosted: role, text });
      continue;
    }
    const by = lines.filter((l) => fillsLine(l, role));
    const live = by.filter((l) => l.view.state === 'in');
    const base = { id: `role-${role}`, label: ROLE_LABEL[role] };
    if (by.length === 0) {
      out.push({ ...base, verdict: 'warn', roleShortfall: role, text: MISSING[role](needers(lines, role)) });
    } else if (live.length === 0) {
      out.push({
        ...base,
        verdict: 'warn',
        roleShortfall: role,
        text: `${by.map(name).join(', ')} ${by.length === 1 ? "isn't" : "aren't"} in stock, so nothing in the plan that can be had fills this role.`,
      });
    } else {
      out.push({ ...base, verdict: 'ok', text: FILLED[role](live) });
      if (role === 'gateway' && ispMbps !== undefined) {
        out.push(gatewaySpeedCheck(live, ispMbps));
      }
      if (role === 'gateway' && ispPort !== undefined && !hasWanSplit(lines)) {
        out.push(gatewayPortCheck(live, ispPort, ispMbps));
      }
      const cap = CAPACITY[role];
      const need = cap ? qtyOf(cap.counted(lines)) : 0;
      if (cap && need > 0) {
        out.push(capacityCheck(role, cap.noun, need, live, capacityOf(live, cap.metric)));
      }
    }
  }
  return out;
}
