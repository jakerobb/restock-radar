import type { CatalogRow } from './catalog';
import { productRef } from './compare';
import { isInjector } from './injectors';
import { isNvr } from './nvrChecks';
import { lineKey } from './plan';
import { planChecks, type DerivedLine } from './planChecks';
import { isRack } from './rackFit';
import { fills, isWanSwitch, roleCheck, ROLES, type Hosting } from './roles';

/** The finder that can look for something to take a line's place. */
export type FinderKind = 'switch' | 'wan' | 'injector' | 'role' | 'nvr' | 'rack';

export const lineName = (l: DerivedLine): string => l.label ?? l.view.product?.title ?? l.view.line.ref;

/** The plan as if the line being replaced weren't in it. */
export const planWithout = (plan: DerivedLine[], old?: DerivedLine): DerivedLine[] =>
  old ? plan.filter((l) => lineKey(l.view.line) !== lineKey(old.view.line)) : plan;

/** The catalog without the product being replaced, which is no replacement for itself. */
export const rowsWithout = (rows: CatalogRow[], old?: DerivedLine): CatalogRow[] =>
  old ? rows.filter((r) => productRef(r.product) !== old.view.line.ref) : rows;

/** Whether the plan has cameras for an NVR to record. */
export const needsNvr = (plan: DerivedLine[]): boolean => planChecks(plan).some((c) => c.id === 'nvr');

/** The roles `old` fills that nothing else in the plan does. */
export const rolesLost = (old: DerivedLine, missing: readonly (typeof ROLES)[number][]) =>
  missing.filter((r) => fills(old.view.product, old.derived, r));

/**
 * Which finders to open to replace a line; none when no finder covers its kind of product. A console can be both a gateway or
 * controller and an NVR: each finder opens that has something the plan would be missing without it, or the first when neither does.
 */
export function replaceFinders(old: DerivedLine, plan: DerivedLine[], hosting: Hosting = {}): FinderKind[] {
  const product = old.view.product;
  if (!product) {
    return [];
  }
  if (isInjector(old.derived)) {
    return ['injector'];
  }
  if (isRack(old)) {
    return ['rack'];
  }
  if (isWanSwitch(product)) {
    return ['wan'];
  }
  if (product.type === 'Switches') {
    return ['switch'];
  }
  const kinds: FinderKind[] = [
    ...(ROLES.some((r) => fills(product, old.derived, r)) ? (['role'] as const) : []),
    ...(isNvr(old.derived) ? (['nvr'] as const) : []),
  ];
  if (kinds.length < 2) {
    return kinds;
  }
  const rest = planWithout(plan, old);
  const missing = roleCheck(rest, hosting).flatMap((c) => (c.roleShortfall ? [c.roleShortfall] : []));
  const wanted = kinds.filter((k) => (k === 'role' ? rolesLost(old, missing).length > 0 : needsNvr(rest)));
  return wanted.length > 0 ? wanted : kinds.slice(0, 1);
}
