import { addLine, lineKey, MAX_LINES, type PlanLine } from './plan';

/** A line with drive bays (an NVR), as many of it as the plan has, and the products that can fill them. */
export interface DriveNeed {
  key: string;
  qty: number;
  bays: number;
  refs: string[];
}

/** Some of a drive line, by its key: what one line with bays has of it. */
export interface DriveShare {
  key: string;
  qty: number;
}

/**
 * Shares the plan's drive lines among the lines with bays, which nothing records, so that two NVRs don't both claim
 * (and wipe) the same drives. A drive line is first of all for the nearest NVR above it that can take it (setDrives
 * puts an NVR's drives just after it), else for the first that can. Each NVR takes from its own lines as many as fill
 * its bays; what is left goes to the others, in plan order, to fill theirs (two NVRs choosing the same size share
 * one line); and what is left after that stays with the NVR the line is for, so a lone NVR has every drive.
 */
export function shareDrives(plan: PlanLine[], needs: DriveNeed[]): Map<string, DriveShare[]> {
  const at = new Map(plan.map((l, i) => [lineKey(l), i]));
  const usable = (need: DriveNeed, l: PlanLine) => need.refs.includes(l.ref);
  const drives = plan.filter((l) => needs.some((n) => usable(n, l)));
  const ownerOf = new Map(
    drives.map((l) => {
      const pos = at.get(lineKey(l))!;
      const above = needs
        .filter((n) => usable(n, l) && (at.get(n.key) ?? Infinity) < pos)
        .sort((a, b) => at.get(b.key)! - at.get(a.key)!)[0];
      return [lineKey(l), (above ?? needs.find((n) => usable(n, l))!).key];
    }),
  );
  const left = new Map(drives.map((l) => [lineKey(l), l.qty]));
  const got = new Map(needs.map((n) => [n.key, new Map<string, number>()]));
  const give = (need: DriveNeed, l: PlanLine, most: number) => {
    const key = lineKey(l);
    const n = Math.min(most, left.get(key)!);
    if (n <= 0) {
      return 0;
    }
    const mine = got.get(need.key)!;
    mine.set(key, (mine.get(key) ?? 0) + n);
    left.set(key, left.get(key)! - n);
    return n;
  };
  const room = (need: DriveNeed) => need.bays * need.qty - [...got.get(need.key)!.values()].reduce((a, b) => a + b, 0);
  for (const need of needs) {
    for (const l of drives) {
      if (ownerOf.get(lineKey(l)) === need.key) {
        give(need, l, room(need));
      }
    }
  }
  for (const need of needs) {
    for (const l of drives) {
      if (usable(need, l)) {
        give(need, l, room(need));
      }
    }
  }
  for (const l of drives) {
    give(
      needs.find((n) => n.key === ownerOf.get(lineKey(l)))!,
      l,
      Infinity,
    );
  }
  return new Map(
    needs.map((n) => [
      n.key,
      drives.flatMap((l) =>
        got.get(n.key)!.has(lineKey(l)) ? [{ key: lineKey(l), qty: got.get(n.key)!.get(lineKey(l))! }] : [],
      ),
    ]),
  );
}

/**
 * Gives one of the lines with bays (`key`, among `needs`) other drives, or none with null: its share comes off the
 * drive lines (a line left with none goes), and the new drives go into the line already there for them, else just
 * after the NVR (so that they are its own; see shareDrives), else at the end.
 */
export function setDrives(plan: PlanLine[], needs: DriveNeed[], key: string, line: PlanLine | null): PlanLine[] {
  const taken = new Map((shareDrives(plan, needs).get(key) ?? []).map((s) => [s.key, s.qty]));
  const next = plan.flatMap((l) => {
    const qty = l.qty - (taken.get(lineKey(l)) ?? 0);
    if (qty === l.qty) {
      return [l];
    }
    return qty > 0 ? [{ ...l, qty, ...(l.owned ? { owned: Math.min(l.owned, qty) } : {}) }] : [];
  });
  if (!line) {
    return next;
  }
  const at = next.findIndex((l) => lineKey(l) === key);
  if (at < 0 || next.some((l) => lineKey(l) === lineKey(line))) {
    return addLine(next, line);
  }
  return next.length >= MAX_LINES ? next : [...next.slice(0, at + 1), line, ...next.slice(at + 1)];
}
