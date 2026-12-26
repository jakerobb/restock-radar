import type { Product } from '../api/types';
import type { CatalogRow } from './catalog';
import { lineFor, viewLine } from './plan';
import { planChecks, type DerivedLine } from './planChecks';
import { takesConnection, type IspPort, type IspPortFit } from './ispPort';
import { isWanSwitch, shadowPair } from './roles';
import { wanPortFit, wanSpeed, withoutSlowestCopper } from './shadow';

/** A WAN switch that would split the plan's internet connection between the two gateways of its shadow mode pair. */
export interface WanSwitchOption {
  row: CatalogRow;
  /** Out the door; null when no price is shown. */
  cents: number | null;
  currency: string;
  inStock: boolean;
  /** The fastest it can be cabled to the gateways, port to like port: null when no port of theirs is of its kind, or it isn't known. */
  link: { mbps: number; media: string } | null;
  /** True when it is slower than the plan's internet connection. */
  slow: boolean;
  /** How it takes the plan's internet connection; null when the plan doesn't say what kind of port that needs. */
  port: IspPortFit | null;
  /** True when adding it leaves the plan short of switch ports, for want of one to manage it by. */
  noPort: boolean;
}

/** The fastest link between a gateway and a WAN switch by a port of the same kind on each, leaving out the port each has for something else. */
function linkOf(gateway: DerivedLine | undefined, row: CatalogRow): WanSwitchOption['link'] {
  const open = (l: Pick<DerivedLine, 'derived'>) =>
    withoutSlowestCopper(l.derived?.ports ?? []).filter((p) => p.role === 'data' && p.max_speed_mbps > 0);
  const kind = (media: string) => (media.startsWith('sfp') ? 'sfp' : media);
  const theirs = gateway ? open(gateway) : [];
  return open(row)
    .flatMap((p) =>
      theirs
        .filter((g) => kind(g.media) === kind(p.media))
        .map((g) => ({ mbps: Math.min(g.max_speed_mbps, p.max_speed_mbps), media: p.media })),
    )
    .reduce<WanSwitchOption['link']>((a, b) => (a === null || b.mbps > a.mbps ? b : a), null);
}

/**
 * The WAN switches the store has, best first: in stock, as fast as the internet connection and with a port for it, with a port to be managed by, then
 * the faster to the gateways and the cheaper. There are few, so all are listed and each says what is wrong with it.
 */
export function findWanSwitches(
  plan: DerivedLine[],
  rows: CatalogRow[],
  products: Map<string, Product>,
  ispMbps?: number,
  ispPort?: IspPort,
): WanSwitchOption[] {
  const gateway = shadowPair(plan)?.primary.line;
  const short = (lines: DerivedLine[]) => planChecks(lines).some((c) => c.id === 'net-ports' && c.verdict === 'bad');
  const shortBefore = short(plan);
  return rows
    .filter((r) => isWanSwitch(r.product))
    .flatMap((row): WanSwitchOption[] => {
      const line = lineFor(row.product, 1);
      if (!line) {
        return [];
      }
      const view = viewLine(line, products);
      const speed = wanSpeed(row);
      return [
        {
          row,
          cents: view.totalCents,
          currency: view.currency,
          inStock: view.state === 'in',
          link: linkOf(gateway, row),
          slow: ispMbps !== undefined && speed > 0 && speed < ispMbps,
          port: ispPort ? wanPortFit(row, ispPort, ispMbps) : null,
          noPort: !shortBefore && short([...plan, { view, derived: row.derived }]),
        },
      ];
    })
    .sort(
      (a, b) =>
        Number(b.inStock) - Number(a.inStock) ||
        Number(a.slow) - Number(b.slow) ||
        Number(!takesConnection(a.port)) - Number(!takesConnection(b.port)) ||
        Number(a.noPort) - Number(b.noPort) ||
        (b.link?.mbps ?? 0) - (a.link?.mbps ?? 0) ||
        (a.cents ?? Infinity) - (b.cents ?? Infinity) ||
        a.row.product.title.localeCompare(b.row.product.title),
    );
}
