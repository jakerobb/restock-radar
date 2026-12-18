/** A plan line, with the products its own choices put in the plan beside it: an NVR's drives, a switch's adapter, a gateway's SSD. */
export interface Attachable {
  key: string;
  ref: string;
  title: string;
  /** The products (by ref) this line's pickers add; any line of one of them belongs to this line. */
  adds: string[];
}

/** A line where the list shows it, and the titles of the lines it belongs to when it is shown under one of them. */
export interface Placed<T> {
  item: T;
  for: string[];
}

/**
 * Orders a plan's lines for display, with each line that belongs to another directly under it: the stored order is
 * kept otherwise, so share links and stored plans are unchanged. A line serving several (one adapter product chosen
 * for two switches) goes under the first of them, and `for` names them all. A line that others belong to always stays
 * at the top level, so two products that each list the other can't hide each other.
 */
export function groupAttached<T extends Attachable>(items: T[]): Placed<T>[] {
  const parents = new Map<string, T[]>();
  for (const p of items) {
    for (const c of items) {
      if (c !== p && p.adds.includes(c.ref)) {
        parents.set(c.key, [...(parents.get(c.key) ?? []), p]);
      }
    }
  }
  const hasChildren = new Set([...parents.values()].flat().map((p) => p.key));
  const attached = (c: T) => (parents.get(c.key)?.length ?? 0) > 0 && !hasChildren.has(c.key);
  const out: Placed<T>[] = [];
  for (const item of items) {
    if (attached(item)) {
      continue;
    }
    out.push({ item, for: [] });
    for (const c of items) {
      if (attached(c) && parents.get(c.key)![0] === item) {
        out.push({ item: c, for: [...new Set(parents.get(c.key)!.map((p) => p.title))] });
      }
    }
  }
  return out;
}

/** "UNVR", "UNVR and UNAS Pro", "UNVR, UNAS Pro and UNVR Pro". */
export function listTitles(titles: string[]): string {
  return titles.length < 2 ? (titles[0] ?? '') : `${titles.slice(0, -1).join(', ')} and ${titles[titles.length - 1]}`;
}
