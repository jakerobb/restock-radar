import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Restock } from '../api/types';
import { about, stockSummary } from './stockSummary';

// The cases the server's StockSummary runs too (src/internal/store/restocks_test.go): the two must agree.
// Read from the repository, so the tests run from ui/ in a full checkout.
interface CaseRestock {
  ago: string;
  lasted?: string;
  ended?: string;
  inferred?: boolean;
  launch?: boolean;
}
interface Case {
  name: string;
  tracked: string;
  restocks: CaseRestock[];
  region?: CaseRestock[];
  want: string;
}
const shared = JSON.parse(
  readFileSync(resolve(process.cwd(), '../src/internal/store/testdata/stock_summary.json'), 'utf8'),
) as {
  now: string;
  cases: Case[];
};

/** A whole number of minutes, hours or days ("20m", "5h", "3d"), in ms. */
function span(s: string): number {
  const unit = { m: 60_000, h: 3_600_000, d: 86_400_000 }[s.at(-1)!];
  if (!unit) {
    throw new Error(`bad duration ${s}`);
  }
  return Number(s.slice(0, -1)) * unit;
}

const now = Date.parse(shared.now);

function restocks(list: CaseRestock[] = []): Restock[] {
  return list.map((r) => {
    const at = now - span(r.ago);
    const out: Restock = { at: new Date(at).toISOString() };
    if (r.lasted) {
      out.ended_at = new Date(at + span(r.lasted)).toISOString();
      out.ended_status = r.ended ?? 'SoldOut';
    }
    if (r.inferred) {
      out.inferred = true;
    }
    if (r.launch) {
      out.launch = true;
    }
    return out;
  });
}

describe('stockSummary', () => {
  it.each(shared.cases)('$name', (c) => {
    expect(stockSummary(now, now - span(c.tracked), restocks(c.restocks), restocks(c.region))).toBe(c.want);
  });
});

describe('about', () => {
  it.each([
    [4, 'a few minutes'],
    [7, 'about 7 minutes'],
    [23, 'about 25 minutes'],
    [80, 'about 80 minutes'],
    [100, 'about 2 hours'],
    [30 * 60, 'about 30 hours'],
    [50 * 60, 'about 2 days'],
    [(14 * 24 + 13) * 60, 'about 15 days'],
  ])('%i minutes is %s', (minutes, want) => {
    expect(about(minutes * 60_000)).toBe(want);
  });
});
