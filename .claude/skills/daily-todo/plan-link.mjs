// Makes a share link to a build plan for a PR's public preview, and prints what this checkout's checks say of the plan.
// Run it from anywhere in the repo, after `npm ci` in ui/:
//
//   node .claude/skills/daily-todo/plan-link.mjs <PR number> <plan.json>
//
// The plan, in which all but `lines` can be left out:
//
//   {
//     "name": "RJ45 modules demo",
//     "region": "us",
//     "lines": [{ "slug": "ucg-fiber" }, { "slug": "usw-aggregation", "qty": 2, "owned": 1, "sku": "USW-Aggregation" }],
//     "devices": [{ "kind": "device", "name": "NAS", "count": 1, "media": "rj45", "speedMbps": 10000, "poe": "", "into": "usw-aggregation" }],
//     "ispMbps": 2000, "ispPort": "rj45", "keepDays": 30
//   }
//
// `into`, on a line or a device, is the slug of the line it plugs into. Devices are as in ui/src/lib/devices.ts, which also
// describes third-party gear. Products, prices and stock are those of the public site now; the preview has last night's.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SITE = 'https://restock-radar.dev';
const ui = fileURLToPath(new URL('../../../ui/', import.meta.url));

const [pr, file] = process.argv.slice(2);
if (!/^\d+$/.test(pr ?? '') || !file) {
  console.error('usage: plan-link.mjs <PR number> <plan.json>');
  process.exit(2);
}
const plan = JSON.parse(readFileSync(file, 'utf8'));
const region = plan.region ?? 'us';

const getJSON = async (path) => {
  const res = await fetch(`${SITE}/${path}`);
  if (!res.ok) {
    throw new Error(`${res.status} from ${SITE}/${path}`);
  }
  return res.json();
};
const { index } = await getJSON('latest.json');
const { files } = await getJSON(index);
const published = (path) => {
  const holder = Object.keys(files).find((h) => files[h].includes(path));
  if (!holder) {
    throw new Error(`${path} isn't in the published snapshot`);
  }
  return getJSON(`snap/${holder}/${path}`);
};
const [{ products }, derived] = await Promise.all([published('v1/products.json'), published('v1/derived.json')]);

// The UI's own code, as this checkout has it, run through its own Vite.
const { createServer } = await import(pathToFileURL(createRequire(`${ui}package.json`).resolve('vite')).href);
const vite = await createServer({
  root: ui,
  configFile: false,
  logLevel: 'error',
  appType: 'custom',
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
try {
  const load = (name) => vite.ssrLoadModule(`/src/lib/${name}.ts`);
  const [{ decodePlan, encodePlan, lineFor, lineKey, viewLine }, { deviceKey, deviceLines }, checks, { withPlugs }] =
    await Promise.all(['plan', 'devices', 'planChecks', 'plugs'].map(load));

  const lines = plan.lines.map(({ slug, sku, qty = 1, owned }) => {
    const product = products.find((p) => p.region === region && p.slug === slug);
    const line = product && lineFor(product, qty);
    if (!line || (sku && !product.variants.some((v) => v.sku === sku))) {
      throw new Error(`no ${[slug, sku].filter(Boolean).join(' ')} in ${region}`);
    }
    return { ...line, ...(sku ? { sku } : {}), ...(owned ? { owned } : {}) };
  });
  const devices = (plan.devices ?? []).map(({ into: _, ...d }, i) => ({ id: `d${i}`, ...d }));
  const keyOf = (slug) => {
    const at = plan.lines.findIndex((l) => l.slug === slug);
    if (at < 0) {
      throw new Error(`into: no line has the slug ${slug}`);
    }
    return lineKey(lines[at]);
  };
  const plugs = Object.fromEntries([
    ...plan.lines.flatMap((l, i) => (l.into ? [[lineKey(lines[i]), keyOf(l.into)]] : [])),
    ...(plan.devices ?? []).flatMap((d, i) => (d.into ? [[deviceKey(devices[i]), keyOf(d.into)]] : [])),
  ]);
  const slug = encodePlan(
    lines, products, {}, {}, plan.name ?? '', devices, plan.keepDays, plan.ispMbps, plan.ispPort, plugs,
  );

  // Read back from the link, as whoever opens it does.
  const d = decodePlan(slug, products);
  if (!d || d.lines.length !== lines.length || d.devices.length !== devices.length) {
    throw new Error("the link doesn't hold the whole plan: is a field of a device missing or wrong?");
  }
  const byRef = new Map(products.map((p) => [`${p.region}/${p.slug}`, p]));
  const specs = new Map(derived.map((x) => [`${x.region}/${x.slug}`, x]));
  const all = [
    ...d.lines.map((l) => ({ view: viewLine(l, byRef), derived: specs.get(l.ref) ?? null })),
    ...deviceLines(d.devices),
  ];
  const found = checks.planChecks(
    withPlugs(all, d.plugs), d.hosting, d.powering, undefined, d.keepDays, d.ispMbps, d.ispPort,
  );
  console.log(`https://pr${pr}-restock-radar-dev.jakerobb.org/plan/${slug}\n`);
  console.log(`Does it add up? ${checks.overall(found)?.word ?? '(nothing to judge)'}`);
  for (const c of found) {
    console.log(`- ${c.verdict}: ${c.label}: ${c.text}`);
  }
} finally {
  await vite.close();
}
