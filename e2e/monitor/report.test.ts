import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import { readReport } from './browser.ts';
import { notify, ping } from './report.ts';

// Reporting, against a stand-in for both Healthchecks.io and ntfy.

const now = new Date('2027-01-02T12:00:00Z');
const hoursAgo = (h: number) => now.getTime() / 1000 - h * 3600;

let server: Server;
let base: string;
let posts: { url: string; title: string | undefined; body: string }[];
/** The topic's messages, as [title, hours ago]. */
let history: [title: string, hours: number][];
let status: { get: number; post: number };

before(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      if (req.method === 'POST') {
        posts.push({ url: req.url!, title: req.headers.title as string | undefined, body });
        res.writeHead(status.post).end();
        return;
      }
      assert.equal(req.url, '/topic/json?poll=1&since=12h');
      const lines = history.map(([title, h]) => JSON.stringify({ event: 'message', time: hoursAgo(h), title }));
      res.writeHead(status.get).end(lines.map((l) => `${l}\n`).join(''));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());
beforeEach(() => {
  posts = [];
  history = [];
  status = { get: 200, post: 200 };
});

const tell = (problems: string[]) =>
  notify({ url: `${base}/topic`, down: 'Down', up: 'Up', click: 'https://example.com' }, problems, now);
const told = () => posts.map((p) => p.title);

test('a problem is told when it starts', async () => {
  assert.equal(await tell(['Page: answered 503']), true);
  assert.deepEqual(posts, [{ url: '/topic', title: 'Down', body: 'Page: answered 503' }]);
});

test('a problem told already is not told again for 4 hours', async () => {
  history = [['Down', 3.9]];
  assert.equal(await tell(['x']), true);
  assert.deepEqual(told(), []);
  history = [['Down', 4.1]];
  await tell(['x']);
  assert.deepEqual(told(), ['Down']);
});

test('a problem after a recovery is told at once', async () => {
  history = [
    ['Down', 2],
    ['Up', 1],
  ];
  await tell(['x']);
  assert.deepEqual(told(), ['Down']);
});

test('a recovery is told once', async () => {
  history = [['Down', 1]];
  await tell([]);
  assert.deepEqual(told(), ['Up']);
  posts = [];
  history.push(['Up', 0]);
  await tell([]);
  assert.deepEqual(told(), []);
});

test("the topic's other messages don't count", async () => {
  history = [
    ['Down', 1],
    ['Restock Radar: 3 items are failing', 0.5],
  ];
  await tell(['x']);
  assert.deepEqual(told(), []);
});

test('a problem is told when the topic cannot be read', async () => {
  status.get = 500;
  assert.equal(await tell(['x']), true);
  assert.deepEqual(told(), ['Down']);
});

test('a message ntfy refuses was not told', async () => {
  status.post = 500;
  assert.equal(await tell(['x']), false);
});

test('Healthchecks.io is pinged with the result', async () => {
  assert.equal(await ping(`${base}/uuid`, []), true);
  assert.equal(await ping(`${base}/uuid`, ['a', 'b']), true);
  assert.deepEqual(
    posts.map((p) => [p.url, p.body]),
    [
      ['/uuid', 'OK'],
      ['/uuid/fail', 'a\nb'],
    ],
  );
});

test('a ping is tried three times, and its address is never logged', async (t) => {
  const error = t.mock.method(console, 'error', () => {});
  status.post = 503;
  assert.equal(await ping(`${base}/secret-uuid`, [], 1), false);
  assert.equal(posts.length, 3);
  assert.equal(await ping('http://127.0.0.1:1/secret-uuid', [], 1), false);
  const logged = error.mock.calls.flatMap((c) => c.arguments).join(' ');
  assert.match(logged, /answered 503/);
  assert.doesNotMatch(logged, /secret-uuid/);
});

test("Playwright's report becomes one line a failure", () => {
  const spec = (title: string, message?: string) => ({
    title,
    ok: !message,
    tests: [{ results: [{ errors: message ? [{ message }] : [] }] }],
  });
  const report = {
    errors: [],
    stats: { expected: 1 },
    suites: [
      {
        title: 'products.spec.ts',
        specs: [spec('fine')],
        suites: [{ title: 'nested', specs: [spec('broken', '\u001b[31mError\u001b[39m: no price\n\n  at line 3')] }],
      },
    ],
  };
  assert.deepEqual(readReport(report), ['Browser: "broken" failed: Error: no price at line 3']);
  assert.deepEqual(readReport({ errors: [], stats: { expected: 0 }, suites: [] }), ['Browser: no test ran']);
});
