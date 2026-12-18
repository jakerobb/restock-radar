import type { Variant } from '../api/types';
import type { Tone } from '../components/ui/tone';

export interface StatusInfo {
  label: string;
  tone: Tone;
}

/**
 * Maps the store's status string to something a person can read. A status not named here is shown as the store words it; the
 * server warns the owner the first time it sees one, so it can be added (keep in step with KnownStatus in src/internal/unistore/status.go).
 */
export function statusInfo(status: string): StatusInfo {
  switch (status) {
    case 'Available':
      return { label: 'In stock', tone: 'ok' };
    case 'SoldOut':
      return { label: 'Sold out', tone: 'bad' };
    case 'ComingSoon':
      return { label: 'Coming soon', tone: 'warn' };
    case 'PreOrderRegister':
      return { label: 'Available for pre-order', tone: 'info' };
    // Listed in the region but not sold there: the store's page sends buyers to a distributor instead.
    case 'RegionNotAvailable':
      return { label: 'Distributors only', tone: 'neutral' };
    default:
      return { label: status, tone: 'warn' };
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A date ("2027-01-31") as the store words it at a precision: "Jan 31" (date), "week of Jan 31" (week), "Jan 2027" (month), "Q1 2027" (quarter). */
function dateLabel(date: string, precision: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) {
    return null;
  }
  const [year, month, day] = [m[1], Number(m[2]), Number(m[3])];
  if (month < 1 || month > 12) {
    return null;
  }
  switch (precision) {
    case 'date':
      return `${MONTHS[month - 1]} ${day}`;
    case 'week':
      return `week of ${MONTHS[month - 1]} ${day}`;
    case 'month':
      return `${MONTHS[month - 1]} ${year}`;
    case 'quarter':
      return `Q${Math.ceil(month / 3)} ${year}`;
  }
  return null;
}

/** Today's date in the reader's time zone, as the store writes dates ("2026-12-16"). */
function isoDay(now: number): string {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * When the store expects a variant to be available, as its page words it. Up for pre-order, that is the launch date to the month ("Jan 2027");
 * otherwise what its product's tags say, which the store shows only until the date has passed ("Dec 21", "Q1 2026"). Null when it hasn't said, or
 * says it in a way not understood.
 */
export function expectedLabel(variant: Variant, now: number = Date.now()): string | null {
  const launch = variant.status === 'PreOrderRegister' ? variant.preorder?.launch_date : undefined;
  if (launch) {
    return dateLabel(launch, 'month');
  }
  const at = variant.available_from;
  if (!at || at.date < isoDay(now)) {
    return null;
  }
  return dateLabel(at.date, at.precision);
}

/**
 * What to say beside a variant's status about when it is expected and, while it is up for pre-order, how pre-orders work: "expected Jan 2027 ·
 * limit 2 · 36 h to buy when ready". Empty when there's nothing to say.
 */
export function availabilityNotes(variant: Variant, now: number = Date.now()): string[] {
  const notes: string[] = [];
  const pre = variant.status === 'PreOrderRegister' ? variant.preorder : undefined;
  if (pre?.queue_full) {
    notes.push('pre-orders full');
  }
  const expected = variant.status === 'Available' ? null : expectedLabel(variant, now);
  if (expected) {
    notes.push(`expected ${expected}`);
  }
  if (pre?.customer_cap) {
    notes.push(`limit ${pre.customer_cap}`);
  }
  if (pre?.window_hours) {
    notes.push(`${pre.window_hours} h to buy when ready`);
  }
  return notes;
}

/**
 * One line for a whole product: "In stock", "Sold out", "Coming soon" (any
 * status all its variants share), or "1 of 2 in stock" when they differ.
 */
export function summarizeVariants(variants: Variant[]): StatusInfo {
  const first = variants[0];
  if (first && variants.every((v) => v.status === first.status)) {
    return statusInfo(first.status);
  }
  if (!first) {
    return statusInfo('SoldOut');
  }
  const inStock = variants.filter((v) => v.status === 'Available').length;
  return { label: `${inStock} of ${variants.length} in stock`, tone: 'warn' };
}

/**
 * The name to show for a variant. Single-variant products come through titled
 * "Default", which says nothing, so the SKU takes its place (and isn't repeated
 * beneath it).
 */
/** True when a variant's name says nothing beyond its SKU ("Default", nothing, or the SKU itself). */
export function nameIsSku(variant: Variant): boolean {
  const { title, sku } = variantName(variant);
  return sku === undefined || title === sku;
}

export function variantName(variant: Variant): { title: string; sku?: string } {
  if (variant.title === '' || variant.title.toLowerCase() === 'default') {
    return { title: variant.sku };
  }
  return { title: variant.title, sku: variant.sku };
}
