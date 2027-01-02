# End-to-end tests

[Playwright](https://playwright.dev) tests that run the real server and drive
its web UI and the public site in Chromium, as somebody would use them. CI runs them on every pull
request (the `e2e` job in [ci.yml](../.github/workflows/ci.yml)), and again
against the PR's preview when it has one ([below](#against-a-preview)).

## Running them

```sh
cd e2e
npm ci && npx playwright install chromium   # once
npm run build:server                        # after changing the server or the UI
npm test                                    # or `npm run test:ui` to watch and debug
```

`build:server` ([build-server.sh](build-server.sh)) builds the UI, the public
site and the Go binary with both embedded, as the Dockerfile does, into
`.server/`.
Playwright starts it with [serve.sh](serve.sh), which loads
[fixture.sql](fixture.sql) into a fresh database, so every run starts from the
same data. Beside it, [serve-site.sh](serve-site.sh) makes the public site from
the same fixture with `restock-radar snapshot`, and serves the files with
[serve-site.ts](serve-site.ts), as its host does. Locally a server already
listening on port 18080 or 18081 is reused, so a run straight after another
sees what that one changed; stop it for a clean start. CI always starts its
own.

A failed run in CI uploads the report, with traces of the failures, as the
`playwright-report` artifact. Unzip it and run `npx playwright show-report
<folder>`.

## The server they run

[config.yaml](config.yaml): `offline`, so it never contacts the store or sends
anything, and `auth.mode: proxy` trusting loopback, as production trusts
Authelia. The tests are the proxy: each Playwright project sends the
`Remote-User` and `Remote-Groups` headers Authelia would
([playwright.config.ts](playwright.config.ts)):

| Project | Who | Runs |
|---|---|---|
| `viewer` | somebody in no group with a role | every `*.spec.ts` but the admin ones |
| `admin` | the owner, in `admins` | `*.admin.spec.ts` |
| `site` | a visitor to the public site; no server, so no headers | everything but `@local`, `@server` and the admin tests |

`viewer` leaves out `@site` tests, for what only the public site has. The
site's alerts service ([worker/](../worker)) isn't run, so a test of the alerts
page answers for it.

Authelia itself isn't involved; what it does is outside what these test.

## Against a preview

[playwright.preview.config.ts](playwright.preview.config.ts) runs the same
tests against a PR's [preview](../docs/pr-previews.md): the PR's Docker image,
on last night's full production database, in every region, behind the
homelab's Gateway and Authelia. CI does that in `preview.yml`'s
`preview-e2e` job, from the in-cluster runners (the previews' hostnames
resolve to the LAN), once its `preview-ready` job has seen the preview run
the PR's head commit. It's a required check, like `ci.yml`'s `e2e`. Previews
skip forks and the fixture refresh; there the job is skipped, which GitHub
counts as passed.

| Project | Where | Runs |
|---|---|---|
| `web` | the web UI and API | everything but `@local` and `@site` |
| `site` | the public site, built from the preview's database | everything but `@local`, `@server` and the admin tests |

A preview has no auth of its own (Authelia guards it), so in `web` the tests
are the admin, and their changes go to the preview's copy. The tests log in
to Authelia as its `preview-e2e` user, sending the `PREVIEW_E2E_PASSWORD`
secret as HTTP Basic auth. That user can reach previews and nothing else;
the homelab repo's `docs/restock-radar-previews.md` explains it.

The password works only from inside the cluster, so these run from CI. The
config reads `PREVIEW_URL`, `PREVIEW_SITE_URL` and `PREVIEW_E2E_PASSWORD`;
pointed at a local server in `open` mode and a `restock-radar snapshot`
served with an `index.html` fallback, it runs without a cluster.

## Against the live site

The tests tagged `@monitor` also run against the public site every hour, to
say when it breaks: see [monitor/README.md](monitor/README.md). Tag a test that
way only if a failure is worth an alert, and it holds for a visitor to
production. Keep them few and quick.

## Writing tests

- Import `test` and `expect` from [tests/test.ts](tests/test.ts), not from
  `@playwright/test`. It fails a test whose page logs an error, throws, or gets
  an error status from the server, even when the test's own assertions pass.
- Find things by role and accessible name (`getByRole('button', { name: ... })`),
  as a screen reader would. The UI labels its controls well; if a test can't
  find something that way, the fix may belong in the UI.
- The data is real and gets refreshed (below), so don't assert today's prices,
  stock or counts. Assert what holds for any data: a filter narrows the list,
  a plan's total is the price times the quantity. Name a product only if it's
  one that won't go away (the Cloud Gateway Fiber, `ucg-fiber`).
- Tests run in parallel against one server, so a test that changes data should
  change something no other test looks at, and undo it.
- Tests run against previews too, on production's data in every region. Tag a
  test that only holds against the local server `@local` (permissions, which
  need its proxy auth), one that needs the server rather than the public
  site's snapshot `@server`, and one only the public site can pass `@site`: `test('...', { tag: '@local' }, async ...)`.

## The fixture

[fixture.sql](fixture.sql) is made from a nightly backup of production's
database by the server's own `fixture` subcommand:

```sh
restock-radar fixture make --out e2e/fixture.sql restock-radar-YYYYMMDD-HHMMSS.db
restock-radar fixture make --out e2e/fixture.sql /backups   # a directory: its newest backup
```

It keeps the `us` and `uk` regions (`--regions` picks others), leaves out
every `push_` table (the public subscribers: their devices' push addresses
and keys, what they follow, their plans), and replaces the names of whoever
edited specs. What's left is what the public site already publishes, plus the
watch list and the poller's bookkeeping. A table the code doesn't know what
to do with stops `make`: a new table needs an entry in `fixtureTables` in
[src/cmd/fixture.go](../src/cmd/fixture.go) saying whether its rows may be
published, and a Go test fails until it has one.

The script has one statement a line, in primary key order, so a newer backup's
fixture differs from the last one's only where the data does. `fixture load`
writes it into a new database and opens it as the server would, so a fixture
made before a migration is migrated, which tests the migration on real data.

It's refreshed weekly: a CronJob in the homelab cluster, where the backups
are, runs `fixture make --out` on the newest one and opens (or updates) a pull
request from the `fixture-refresh` branch, whose body lists the tables whose
row counts changed. It merges itself once the required checks pass, unless a
table has lost more than half its rows, and deploys nothing. If `e2e` fails, the
new data has a shape the code or a test doesn't handle. See the homelab repo's
[docs/restock-radar-fixture.md](https://github.com/jakerobb/homelab/blob/main/docs/restock-radar-fixture.md).
