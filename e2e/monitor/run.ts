import { browserCheck } from './browser.ts';
import { quickCheck } from './checks.ts';
import { notify, ping } from './report.ts';

// Checks the public site once and reports how it went. See README.md.
//
//   node monitor/run.ts quick|browser
//
//   MONITOR_SITE      the site, https://restock-radar.dev by default
//   HEALTHCHECKS_URL  the ping URL of this check's own Healthchecks.io check
//   NTFY_URL          the ntfy topic's URL
//   DRY_RUN           "true" prints the result, tells nobody, and exits 1 on a problem

const RETRY_MS = 30_000;

const titles = {
  quick: { down: 'Public site has a problem', up: 'Public site is fine again' },
  browser: { down: "Public site doesn't work in a browser", up: 'Public site works in a browser again' },
};

const mode = process.argv[2];
if (mode !== 'quick' && mode !== 'browser') {
  throw new Error('usage: node monitor/run.ts quick|browser');
}
const site = (process.env.MONITOR_SITE || 'https://restock-radar.dev').replace(/\/$/, '');
const dryRun = process.env.DRY_RUN === 'true';
const { HEALTHCHECKS_URL: healthchecks, NTFY_URL: ntfy } = process.env;
if (!dryRun && (!healthchecks || !ntfy)) {
  throw new Error('HEALTHCHECKS_URL and NTFY_URL must be set, or DRY_RUN=true');
}

const check = () => (mode === 'quick' ? quickCheck({ site }) : browserCheck(site));

let problems = await check();
if (problems.length > 0) {
  console.log(`Problems, checking again in 30 seconds:\n${problems.join('\n')}`);
  await new Promise((r) => setTimeout(r, RETRY_MS));
  problems = await check();
}
console.log(problems.length > 0 ? `Problems:\n${problems.join('\n')}` : `${site} is fine`);

if (dryRun) {
  process.exitCode = problems.length > 0 ? 1 : 0;
} else {
  const [pinged, notified] = await Promise.all([
    ping(healthchecks!, problems),
    notify({ url: ntfy!, ...titles[mode], click: site }, problems),
  ]);
  // A problem somebody was told of is this job's work done, so it exits 0. One
  // nobody was told of fails the job, which the cluster's own alerts report.
  process.exitCode = problems.length > 0 && !pinged && !notified ? 1 : 0;
}
