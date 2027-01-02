# Site monitor

Checks [restock-radar.dev](https://restock-radar.dev) as a visitor sees it, and
tells the owner when something is wrong. It runs as two CronJobs in the homelab
cluster, which is a fair place to look from: Cloudflare serves the site, not
the cluster. The homelab repo's
[docs/restock-radar-monitor.md](https://github.com/jakerobb/homelab/blob/main/docs/restock-radar-monitor.md)
covers the deployment.

## What it checks

**`quick`**, every 5 minutes ([checks.ts](checks.ts)). The site answers any path
without a file extension with a 200 and `index.html`, so it reads the answers
rather than trusting the status:

- **Page:** `/` is the web app, and the script and styles it names load.
- **Data:** `latest.json` is under 30 minutes old (5 is normal), its snapshot's
  files are there, at least 1,000 products are listed, and every region has been
  read from the store lately: within an hour, or three hours for one read
  hourly. The last catches the store refusing the server, which goes on
  publishing.
- **Subscriber API:** an ID nobody has gets a 401 `unknown_id`, which takes the
  Worker and a read of its database. Nothing is written.

**`browser`**, every hour ([browser.ts](browser.ts)). The end-to-end tests tagged
`@monitor`, in Chromium: the home page's search, a product's page, the catalog
and the status page. Any error in the page's console fails them, as does
anything the Content-Security-Policy blocks. Every pull request runs the same
tests against the fixture and its preview, so a change that would break them
fails there first.

It doesn't check registering a subscriber (Turnstile is there to stop scripts)
or that a push arrives; the service's own warnings cover sending.

## How it tells

A failed check is run again 30 seconds later, and counts only if that fails too.
Then ([report.ts](report.ts)):

- **Healthchecks.io** gets every result, one check for each CronJob. A failure
  pings `/fail`, which emails at once. If the pings stop, because the job, the
  cluster or the house is down, it emails once the check's grace period is over.
- **ntfy** gets a message when a problem starts, every 4 hours while it lasts,
  and when it ends, for the phone. Each run finds its last message on the topic
  to know which it is.

A run that found a problem and told somebody has done its job, so it exits 0.

## Running it

```sh
cd e2e
npm ci && npx playwright install chromium    # once
DRY_RUN=true node monitor/run.ts quick       # prints the result, tells nobody
DRY_RUN=true node monitor/run.ts browser
npm run test:monitor                         # its own tests
```

`MONITOR_SITE` points it at another site.

## Changing the site and a check together

The image ([Dockerfile](Dockerfile)) is published by
[monitor-publish.yml](../../.github/workflows/monitor-publish.yml) apart from
the server's, and each is deployed by its own pull request in the homelab repo.
So when a change to the UI needs a change to a `@monitor` test, the two are out
of step for a few minutes, and an hourly run in between raises a false alarm.
