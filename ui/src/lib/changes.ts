import { formatMoney } from './format';
import type { ChangeEvent, VariantState } from './history';
import { statusInfo } from './status';

const unlisted = (s: VariantState) => s.status === '' && s.cents === null;

/** What changed in an event, one line for each thing. */
export function describeChange({ before, after, reason }: ChangeEvent, currency: string): string[] {
  const money = (cents: number | null) => (cents === null ? 'no price' : formatMoney(cents, currency));
  if (unlisted(after)) {
    return ['No longer listed'];
  }
  if (unlisted(before)) {
    const now = [after.status && statusInfo(after.status).label, after.cents !== null && money(after.cents)];
    return [`Listed again: ${now.filter(Boolean).join(', ')}`];
  }
  const lines: string[] = [];
  // An empty status means the stock wasn't observed (imported price history).
  if (after.status !== '' && before.status !== after.status) {
    const label = statusInfo(after.status).label;
    lines.push(before.status === '' ? `Stock: ${label}` : `Stock: ${statusInfo(before.status).label} → ${label}`);
  }
  if (before.cents !== after.cents) {
    lines.push(`Price: ${money(before.cents)} → ${money(after.cents)}`);
  } else if (before.base !== after.base) {
    lines.push(`Price before surcharges: ${money(before.base)} → ${money(after.base)}`);
  }
  if (reason) {
    lines.push(reason);
  }
  return lines;
}
