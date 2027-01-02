// The quick check of the public site (README.md): what can be told from a few
// requests, made every 5 minutes. A 200 says little here: the site answers any
// path without a file extension with index.html, so each answer is read.

export interface Options {
  /** The site, without a trailing slash. */
  site: string;
  /** The time to judge ages against. */
  now?: Date;
}

/** latest.json may be this old. The server publishes every 5 minutes or so, and retries a failure within 15. */
export const MAX_SNAPSHOT_MINUTES = 30;
/** A region read every cycle may go this long unread; a slower one, as long as the status page allows it. */
export const MIN_REGION_MINUTES = 60;
/** Fewer products than this, of over 4,000, means the data is broken, not that the store dropped some. */
export const MIN_PRODUCTS = 1_000;
/** Snapshot files every page needs, beside status.json. */
const CORE_FILES = ['v1/products.json', 'v1/derived.json', 'v1/history-30.json'];

const TIMEOUT_MS = 10_000;

const minutes = (ms: number) => Math.round(ms / 60_000);

const message = (err: unknown): string => {
  if (!(err instanceof Error)) {
    return String(err);
  }
  // fetch says only "fetch failed"; why is in its cause.
  return err.cause instanceof Error ? `${err.message}: ${err.cause.message}` : err.message;
};

async function get(url: string, init: RequestInit = {}): Promise<Response> {
  return fetch(url, {
    ...init,
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { 'User-Agent': 'restock-radar-monitor', ...init.headers },
  });
}

async function expectOK(url: string, type: string, init?: RequestInit): Promise<Response> {
  const res = await get(url, init);
  if (res.status !== 200) {
    throw new Error(`answered ${res.status}`);
  }
  const got = res.headers.get('content-type') ?? 'no content type';
  if (!got.includes(type)) {
    throw new Error(`is ${got}, not ${type}`);
  }
  return res;
}

/** How long ago a time was, in ms. Throws for anything that isn't one. */
function age(iso: unknown, now: Date): number {
  const t = typeof iso === 'string' ? Date.parse(iso) : NaN;
  if (Number.isNaN(t)) {
    throw new Error(`has ${JSON.stringify(iso)} where a time should be`);
  }
  return now.getTime() - t;
}

/** The page loads, and so do the script and styles it names. */
async function checkPage({ site }: Options): Promise<string[]> {
  const html = await (await expectOK(`${site}/`, 'text/html')).text();
  const script = /<script[^>]+src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1];
  const style = /<link[^>]+href="(\/assets\/[^"]+\.css)"/.exec(html)?.[1];
  if (!html.includes('id="root"') || !script || !style) {
    throw new Error("isn't the web app's page");
  }
  const problems: string[] = [];
  for (const [path, type] of [
    [script, 'javascript'],
    [style, 'css'],
  ] as const) {
    try {
      await expectOK(site + path, type, { method: 'HEAD' });
    } catch (err) {
      problems.push(`${path} ${message(err)}`);
    }
  }
  return problems;
}

interface Region {
  region: string;
  products: number;
  last_check: string | null;
  overdue_after_seconds: number;
}

/** The newest snapshot is recent and whole, and every region in it has been read recently. */
async function checkData({ site, now = new Date() }: Options): Promise<string[]> {
  const latest = (await (await expectOK(`${site}/latest.json`, 'json')).json()) as {
    generated_at?: unknown;
    index?: unknown;
  };
  const problems: string[] = [];
  const old = minutes(age(latest.generated_at, now));
  if (old > MAX_SNAPSHOT_MINUTES) {
    problems.push(`the data is ${old} minutes old: nothing has been published since ${String(latest.generated_at)}`);
  }
  if (typeof latest.index !== 'string') {
    throw new Error("names no index, so the site can't load its data");
  }

  const index = (await (await expectOK(`${site}/${latest.index}`, 'json')).json()) as {
    files?: Record<string, string[]>;
  };
  const where = new Map<string, string>();
  for (const [holder, paths] of Object.entries(index.files ?? {})) {
    for (const path of paths) {
      where.set(path, `${site}/snap/${holder}/${path}`);
    }
  }
  const locate = (path: string): string => {
    const url = where.get(path);
    if (!url) {
      throw new Error("isn't in the snapshot");
    }
    return url;
  };

  for (const path of CORE_FILES) {
    try {
      await expectOK(locate(path), 'json', { method: 'HEAD' });
    } catch (err) {
      problems.push(`${path} ${message(err)}`);
    }
  }

  try {
    const status = (await (await expectOK(locate('v1/status.json'), 'json')).json()) as {
      products: number;
      by_region: Region[];
    };
    if (!(status.products >= MIN_PRODUCTS)) {
      problems.push(`only ${status.products} products are listed`);
    }
    problems.push(...checkRegions(status.by_region, now));
  } catch (err) {
    problems.push(`v1/status.json ${message(err)}`);
  }
  return problems;
}

/**
 * Regions nothing has been read from lately: the store may be refusing the
 * server, which goes on publishing. It goes by each region's newest check, not
 * its count of overdue variants, since one the store has dropped stays overdue.
 */
export function checkRegions(regions: Region[], now: Date): string[] {
  if (regions.length === 0) {
    return ['no region is listed'];
  }
  return regions.flatMap((r) => {
    if (!(r.products > 0)) {
      return [`region ${r.region} has no products`];
    }
    if (r.last_check === null) {
      return [`region ${r.region} has never been read`];
    }
    const unread = minutes(age(r.last_check, now));
    const limit = Math.max(r.overdue_after_seconds / 60, MIN_REGION_MINUTES);
    return unread > limit ? [`region ${r.region} hasn't been read from the store for ${unread} minutes`] : [];
  });
}

/**
 * The subscriber service and its database answer. An ID nobody has is looked up
 * in the database before it is refused, and nothing is written.
 */
async function checkAPI({ site }: Options): Promise<string[]> {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  const id = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => alphabet[b % 32]).join('');
  const res = await get(`${site}/api/v1/subscriber`, { headers: { Authorization: `Bearer ${id}` } });
  const body = await res.text();
  let code: unknown;
  try {
    code = (JSON.parse(body) as { error?: unknown }).error;
  } catch {
    // Not the service's answer; reported below.
  }
  return res.status === 401 && code === 'unknown_id'
    ? []
    : [`answered ${res.status} ${body.slice(0, 200)}, not 401 unknown_id`];
}

/** Runs every check, whatever the others find. Returns what is wrong: nothing, when the site is fine. */
export async function quickCheck(options: Options): Promise<string[]> {
  const run = async (name: string, check: (o: Options) => Promise<string[]>): Promise<string[]> => {
    try {
      return (await check(options)).map((p) => `${name}: ${p}`);
    } catch (err) {
      return [`${name}: ${message(err)}`];
    }
  };
  const found = await Promise.all([run('Page', checkPage), run('Data', checkData), run('Subscriber API', checkAPI)]);
  return found.flat();
}
