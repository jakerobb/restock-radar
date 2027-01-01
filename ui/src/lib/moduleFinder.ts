import type { Product } from '../api/types';
import { productRef } from './compare';
import { moduleSlug, MODULE_SLUGS, modulesFor, type ModuleLink } from './modules';
import { lineFor, viewLine } from './plan';

/** RJ45 modules that, added to the plan, give every link that lacks one its own. */
export interface ModuleOption {
  adds: { product: Product; qty: number }[];
  /** What they cost together, out the door; null when a price isn't shown. */
  cents: number | null;
  currency: string;
  inStock: boolean;
}

/**
 * The modules to get for the links without one, those in stock first and then the cheapest. A link that either module could make is given
 * the slow one or the fast one, which makes two options where there is such a link; for the rest there is no choice.
 */
export function findModules(short: ModuleLink[], products: Product[]): ModuleOption[] {
  const bySlug = new Map(products.flatMap((p) => (moduleSlug(p.slug) ? [[moduleSlug(p.slug)!, p] as const] : [])));
  const byRef = new Map(products.map((p) => [productRef(p), p]));
  const offered = MODULE_SLUGS.filter((s) => bySlug.has(s));
  const seen = new Set<string>();
  return [offered, [...offered].reverse()]
    .flatMap((order): ModuleOption[] => {
      const wanted = [...(modulesFor(short, order) ?? [])].sort(([a], [b]) => a.localeCompare(b));
      const key = wanted.map(([slug, qty]) => `${qty}x${slug}`).join();
      const views = wanted.flatMap(([slug, qty]) => {
        const line = lineFor(bySlug.get(slug)!, qty);
        return line ? [viewLine(line, byRef)] : [];
      });
      if (wanted.length === 0 || views.length < wanted.length || seen.has(key)) {
        return [];
      }
      seen.add(key);
      return [
        {
          adds: wanted.map(([slug, qty]) => ({ product: bySlug.get(slug)!, qty })),
          cents: views.reduce<number | null>(
            (a, v) => (a === null || v.totalCents === null ? null : a + v.totalCents),
            0,
          ),
          currency: views[0]!.currency,
          inStock: views.every((v) => v.state === 'in'),
        },
      ];
    })
    .sort((a, b) => Number(b.inStock) - Number(a.inStock) || (a.cents ?? Infinity) - (b.cents ?? Infinity));
}
