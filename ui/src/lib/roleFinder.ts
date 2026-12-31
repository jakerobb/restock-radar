import type { Product } from '../api/types';
import type { CatalogRow } from './catalog';
import { bestFit, ispPortFit, takesConnection, type IspPort, type IspPortFit } from './ispPort';
import { acceptsRow, mountsFor, NO_FILTERS, withMounts, type FinderFilters, type Mount } from './finderFilters';
import { lineFor, viewLine } from './plan';
import { planWith } from './plugs';
import { planChecks, type DerivedLine } from './planChecks';
import {
  appsRun,
  fills,
  fillsLine,
  isGatewayProduct,
  hasWanSplit,
  HOSTED_ROLES,
  isWanSwitchLine,
  needers,
  portlessGateways,
  ROLES,
  roleCheck,
  slowGateways,
  speedFit,
  undersized,
  type HostedRole,
  type Hosting,
  type Role,
  type SpeedFit,
} from './roles';

/** One or two products that, added to the plan, fill the roles nothing in it does. */
export interface RoleOption {
  /** Why this one is on the list. */
  label: string;
  /** The products to add; two when they are split by role (a gateway and a controller, say). */
  rows: CatalogRow[];
  /** How many of each of `rows`: one, or two of the gateway when it is to be a shadow mode pair. */
  qtys: number[];
  /** What they cost together, out the door; null when no price is shown. */
  cents: number | null;
  currency: string;
  inStock: boolean;
  /** Rack-mount accessories to buy with them (the rack filter's), already in `cents`. */
  mounts: Mount[];
  /** Products in the plan that fill a role but can't be bought now, manage fewer devices than the plan has, or are slower than its internet connection or have no port for it, which these stand in for (the plan is checked without them). */
  replaces: DerivedLine[];
  /** Of those, the ones that are too small. */
  undersized: DerivedLine[];
  /** Of those, the gateways that are too slow. */
  slow: DerivedLine[];
  /** Of those, the gateways with no port for the internet connection. Those in none of these can't be bought. */
  portless: DerivedLine[];
  /** The roles that were missing and now are filled. */
  covers: Role[];
  /** True when the store doesn't say how many devices a controller manages, so it can't be shown to manage the plan's. */
  unverified: boolean;
  /**
   * How its gateway falls short of the plan's internet speed: 'port' when even its fastest port is slower, 'slower' when its IDS/IPS is,
   * or 'unknown' when the store doesn't state its IDS/IPS throughput.
   * Null when it is fast enough, or there is nothing to compare (no speed given, or no gateway missing).
   */
  speed: Exclude<SpeedFit, 'ok'> | null;
  /** How its gateway takes the plan's internet connection. Null when there is nothing to compare (no kind of port given, a WAN switch that takes it, or no gateway missing). */
  port: IspPortFit | null;
  /** True for two products that each fill part of it, rather than one that fills it all. */
  split: boolean;
}

export type ListedRole = Omit<RoleOption, 'label'>;
type Fit = Omit<ListedRole, 'replaces' | 'undersized' | 'slow' | 'portless'>;

/** Whether its gateway can be shown to do for the plan's internet connection. */
const suits = (f: Fit): boolean => f.speed === null && takesConnection(f.port);

export interface RoleSuggestions {
  /** What was missing (after leaving out what can't be bought now). */
  missing: Role[];
  /** The missing roles that can be run on a machine of your own instead of on a product. */
  hostable: HostedRole[];
  /** True when a gateway in the plan is too slow for its internet connection, or has no port for it, so only those that do were looked for. */
  onlySuited: boolean;
  options: RoleOption[];
  /** Every product or pair that fills them, in stock or not, cheapest first; with an internet connection described, those whose gateway does for it before the rest. */
  all: ListedRole[];
}

const refOf = (r: CatalogRow) => `${r.product.region}/${r.product.slug}`;

/**
 * Finds what the plan lacks of the roles it needs (a gateway, a Network controller, an Access or Talk
 * controller; Protect is the NVR check's): each product in the catalog added to the plan, and pairs of
 * products that fill them between them (a gateway with no controller and a Cloud Key, say), which can undercut
 * the consoles that do both. A product in the plan that can't be bought now, or manages fewer devices than the
 * plan has, doesn't count, and is replaced. The controllers that are still missing can also be run somewhere
 * else (see `hostable`), which isn't a product. Adding a product mustn't leave the switch ports short.
 *
 * With `ispMbps`, the speed of the internet connection, gateways with a port and IDS/IPS at least that fast are preferred: the
 * picks are made among them when there are any. A gateway in the plan that is slower is replaced, and only by one that isn't.
 * `ispPort`, the kind of port the connection comes in on, is treated the same way.
 *
 * With the `pairs` filter, a gateway is offered two at a time, as a shadow mode pair. It means nothing when no gateway is missing.
 */
export function findRoles(
  fullPlan: DerivedLine[],
  rows: CatalogRow[],
  products: Map<string, Product>,
  hosting: Hosting = {},
  asked: FinderFilters = NO_FILTERS,
  ispMbps?: number,
  ispPort?: IspPort,
): RoleSuggestions {
  const filling = (l: DerivedLine) => ROLES.some((r) => needers(fullPlan, r).length > 0 && fillsLine(l, r));
  const small = undersized(fullPlan, hosting);
  const slow = slowGateways(fullPlan, ispMbps);
  const portless = portlessGateways(fullPlan, ispPort, ispMbps);
  const replaces = [
    ...new Set([...fullPlan.filter((l) => l.view.state !== 'in' && filling(l)), ...small, ...slow, ...portless]),
  ];
  const plan = fullPlan.filter((l) => !replaces.includes(l));
  const missingOf = (lines: DerivedLine[]) =>
    roleCheck(lines, hosting).flatMap((c) => (c.roleShortfall ? [c.roleShortfall] : []));
  // What the plan needed of the lines being replaced it still needs, even when nothing else in it does (a plan of only a gateway).
  const lost = (r: Role) =>
    needers(fullPlan, r).length > 0 && !(r !== 'gateway' && hosting[r]) && !plan.some((l) => fillsLine(l, r));
  const unfilled = missingOf(plan);
  const missing = ROLES.filter((r) => unfilled.includes(r) || lost(r));
  const hostable = missing.filter((r): r is HostedRole => (HOSTED_ROLES as readonly Role[]).includes(r));
  if (missing.length === 0) {
    return { missing, hostable, onlySuited: false, options: [], all: [] };
  }
  const filters = missing.includes('gateway') ? asked : { ...asked, pairs: false };
  const gone = new Set(replaces.map((l) => l.view.line.ref));
  const speedOf = (added: CatalogRow[]): ListedRole['speed'] => {
    if (ispMbps === undefined || !missing.includes('gateway')) {
      return null;
    }
    const fits = added.filter((r) => isGatewayProduct(r.product, r.derived)).map((r) => speedFit(r.derived, ispMbps));
    return fits.includes('ok')
      ? null
      : ((['unknown', 'slower', 'port'] as const).find((f) => fits.includes(f)) ?? 'unknown');
  };
  // The connection goes into the plan's WAN switch, not the gateways, when they are to be a pair.
  const split = hasWanSplit(fullPlan) || (filters.pairs && plan.some(isWanSwitchLine));
  const portOf = (added: CatalogRow[]): ListedRole['port'] =>
    ispPort === undefined || !missing.includes('gateway') || split
      ? null
      : (bestFit(
          added
            .filter((r) => isGatewayProduct(r.product, r.derived))
            .map((r) => ({ fit: ispPortFit(r.derived, ispPort, ispMbps) })),
        )?.fit ?? null);

  const cands = rows
    .filter(
      (r) =>
        !gone.has(refOf(r)) &&
        missing.some((role) => fills(r.product, r.derived, role)) &&
        acceptsRow(r, filters, products),
    )
    .flatMap((row) => {
      const qty = filters.pairs && isGatewayProduct(row.product, row.derived) ? 2 : 1;
      const line = lineFor(row.product, qty);
      if (!line) {
        return [];
      }
      const view = viewLine(line, products);
      const added: DerivedLine = { view, derived: row.derived };
      // Whether it would fill the role, sold out or not; what can be bought now is the picks' to weigh.
      const after = roleCheck([...plan, { ...added, view: { ...view, state: 'in' } }], hosting);
      // A controller whose capacity the store doesn't state can't be shown to manage the plan's devices: offered, but after those that can.
      const unverified = after.some((c) => c.id.endsWith('-capacity') && c.verdict === 'unknown');
      const left = after.flatMap((c) => (c.roleShortfall ? [c.roleShortfall] : []));
      return [{ row, qty, added, unverified, covers: missing.filter((r) => !left.includes(r)) }];
    })
    .filter((c) => c.covers.length > 0);

  // A console takes a switch port (a gateway needs no uplink), so adding one mustn't leave the ports short that weren't before.
  const short = (lines: DerivedLine[]) =>
    planChecks(lines, hosting, {}, undefined, undefined, ispMbps, ispPort).some(
      (c) => c.id === 'net-ports' && (c.verdict === 'bad' || c.shortfall),
    );
  const shortBefore = short(plan);
  const fitOf = (items: typeof cands, split: boolean): Fit | null => {
    const added = items.map((i) => i.added);
    if (!shortBefore && short(planWith(plan, added))) {
      return null;
    }
    const cents = added.reduce<number | null>(
      (n, a) => (n === null || a.view.totalCents === null ? null : n + a.view.totalCents),
      0,
    );
    const mounts = items.flatMap((i) => mountsFor(i.row, i.qty, filters, products));
    if (
      filters.inStock &&
      !withMounts(
        cents,
        added.every((a) => a.view.state === 'in'),
        mounts,
      ).inStock
    ) {
      return null;
    }
    return {
      rows: items.map((i) => i.row),
      qtys: items.map((i) => i.qty),
      unverified: items.some((i) => i.unverified),
      speed: speedOf(items.map((i) => i.row)),
      port: portOf(items.map((i) => i.row)),
      split,
      mounts,
      ...withMounts(
        cents,
        added.every((a) => a.view.state === 'in'),
        mounts,
      ),
      currency: added[0]?.view.currency ?? '',
      covers: missing,
    };
  };

  const found: Fit[] = [];
  for (const c of cands) {
    if (c.covers.length === missing.length) {
      const f = fitOf([c], false);
      if (f) {
        found.push(f);
      }
    }
  }
  // Two products that fill it between them, each needed: a gateway and a Cloud Key can undercut a Dream Machine.
  cands.forEach((a, i) => {
    for (const b of cands.slice(i + 1)) {
      if (!missing.every((r) => a.covers.includes(r) || b.covers.includes(r))) {
        continue;
      }
      if (a.covers.every((r) => b.covers.includes(r)) || b.covers.every((r) => a.covers.includes(r))) {
        continue;
      } // one of them does it all, or adds nothing
      const f = fitOf([a, b], true);
      if (f) {
        found.push(f);
      }
    }
  });
  // One slow gateway is no replacement for another, nor one with no port for the connection.
  const onlySuited = slow.length > 0 || portless.length > 0;
  const fits = onlySuited ? found.filter(suits) : found;

  const price = (f: Fit) => f.cents ?? Infinity;
  const apps = (f: Fit) =>
    f.rows.reduce(
      (n, r) => n + appsRun(r.product, r.derived).length + (isGatewayProduct(r.product, r.derived) ? 1 : 0),
      0,
    );
  const best = (xs: Fit[], by: (f: Fit) => number) =>
    xs.reduce<Fit | undefined>((a, b) => (a === undefined || by(b) < by(a) ? b : a), undefined);
  // Those whose gateway does for the internet connection come first, then those that can be shown to manage the plan's devices;
  // the rest only when there are none (they stay in the full list).
  const orAll = (xs: Fit[], of: (f: Fit) => boolean) => (xs.some(of) ? xs.filter(of) : xs);
  const preferred = orAll(orAll(fits, suits), (f) => !f.unverified);
  const ones = preferred.filter((f) => !f.split);
  const stocked = (ones.some((f) => f.inStock) ? ones : preferred).filter((f) => f.inStock);
  const cheapest = best(stocked, price);
  const picks: [string, Fit | undefined][] = [
    ['Cheapest that fits', cheapest],
    [
      'Runs the most applications',
      best(
        stocked.filter((f) => price(f) <= 2 * price(cheapest ?? f)),
        (f) => -apps(f),
      ),
    ],
    // When nothing in stock fits, the cheapest that would once it's back.
    [
      cheapest ? 'Cheaper, but not in stock' : 'Cheapest, but not in stock',
      best(
        preferred.filter((f) => !f.inStock && (cheapest === undefined || price(f) < price(cheapest))),
        price,
      ),
    ],
    [
      'Cheapest as separate products',
      best(
        preferred.filter((f) => f.split && f.inStock),
        price,
      ),
    ],
  ];
  const same = (a: Fit, b: Fit) => a.rows.length === b.rows.length && a.rows.every((r, i) => r === b.rows[i]);
  const options: RoleOption[] = [];
  for (const [label, fit] of picks) {
    if (fit && !options.some((o) => same(o, fit))) {
      options.push({ ...fit, label, replaces, undersized: small, slow, portless });
    }
  }
  const all = fits
    .map((f) => ({ ...f, replaces, undersized: small, slow, portless }))
    .sort(
      (a, b) =>
        Number(!suits(a)) - Number(!suits(b)) ||
        price(a) - price(b) ||
        a.rows[0]!.product.title.localeCompare(b.rows[0]!.product.title),
    );
  return { missing, hostable, onlySuited, options, all };
}
