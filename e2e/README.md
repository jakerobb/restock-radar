# End-to-end tests

[Playwright](https://playwright.dev) tests that run the real server and drive
its web UI in Chromium, as somebody would use it. CI runs them on every pull
request (the `e2e` job in [ci.yml](../.github/workflows/ci.yml)).

## Running them

```sh
cd e2e
npm ci && npx playwright install chromium   # once
npm run build:server                        # after changing the server or the UI
npm test                                    # or `npm run test:ui` to watch and debug
```

`build:server` ([build-server.sh](build-server.sh)) builds the UI and the Go
binary with it embedded, as the Dockerfile does, into `.server/`.
Playwright starts it with [serve.sh](serve.sh), which loads
[fixture.sql](fixture.sql) into a fresh database, so every run starts from the
same data. Locally a server already listening on port 18080 is reused, so a
run straight after another sees what that one changed; stop it for a clean
start. CI always starts its own.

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

Authelia itself isn't involved; what it does is outside what these test.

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
row counts changed. Merge it when `e2e` passes; if it fails, the new data has a
shape the code or a test doesn't handle. See the homelab repo's
[docs/restock-radar-fixture.md](https://github.com/jakerobb/homelab/blob/main/docs/restock-radar-fixture.md).
