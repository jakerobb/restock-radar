import { describe, expect, it } from 'vitest';
import { setDrives, shareDrives, type DriveNeed } from './drives';
import type { PlanLine } from './plan';

const line = (ref: string, qty: number, owned?: number): PlanLine => ({
  ref,
  sku: ref.split('/')[1]!.toUpperCase(),
  qty,
  addedCents: null,
  ...(owned ? { owned } : {}),
});
const DRIVES = ['us/hdd-4', 'us/hdd-8'];
const nvr = (key: string, qty: number, bays: number): DriveNeed => ({ key, qty, bays, refs: DRIVES });
const key = (l: PlanLine) => `${l.ref}:${l.sku}`;

describe('sharing drives among NVRs', () => {
  it('gives a lone NVR every drive, whatever its bays', () => {
    const plan = [line('us/unvr', 1), line('us/hdd-4', 6), line('us/hdd-8', 1)];
    expect(shareDrives(plan, [nvr('a', 1, 4)]).get('a')).toEqual([
      { key: 'us/hdd-4:HDD-4', qty: 6 },
      { key: 'us/hdd-8:HDD-8', qty: 1 },
    ]);
  });

  it('fills each NVR in plan order, the last taking what is left', () => {
    const plan = [line('us/hdd-4', 10), line('us/hdd-8', 2)];
    const shares = shareDrives(plan, [nvr('a', 2, 4), nvr('b', 1, 4)]);
    expect(shares.get('a')).toEqual([{ key: 'us/hdd-4:HDD-4', qty: 8 }]);
    expect(shares.get('b')).toEqual([
      { key: 'us/hdd-4:HDD-4', qty: 2 },
      { key: 'us/hdd-8:HDD-8', qty: 2 },
    ]);
  });

  it("leaves drives an NVR can't use to one that can", () => {
    const plan = [line('us/hdd-4', 4), line('ca/hdd-4', 4)];
    const shares = shareDrives(plan, [nvr('a', 1, 4), { key: 'b', qty: 1, bays: 2, refs: ['ca/hdd-4'] }]);
    expect(shares.get('a')).toEqual([{ key: 'us/hdd-4:HDD-4', qty: 4 }]);
    expect(shares.get('b')).toEqual([{ key: 'ca/hdd-4:HDD-4', qty: 4 }]);
  });

  it('gives an NVR none when the plan has none', () => {
    expect(shareDrives([line('us/unvr', 1)], [nvr('a', 1, 4)]).get('a')).toEqual([]);
  });
});

describe('setting one NVR’s drives', () => {
  const A = 'us/unvr:UNVR';
  const B = 'us/unvr-pro:UNVR-PRO';
  const two = [nvr(A, 1, 4), nvr(B, 1, 7)];
  const shared = [line('us/unvr', 1), line('us/unvr-pro', 1), line('us/hdd-4', 11)];
  const after = (plan: PlanLine[]) => {
    const s = shareDrives(plan, two);
    return { a: s.get(A), b: s.get(B) };
  };

  it('changes only the later NVR’s share of a shared line, putting its new drives just after it', () => {
    const next = setDrives(shared, two, B, line('us/hdd-8', 7));
    expect(next.map(key)).toEqual(['us/unvr:UNVR', 'us/unvr-pro:UNVR-PRO', 'us/hdd-8:HDD-8', 'us/hdd-4:HDD-4']);
    expect(after(next)).toEqual({ a: [{ key: 'us/hdd-4:HDD-4', qty: 4 }], b: [{ key: 'us/hdd-8:HDD-8', qty: 7 }] });
  });

  it('changes only the earlier NVR’s share of a shared line, putting its new drives just after it', () => {
    const next = setDrives(shared, two, A, line('us/hdd-8', 4));
    expect(next.map(key)).toEqual(['us/unvr:UNVR', 'us/hdd-8:HDD-8', 'us/unvr-pro:UNVR-PRO', 'us/hdd-4:HDD-4']);
    expect(after(next)).toEqual({ a: [{ key: 'us/hdd-8:HDD-8', qty: 4 }], b: [{ key: 'us/hdd-4:HDD-4', qty: 7 }] });
  });

  it('leaves a later NVR’s drives to it when an earlier one has none', () => {
    const plan = [line('us/unvr', 1), line('us/unvr-pro', 1), line('us/hdd-4', 7)];
    expect(after(plan)).toEqual({ a: [], b: [{ key: 'us/hdd-4:HDD-4', qty: 7 }] });
  });

  it('gives an earlier NVR that had none drives of its own', () => {
    const plan = [line('us/unvr', 1), line('us/unvr-pro', 1), line('us/hdd-4', 7)];
    const next = setDrives(plan, two, A, line('us/hdd-8', 4));
    expect(after(next)).toEqual({ a: [{ key: 'us/hdd-8:HDD-8', qty: 4 }], b: [{ key: 'us/hdd-4:HDD-4', qty: 7 }] });
  });

  it('takes a lone NVR’s line out and puts the new one in its place', () => {
    const plan = [line('us/unvr', 1), line('us/hdd-4', 8), line('us/ap', 1)];
    expect(setDrives(plan, [nvr(A, 1, 4)], A, line('us/hdd-8', 4)).map(key)).toEqual([
      'us/unvr:UNVR',
      'us/hdd-8:HDD-8',
      'us/ap:AP',
    ]);
  });

  it('adds to the line already there for the drives chosen', () => {
    const next = setDrives(shared, two, A, line('us/hdd-4', 2));
    expect(next.find((l) => l.ref === 'us/hdd-4')?.qty).toBe(9);
  });

  it('removes its share for none, keeping what is owned within what is left', () => {
    const plan = [line('us/hdd-4', 11, 9)];
    expect(setDrives(plan, two, A, null)).toEqual([line('us/hdd-4', 7, 7)]);
  });

  it('adds drives just after an NVR that had none', () => {
    const plan = [line('us/unvr', 1), line('us/ap', 1)];
    expect(setDrives(plan, [nvr(A, 1, 4)], A, line('us/hdd-8', 2)).map(key)).toEqual([
      'us/unvr:UNVR',
      'us/hdd-8:HDD-8',
      'us/ap:AP',
    ]);
  });
});
