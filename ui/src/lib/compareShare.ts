import type { Product } from '../api/types';
import { MAX_COMPARE, productRef } from './compare';
import { fromBase64Url, readVarint, toBase64Url, variantsByNum, writeVarint } from './plan';

// A shared comparison is a slug: for each product, the permanent number of one of its variants (which says which
// product, in which region), as a variable-length integer, in base64url. Today's prices are what is shown.

/** Longest slug we'll read; MAX_COMPARE numbers need well under this. */
const MAX_SLUG = 100;

/** A comparison as a short URL-safe slug. A product that isn't in the catalog is left out, so the slug may be empty. */
export function encodeComparison(refs: string[], products: Iterable<Product>): string {
  const byRef = new Map<string, number>();
  for (const p of products) {
    const v = p.variants[0] ?? p.retired?.[0];
    if (v) {
      byRef.set(productRef(p), v.num);
    }
  }
  const bytes: number[] = [];
  for (const ref of refs) {
    const num = byRef.get(ref);
    if (num !== undefined) {
      writeVarint(bytes, num);
    }
  }
  return toBase64Url(bytes);
}

/** The inverse, with how many of its numbers the catalog doesn't have. Null when the slug isn't one we made. */
export function decodeComparison(
  slug: string,
  products: Iterable<Product>,
): { refs: string[]; unknown: number } | null {
  if (slug === '' || slug.length > MAX_SLUG || !/^[A-Za-z0-9_-]+$/.test(slug)) {
    return null;
  }
  let bytes: number[];
  try {
    bytes = fromBase64Url(slug);
  } catch {
    return null;
  }
  const byNum = variantsByNum(products);
  const refs = new Set<string>();
  let unknown = 0;
  for (let at = 0; at < bytes.length && refs.size + unknown < MAX_COMPARE;) {
    const num = readVarint(bytes, at);
    if (!num || num.value < 1) {
      return null;
    }
    at = num.next;
    const target = byNum.get(num.value);
    if (target) {
      refs.add(target.ref);
    } else {
      unknown++;
    }
  }
  return { refs: [...refs], unknown };
}
