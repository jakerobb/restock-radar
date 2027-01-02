import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The browser check of the public site (README.md): the end-to-end tests tagged
// @monitor, in Chromium, against the live site (playwright.monitor.config.ts).

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const TIMEOUT_MS = 120_000;

export interface Suite {
  title: string;
  suites?: Suite[];
  specs?: { title: string; ok: boolean; tests: { results: { errors?: { message?: string }[] }[] }[] }[];
}

export interface Report {
  suites: Suite[];
  errors: { message?: string }[];
  stats: { expected: number };
}

/** An error's first lines, without the terminal's colors. */
const brief = (text = 'no message') =>
  text
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[\d;]*m/g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 4)
    .join(' ')
    .slice(0, 400);

/** What is wrong, from Playwright's JSON report. */
export function readReport(report: Report): string[] {
  const failed = (suite: Suite): string[] => [
    ...(suite.specs ?? [])
      .filter((spec) => !spec.ok)
      .map((spec) => {
        const error = spec.tests.flatMap((t) => t.results.flatMap((r) => r.errors ?? []))[0];
        return `Browser: "${spec.title}" failed: ${brief(error?.message)}`;
      }),
    ...(suite.suites ?? []).flatMap(failed),
  ];
  const problems = [...report.errors.map((e) => `Browser: ${brief(e.message)}`), ...report.suites.flatMap(failed)];
  // Tests that lost their tag would otherwise pass for good.
  return problems.length === 0 && report.stats.expected === 0 ? ['Browser: no test ran'] : problems;
}

export async function browserCheck(site: string): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), 'monitor-'));
  const output = join(dir, 'report.json');
  try {
    const cli = join(root, 'node_modules/@playwright/test/cli.js');
    const exit = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(process.execPath, [cli, 'test', '-c', 'playwright.monitor.config.ts'], {
        cwd: root,
        stdio: 'inherit',
        timeout: TIMEOUT_MS,
        env: { ...process.env, MONITOR_SITE: site, MONITOR_REPORT: output, MONITOR_OUTPUT: join(dir, 'results') },
      });
      child.on('error', reject);
      child.on('exit', resolve);
    });
    const report = await readFile(output, 'utf8').catch(() => undefined);
    if (report === undefined) {
      return [`Browser: the tests didn't finish (exit ${exit ?? 'by timeout'})`];
    }
    const problems = readReport(JSON.parse(report) as Report);
    return problems.length === 0 && exit !== 0 ? [`Browser: the tests exited ${exit}`] : problems;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
