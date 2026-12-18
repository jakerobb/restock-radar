import { ApiError } from './errors';

/*
 * The public site's data: the snapshot the server publishes (src/internal/publish), read in place of the API.
 * latest.json names the newest snapshot's index, which says which snapshot holds each file, at
 * snap/<holder>/<path>. Every file but latest.json is immutable, so the browser keeps them.
 *
 * Everything is read from one snapshot at a time, so the pages agree with each other (the history charts draw
 * what hasn't changed from products.json). A newer one is taken up only by checkForNewSnapshot, after which
 * what was read is read again.
 */

interface Pointer {
  snapshot: string;
  index: string;
}

interface Index {
  files: Record<string, string[]>;
}

interface Snapshot {
  id: string;
  /** Where each file is, by its path in the snapshot. */
  where: Promise<Map<string, string>>;
}

let current: Snapshot | undefined;

/** Told when the page moves to a newer snapshot, so what was read from the old one can be read again. */
const listeners = new Set<() => void>();

/** Calls `listener` whenever the page moves to a newer snapshot; returns what stops that. */
export function onNewSnapshot(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

async function getJSON<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    throw new ApiError(`Couldn't read the published data (${res.status})`, res.status);
  }
  return (await res.json()) as T;
}

/** latest.json, asked of the CDN rather than the browser's cache, which could otherwise keep it for 30 seconds more. */
const readPointer = () => getJSON<Pointer>('/latest.json', { cache: 'no-cache' });

function open(ptr: Pointer): Snapshot {
  const snap: Snapshot = {
    id: ptr.snapshot,
    where: getJSON<Index>(`/${ptr.index}`).then((idx) => {
      const where = new Map<string, string>();
      for (const [holder, paths] of Object.entries(idx.files)) {
        for (const path of paths) {
          where.set(path, `/snap/${holder}/${path}`);
        }
      }
      return where;
    }),
  };
  // One whose index can't be read is forgotten, so the next read tries again.
  snap.where.catch(() => {
    if (current === snap) {
      current = undefined;
    }
  });
  return snap;
}

/** The first reads of a page share one request for latest.json. */
let opening: Promise<Snapshot> | undefined;

async function snapshot(): Promise<Snapshot> {
  if (current) {
    return current;
  }
  opening ??= readPointer()
    .then((ptr) => (current ??= open(ptr)))
    .finally(() => {
      opening = undefined;
    });
  return opening;
}

/**
 * Reads latest.json and moves to the snapshot it names, if that is newer than the one being read, telling the
 * onNewSnapshot listeners. True when it moved. Snapshot ids sort by time, so a CDN edge that hasn't seen the
 * newest pointer yet can't move the page back.
 */
export async function checkForNewSnapshot(): Promise<boolean> {
  if (!current) {
    await snapshot();
    return false;
  }
  const ptr = await readPointer();
  if (ptr.snapshot <= current.id) {
    return false;
  }
  current = open(ptr);
  for (const listener of listeners) {
    listener();
  }
  return true;
}

/**
 * Which of a snapshot's files answers an API request, as the LAN build makes it: undefined for one the snapshot
 * doesn't answer. The server writes the files the same way (documents() in src/internal/publish/publish.go).
 */
export function snapshotPath(apiPath: string): string | undefined {
  const url = new URL(apiPath, 'https://api.invalid');
  const path = url.pathname.split('/').map(decodeURIComponent).join('/');
  if (!path.startsWith('/v1/')) {
    return undefined;
  }
  if (path === '/v1/history') {
    const days = url.searchParams.get('days');
    return days && /^\d+$/.test(days) ? `v1/history-${days}.json` : undefined;
  }
  if (url.search) {
    return undefined;
  }
  return `${path.slice(1)}.json`;
}

/** What an API request answers, read from the snapshot being read; a 404 for what the public site doesn't have. */
export async function readSnapshot<T>(apiPath: string): Promise<T> {
  const path = snapshotPath(apiPath);
  if (path === undefined) {
    throw notHere();
  }
  try {
    return await readFile<T>(path);
  } catch (e) {
    // The server keeps only the last few snapshots, so one a page has sat open on can be gone. Then the newest is
    // read instead, and the listeners read everything else again from it.
    if (e instanceof ApiError && e.status === 404 && (await checkForNewSnapshot())) {
      return readFile<T>(path);
    }
    throw e;
  }
}

async function readFile<T>(path: string): Promise<T> {
  const where = (await (await snapshot()).where).get(path);
  if (!where) {
    throw notHere();
  }
  return getJSON<T>(where);
}

const notHere = () => new ApiError("That isn't on the public site", 404);

/** Forgets the snapshot being read and the listeners; for tests. */
export function resetSnapshot() {
  current = undefined;
  opening = undefined;
  listeners.clear();
}
