import type { Product } from '../api/types';
import { onSale } from './format';

/** Shown for products whose type the store hasn't told us (yet). */
export const OTHER_TYPE = 'Other';

/** The type a product is filed under. */
export function typeOf(p: Product): string {
  return p.type || OTHER_TYPE;
}

/** Other ways to say a search word: typing the key also finds the phrases. */
const ALIASES: Record<string, string[]> = {
  nvr: ['network video recorder'],
  nas: ['network attached storage', 'network storage'],
  ups: ['uninterruptible power'],
  poe: ['power over ethernet'],
  gateway: ['router'],
  router: ['gateway'],
};

/** The text a search runs over: names, slugs, SKUs, and the words of the store category (physical-security-nvr). */
function searchText(p: Product): string {
  return [p.title, p.slug, p.category.replaceAll('-', ' '), ...p.variants.flatMap((v) => [v.title, v.sku])]
    .join('\n')
    .toLowerCase();
}

/**
 * True when the product's name has what was typed as one phrase. Search boxes that list only a few matches put these
 * first, since a product can match on its store category alone.
 */
export function nameHasPhrase(p: Product, query: string): boolean {
  return p.title.toLowerCase().includes(query.trim().toLowerCase());
}

/**
 * True when every word of `query` (or one of its aliases) appears in the
 * product's or its variants' names or SKUs, or in its store category.
 */
export function matchesQuery(p: Product, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return true;
  }
  const haystack = searchText(p);
  return words.every((w) => haystack.includes(w) || (ALIASES[w] ?? []).some((a) => haystack.includes(a)));
}

/** The words `query` asks for, each with the aliases that also satisfy it. */
function queryWords(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

/**
 * True when every word of `query` (or one of its aliases) appears in this one variant's name or SKU
 * or in its product's name or store category: the variant-level counterpart of `matchesQuery`.
 */
export function matchesVariantQuery(p: Product, v: Product['variants'][number], query: string): boolean {
  const words = queryWords(query);
  if (words.length === 0) {
    return true;
  }
  const haystack = [p.title, p.category.replaceAll('-', ' '), v.title, v.sku].join('\n').toLowerCase();
  return words.every((w) => haystack.includes(w) || (ALIASES[w] ?? []).some((a) => haystack.includes(a)));
}

/** True when at least one variant of the product is available. */
export function isInStock(p: Product): boolean {
  return p.variants.some((v) => v.status === 'Available');
}

/**
 * Products of the chosen type (when non-empty), cut down to the variants that match the search text,
 * carry every chosen tag and (optionally) are in stock and/or on sale; products left with no variant are dropped.
 * Every search and filter applies to variants, so a product never shows variants that don't match.
 */
export function filterProducts(
  products: Product[],
  query: string,
  type: string,
  tags: string[] = [],
  inStockOnly = false,
  onSaleOnly = false,
): Product[] {
  const out: Product[] = [];
  for (const p of products) {
    if (type && typeOf(p) !== type) {
      continue;
    }
    const variants = p.variants.filter(
      (v) =>
        matchesVariantQuery(p, v, query) &&
        (!inStockOnly || v.status === 'Available') &&
        (!onSaleOnly || onSale(v)) &&
        tags.every((t) => (v.tags ?? p.tags).includes(t)),
    );
    if (variants.length === 0) {
      continue;
    }
    if (variants.length === p.variants.length) {
      out.push(p);
    }
    // A grouped product's tags are the union over its members; keep only those of the members still shown.
    else {
      out.push({
        ...p,
        variants,
        tags: variants.some((v) => v.tags) ? [...new Set(variants.flatMap((v) => v.tags ?? p.tags))].sort() : p.tags,
      });
    }
  }
  return out;
}

export interface TagCount {
  tag: string;
  count: number;
}

/**
 * Every tag on any of `products`, with how many carry it: most common first, then alphabetical.
 * Pass `counted` (e.g. the products left after filtering) to count only those; tags with none stay listed at 0.
 */
export function tagCounts(products: Product[], counted: Product[] = products): TagCount[] {
  const counts = new Map<string, number>();
  for (const p of products) {
    for (const tag of p.tags) {
      counts.set(tag, 0);
    }
  }
  for (const p of counted) {
    for (const tag of p.tags) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return [...counts]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

export interface TagGroupCounts {
  prefix: string;
  options: TagCount[];
}

/** The prefix of a `prefix:name` tag (feature:4k -> feature); null for plain tags. */
export function tagPrefix(tag: string): string | null {
  const i = tag.indexOf(':');
  return i > 0 && i < tag.length - 1 ? tag.slice(0, i) : null;
}

/**
 * Splits tags into plain ones and `prefix:` groups (alphabetical by prefix); each keeps its incoming order.
 * A prefix with only one value (compare:hide) isn't worth a popup, so it stays a plain tag.
 * Pass `all` when `tags` is a narrowed list (a search), so a group isn't dissolved just because one option matched.
 */
export function groupTags(tags: TagCount[], all: TagCount[] = tags): { plain: TagCount[]; groups: TagGroupCounts[] } {
  const valuesPerPrefix = new Map<string, number>();
  for (const t of all) {
    const prefix = tagPrefix(t.tag);
    if (prefix !== null) {
      valuesPerPrefix.set(prefix, (valuesPerPrefix.get(prefix) ?? 0) + 1);
    }
  }
  const plain: TagCount[] = [];
  const byPrefix = new Map<string, TagCount[]>();
  for (const t of tags) {
    const prefix = tagPrefix(t.tag);
    if (prefix === null || valuesPerPrefix.get(prefix) === 1) {
      plain.push(t);
    } else {
      byPrefix.set(prefix, [...(byPrefix.get(prefix) ?? []), t]);
    }
  }
  const groups = [...byPrefix]
    .map(([prefix, options]) => ({ prefix, options }))
    .sort((a, b) => a.prefix.localeCompare(b.prefix));
  return { plain, groups };
}

/** For each tag prefix, how many of `products` carry at least one tag with it. */
export function prefixCounts(products: Product[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const p of products) {
    for (const prefix of new Set(p.tags.map(tagPrefix))) {
      if (prefix !== null) {
        counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
      }
    }
  }
  return counts;
}

export interface TypeCount {
  type: string;
  count: number;
}

/**
 * The types present in `products`, alphabetical with Other last.
 * Pass `counted` (e.g. the products left by every other filter) to count only those; types with none stay listed at 0.
 */
export function typeCounts(products: Product[], counted: Product[] = products): TypeCount[] {
  const counts = new Map<string, number>();
  for (const p of products) {
    counts.set(typeOf(p), 0);
  }
  for (const p of counted) {
    counts.set(typeOf(p), (counts.get(typeOf(p)) ?? 0) + 1);
  }
  return [...counts]
    .map(([type, count]) => ({ type, count }))
    .sort((a, b) => (a.type === OTHER_TYPE ? 1 : b.type === OTHER_TYPE ? -1 : a.type.localeCompare(b.type)));
}
