import type { SpecEntry } from '../api/types';
import type { CompareLine, CompareSection } from './compare';

// The store's published specification (with corrections), lined up across products: every section and entry any of
// them has, in the order the store lists them.

/** What is shown for an entry a product's specification doesn't have. */
const NOT_LISTED = '–';

/** An entry of a section, or a group's heading with the entries under it. */
interface Item {
  label: string;
  /** What each product has, by its position; sparse. */
  values: (string[] | undefined)[];
  children: Item[];
}

const normal = (label: string): string => label.trim().toLowerCase();

/** The item of this name, adding it after the one the same product listed before it, so the store's order is kept. */
function place(list: Item[], label: string, after: Item | undefined): Item {
  const found = list.find((x) => normal(x.label) === normal(label));
  if (found) {
    return found;
  }
  const item: Item = { label: label.trim(), values: [], children: [] };
  list.splice(after ? list.indexOf(after) + 1 : 0, 0, item);
  return item;
}

/** The text of an entry: yes or no for a feature, and the value without the store's markup otherwise, with its footnote. */
function texts(e: SpecEntry): string[] {
  const value =
    e.kind === 'flag' ? (e.value === 'true' ? 'Yes' : 'No') : (e.value ?? '').replace(/<[^>]*>/g, '').trim();
  return [value, e.note ? `(${e.note})` : ''].filter(Boolean);
}

/** Two cells read the same however the store spaced, dashed or quoted them ("37-57V DC" and "37—57V DC", 1/1.8" and 1/1.8”). */
const sameness = (cell: string[] | null): string =>
  cell === null
    ? '?'
    : cell
        .join('\n')
        .toLowerCase()
        .replace(/[‐-―−]/g, '-')
        .replace(/[“”″]/g, '"')
        .replace(/[‘’′]/g, "'")
        .replace(/[º˚]/g, '°')
        .replace(/\s+/g, '');

/**
 * Each product's specification entries, as sections of lines. A product with none (not collected, or not read) shows
 * as unknown; one that has a specification without an entry shows a dash for it.
 */
export function buildSpecSections(specs: (SpecEntry[] | undefined)[]): CompareSection[] {
  const sections: { title: string; items: Item[] }[] = [];
  specs.forEach((entries, i) => {
    // The grid summary repeats entries of the other sections.
    const own = (entries ?? []).filter((e) => e.section_type !== 'Overview');
    const last = new Map<Item[], Item>();
    const take = (list: Item[], label: string) => {
      const item = place(list, label, last.get(list));
      last.set(list, item);
      return item;
    };
    let previous = -1;
    for (const e of own) {
      let section = sections.find((s) => s.title === e.section);
      if (!section) {
        section = { title: e.section, items: [] };
        sections.splice(previous + 1, 0, section);
      }
      previous = sections.indexOf(section);
      const group = e.parent_id
        ? own.find((g) => g.kind === 'group' && g.section === e.section && g.feature_id === e.parent_id)
        : undefined;
      const list = group ? take(section.items, group.label).children : section.items;
      const item = take(list, e.label);
      if (e.kind !== 'group') {
        item.values[i] = [...(item.values[i] ?? []), ...texts(e)];
      }
    }
  });

  const line = (id: string, item: Item, group?: string): CompareLine => {
    const cells = specs.map((entries, i) => item.values[i] ?? (entries?.length ? [NOT_LISTED] : null));
    return {
      id,
      label: item.label,
      group,
      cells,
      best: cells.map(() => false),
      differs: new Set(cells.map(sameness)).size > 1,
    };
  };
  return sections.flatMap(({ title, items }) => {
    const lines = items.flatMap((item) => [
      ...(item.values.length > 0 ? [line(`${title}/${item.label}`, item)] : []),
      ...item.children.map((c) => line(`${title}/${item.label}/${c.label}`, c, item.label)),
    ]);
    return lines.length > 0 ? [{ title, lines }] : [];
  });
}

/** The published entries that say what a computed line already does, by label: the computed line's id. */
const REPEATS: Record<string, string> = { 'max. power consumption': 'power_draw_max_w', 'power method': 'power' };

/**
 * Puts the specification after the computed sections, without saying anything twice. Where both have a number to
 * compare, the computed line stays, as it marks the best; for dimensions the published text stays, as it says more
 * (a round product's diameter). Published mounting ("Ceiling, Wall") and the computed rack mounting become one line:
 * the store's words where it has them, and whether it fits a rack where it doesn't.
 */
export function withSpecs(computed: CompareSection[], published: CompareSection[]): CompareSection[] {
  const shown = new Map(computed.flatMap((s) => s.lines).map((l) => [l.id, l]));
  const listed = (l: CompareLine, i: number) => l.cells[i] !== null && l.cells[i]![0] !== NOT_LISTED;
  /** True when `by` has something for every product that `l` does. */
  const covers = (by: CompareLine, l: CompareLine) => l.cells.every((_, i) => !listed(l, i) || by.cells[i] !== null);

  const rack = shown.get('rack');
  let dims: CompareLine | undefined;
  let mounting: CompareLine | undefined;
  const rest = published.flatMap((s) => {
    const lines = s.lines.filter((l) => {
      if (l.group) {
        return true;
      }
      if (normal(l.label) === 'dimensions') {
        dims ??= l;
      }
      if (rack && !mounting && normal(l.label) === 'mounting') {
        mounting = l;
        return false;
      }
      const by = shown.get(REPEATS[normal(l.label)] ?? '');
      return !by || !covers(by, l);
    });
    return lines.length > 0 ? [{ ...s, lines }] : [];
  });
  const computedDims = shown.get('dims');
  const dropDims = computedDims && dims && computedDims.cells.every((c, i) => c === null || listed(dims!, i));
  const merged = (l: CompareLine): CompareLine => {
    if (!mounting || l !== rack) {
      return l;
    }
    const cells = l.cells.map((c, i) => (listed(mounting!, i) ? mounting!.cells[i]! : c));
    return { ...l, cells, differs: new Set(cells.map(sameness)).size > 1 };
  };
  const kept = computed.flatMap((s) => {
    const lines = s.lines.filter((l) => !(dropDims && l.id === 'dims')).map(merged);
    return lines.length > 0 ? [{ ...s, lines }] : [];
  });
  return [...kept, ...rest];
}
