/**
 * Plan watches: alerts for a whole plan, kept on the subscriber service (api/alerts.ts) as the plan's lines still to
 * buy, under the device's own id for the plan (NamedPlan.id) as its key. A watch follows its plan: whenever the plan
 * changes here, it is sent again (usePlanWatchSync), and when the plan is deleted here, so is its watch.
 */
import type { PlanWatch, PlanWatchLine } from '../api/alerts';
import type { Product } from '../api/types';
import { buyQty, type PlanLine } from './plan';
import type { NamedPlan } from './planStore';

/** The most lines, and the most of one, a watch can hold, as the service takes them. */
export const MAX_WATCH_LINES = 100;
const MAX_WATCH_QTY = 999;

/** What a watch on a plan holds: its lines still to buy, and how many of its lines can't be watched (not tracked, or too many). */
export interface WatchLines {
  lines: PlanWatchLine[];
  skipped: number;
}

/** The lines of a plan a watch holds: what is still to buy, named by product id. Owned units are left out. */
export function watchLines(lines: readonly PlanLine[], products: ReadonlyMap<string, Product>): WatchLines {
  const out: PlanWatchLine[] = [];
  let skipped = 0;
  for (const l of lines) {
    const qty = buyQty(l);
    if (qty === 0) {
      continue;
    }
    const product = products.get(l.ref);
    if (!product || out.length >= MAX_WATCH_LINES) {
      skipped++;
      continue;
    }
    out.push({ product: product.id, sku: l.sku, region: product.region, qty: Math.min(qty, MAX_WATCH_QTY) });
  }
  return { lines: out, skipped };
}

const lineId = (l: PlanWatchLine): string => `${l.region}/${l.product}/${l.sku}/${l.qty}`;

/** Whether a watch holds this name and these lines already, in any order. */
export function watchMatches(
  watch: Pick<PlanWatch, 'name' | 'lines'>,
  name: string,
  lines: readonly PlanWatchLine[],
): boolean {
  if (watch.name !== name || watch.lines.length !== lines.length) {
    return false;
  }
  const have = new Set(watch.lines.map(lineId));
  return lines.every((l) => have.has(lineId(l)));
}

/** What keeping a watch in step with this device's plans calls for. */
export type WatchStep =
  { kind: 'send'; watch: PlanWatch; lines: PlanWatchLine[]; name: string } | { kind: 'delete'; watch: PlanWatch };

/**
 * What to do to the watches so they follow the plans on this device: send again those whose plan changed, and delete
 * those whose plan was deleted here, or has nothing left to buy. A watch for a plan this device never watched belongs
 * to another device, and is left alone.
 */
export function watchSteps(
  watches: readonly PlanWatch[],
  plans: readonly NamedPlan[],
  products: ReadonlyMap<string, Product>,
  watchedHere: ReadonlySet<string>,
): WatchStep[] {
  const steps: WatchStep[] = [];
  for (const watch of watches) {
    const plan = plans.find((p) => p.id === watch.key);
    if (!plan) {
      if (watchedHere.has(watch.key)) {
        steps.push({ kind: 'delete', watch });
      }
      continue;
    }
    const { lines } = watchLines(plan.lines, products);
    if (lines.length === 0) {
      steps.push({ kind: 'delete', watch });
    } else if (!watchMatches(watch, plan.name, lines)) {
      steps.push({ kind: 'send', watch, lines, name: plan.name });
    }
  }
  return steps;
}

// ---- Which plans this device watches ----

const KEY = 'restock-radar.watched-plans';

/** The keys of the plans watched from this device, so a watch whose plan is deleted here goes too. */
export function watchedHere(): Set<string> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return new Set(Array.isArray(raw) ? raw.filter((k): k is string => typeof k === 'string') : []);
  } catch {
    return new Set();
  }
}

function store(keys: Set<string>): void {
  try {
    localStorage.setItem(KEY, JSON.stringify([...keys]));
  } catch {
    // Without storage, a watch whose plan is deleted is left for the Alerts page.
  }
}

export function markWatchedHere(key: string): void {
  const keys = watchedHere();
  keys.add(key);
  store(keys);
}

export function unmarkWatchedHere(key: string): void {
  const keys = watchedHere();
  if (keys.delete(key)) {
    store(keys);
  }
}
