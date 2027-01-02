import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import { checkRegions, quickCheck } from './checks.ts';

// The quick check against a made-up site, broken one way at a time.

const now = new Date('2027-01-02T12:00:00Z');
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();

type Answer = [status: number, type: string, body: string];
const json = (body: unknown, status = 200): Answer => [status, 'application/json', JSON.stringify(body)];
const page: Answer = [
  200,
  'text/html; charset=utf-8',
  '<script type="module" crossorigin src="/assets/index-a.js"></script>' +
    '<link rel="stylesheet" crossorigin href="/assets/index-a.css"><div id="root"></div>',
];
const region = (id: string, lastCheck: string | null = ago(5), overdueAfter = 900) => ({
  region: id,
  products: 500,
  last_check: lastCheck,
  overdue_after_seconds: overdueAfter,
});

const healthy = (): Record<string, Answer> => ({
  '/': page,
  '/assets/index-a.js': [200, 'text/javascript', ''],
  '/assets/index-a.css': [200, 'text/css', ''],
  '/latest.json': json({ schema: 1, generated_at: ago(5), index: 'snap/2/index.json' }),
  '/snap/2/index.json': json({
    files: { 2: ['v1/products.json', 'v1/status.json'], 1: ['v1/derived.json', 'v1/history-30.json'] },
  }),
  '/snap/2/v1/products.json': json([]),
  '/snap/2/v1/status.json': json({ products: 4155, by_region: [region('us'), region('eu', ago(20), 10_800)] }),
  '/snap/1/v1/derived.json': json([]),
  '/snap/1/v1/history-30.json': json([]),
  '/api/v1/subscriber': json({ error: 'unknown_id' }, 401),
});

let answers: Record<string, Answer>;
let server: Server;
let site: string;
let authorization: string | undefined;

before(async () => {
  server = createServer((req, res) => {
    if (req.url === '/api/v1/subscriber') {
      authorization = req.headers.authorization;
    }
    // As the real site does, a path without an extension is the page.
    const [status, type, body] = answers[req.url!] ?? (/\.\w+$/.test(req.url!) ? [404, 'text/plain', ''] : page);
    res.writeHead(status, { 'Content-Type': type }).end(req.method === 'HEAD' ? undefined : body);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  site = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());
beforeEach(() => {
  answers = healthy();
});

const problems = () => quickCheck({ site, now });

test('a healthy site has no problems', async () => {
  assert.deepEqual(await problems(), []);
  assert.match(authorization ?? '', /^Bearer [a-z2-7]{32}$/);
});

const broken: [name: string, changes: Record<string, Answer>, expected: RegExp[]][] = [
  ['the page is an error', { '/': [503, 'text/html', ''] }, [/^Page: answered 503$/]],
  ['the page is something else', { '/': [200, 'text/html', '<h1>Parked</h1>'] }, [/^Page: isn't the web app's page$/]],
  [
    'the script is missing',
    { '/assets/index-a.js': [404, 'text/plain', ''] },
    [/^Page: \/assets\/index-a\.js answered 404$/],
  ],
  ['the script is the page', { '/assets/index-a.js': page }, [/index-a\.js is text\/html.*, not javascript$/]],
  [
    'nothing has been published',
    { '/latest.json': json({ generated_at: ago(45), index: 'snap/2/index.json' }) },
    [/^Data: the data is 45 minutes old/],
  ],
  [
    'latest.json has no time',
    { '/latest.json': json({ index: 'snap/2/index.json' }) },
    [/^Data: has undefined where a time/],
  ],
  ['latest.json names no index', { '/latest.json': json({ generated_at: ago(5) }) }, [/^Data: names no index/]],
  ['latest.json is the page', { '/latest.json': page }, [/^Data: is text\/html.*, not json$/]],
  ['the index is gone', { '/snap/2/index.json': [404, 'text/plain', ''] }, [/^Data: answered 404$/]],
  [
    'a data file is gone',
    { '/snap/1/v1/derived.json': [404, 'text/plain', ''] },
    [/^Data: v1\/derived\.json answered 404$/],
  ],
  [
    'the index leaves files out',
    { '/snap/2/index.json': json({ files: { 2: ['v1/products.json', 'v1/status.json', 'v1/derived.json'] } }) },
    [/^Data: v1\/derived\.json answered 404$/, /^Data: v1\/history-30\.json isn't in the snapshot$/],
  ],
  [
    'most products are missing',
    { '/snap/2/v1/status.json': json({ products: 12, by_region: [region('us')] }) },
    [/^Data: only 12 products/],
  ],
  [
    'the subscriber database is down',
    { '/api/v1/subscriber': json({ error: 'internal' }, 500) },
    [/^Subscriber API: answered 500 .*not 401 unknown_id$/],
  ],
  // What the site answers if the Worker's route is lost.
  ['the subscriber service is gone', { '/api/v1/subscriber': page }, [/^Subscriber API: answered 200/]],
  // The ID was refused before the database was asked.
  [
    'the ID is not looked up',
    { '/api/v1/subscriber': json({ error: 'invalid_id' }, 401) },
    [/^Subscriber API: answered 401/],
  ],
];

for (const [name, changes, expected] of broken) {
  test(name, async () => {
    Object.assign(answers, changes);
    const found = await problems();
    assert.equal(found.length, expected.length, found.join('\n'));
    expected.forEach((re, i) => assert.match(found[i]!, re));
  });
}

test('a site that does not answer fails every check', async () => {
  // A port that was just free, since fetch refuses the low ones without trying.
  const closed = createServer();
  await new Promise<void>((r) => closed.listen(0, '127.0.0.1', r));
  const { port } = closed.address() as AddressInfo;
  await new Promise((r) => closed.close(r));
  const found = await quickCheck({ site: `http://127.0.0.1:${port}`, now });
  assert.equal(found.length, 3);
  assert.match(found[0]!, /^Page: fetch failed: .*ECONNREFUSED/);
});

test('a region is judged by how often it is read', () => {
  // Every cycle: an hour, though the status page calls it overdue in 15 minutes.
  assert.deepEqual(checkRegions([region('us', ago(55))], now), []);
  assert.equal(checkRegions([region('us', ago(65))], now).length, 1);
  // Hourly: three hours.
  assert.deepEqual(checkRegions([region('eu', ago(170), 10_800)], now), []);
  assert.equal(checkRegions([region('eu', ago(190), 10_800)], now).length, 1);
  assert.deepEqual(checkRegions([region('uk', null)], now), ['region uk has never been read']);
  assert.deepEqual(checkRegions([{ ...region('jp'), products: 0 }], now), ['region jp has no products']);
  assert.deepEqual(checkRegions([], now), ['no region is listed']);
});
