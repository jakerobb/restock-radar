import { cleanRefs } from './compare';

// The comparison being put together, kept in this browser so it is still there after visiting other pages.

const KEY = 'restock-radar.compare';

export interface Comparison {
  /** Products as "region/slug". */
  refs: string[];
  /** Show only the rows where the products differ. */
  diff: boolean;
}

let state: Comparison | undefined;
const listeners = new Set<() => void>();

function load(): Comparison {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { p?: unknown; diff?: unknown } | null;
    const list = Array.isArray(raw?.p) ? raw.p : [];
    return { refs: cleanRefs(list.filter((x): x is string => typeof x === 'string')), diff: raw?.diff === true };
  } catch {
    // No storage (a private window, blocked site data) or a damaged value: start with an empty comparison.
    return { refs: [], diff: false };
  }
}

const read = (): Comparison => (state ??= load());

/** Replaces the comparison. It is kept in memory even when the browser won't store it. */
function commit(next: Comparison): void {
  state = next;
  try {
    localStorage.setItem(KEY, JSON.stringify({ p: next.refs, diff: next.diff }));
  } catch {
    // It lasts until the tab closes.
  }
  listeners.forEach((l) => l());
}

/** The products compared. The same array is returned until it changes, as useSyncExternalStore needs. */
export const getCompared = (): string[] => read().refs;

export const setCompared = (refs: string[]): void => commit({ ...read(), refs: cleanRefs(refs) });

export const getDiffOnly = (): boolean => read().diff;

export const setDiffOnly = (diff: boolean): void => commit({ ...read(), diff });

/** Listens for changes here and, through the storage event, from other tabs. */
export function subscribeCompare(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key !== KEY && e.key !== null) {
      return;
    }
    state = undefined;
    listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

/** For tests: forget what was loaded. */
export function resetCompareStore(): void {
  state = undefined;
  listeners.clear();
}
