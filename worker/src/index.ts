// Restock Radar's subscriber service, on restock-radar.dev/api/*. It stores
// anonymous subscriber IDs, their devices (web push subscriptions) and what
// they subscribe to, and serves them to the home server, which matches events
// and sends the pushes. It never sends a push and never reaches the home
// network. See README.md.
import * as device from './device';
import { HttpError, corsHeaders, errorResponse, json, noContent, withHeaders } from './http';
import { maintain } from './maintenance';
import * as sync from './sync';

type Handler = (request: Request, env: Env, ctx: ExecutionContext, param: string) => Promise<Response>;

interface Route {
  pattern: RegExp;
  methods: Record<string, Handler>;
  // Device routes answer CORS for the store apps; sync routes don't.
  cors: boolean;
}

const KEY = '([a-z2-7]{26})';

const routes: Route[] = [
  {
    pattern: /^\/api\/v1\/subscriber$/,
    methods: { POST: device.register, GET: device.read, DELETE: device.remove },
    cors: true,
  },
  { pattern: /^\/api\/v1\/subscriber\/rotate$/, methods: { POST: device.rotate }, cors: true },
  { pattern: /^\/api\/v1\/targets$/, methods: { POST: device.addTarget }, cors: true },
  { pattern: new RegExp(`^/api/v1/targets/${KEY}$`), methods: { DELETE: device.removeTarget }, cors: true },
  {
    pattern: /^\/api\/v1\/subscriptions$/,
    methods: { POST: device.addSubscription, DELETE: device.removeAllSubscriptions },
    cors: true,
  },
  {
    pattern: new RegExp(`^/api/v1/subscriptions/${KEY}$`),
    methods: { PATCH: device.updateSubscription, DELETE: device.removeSubscription },
    cors: true,
  },
  { pattern: /^\/api\/v1\/plans$/, methods: { POST: device.addPlan }, cors: true },
  {
    pattern: new RegExp(`^/api/v1/plans/${KEY}$`),
    methods: { PATCH: device.updatePlan, DELETE: device.removePlan },
    cors: true,
  },
  {
    pattern: /^\/api\/v1\/new-products$/,
    methods: { PUT: device.setNewProducts, DELETE: device.removeNewProducts },
    cors: true,
  },
  { pattern: /^\/api\/v1\/sync\/changes$/, methods: { GET: sync.changes }, cors: false },
  { pattern: /^\/api\/v1\/sync\/reports$/, methods: { POST: sync.reports }, cors: false },
];

async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const { pathname } = new URL(request.url);
  for (const r of routes) {
    const m = r.pattern.exec(pathname);
    if (!m) {
      continue;
    }
    const cors = r.cors ? corsHeaders(request) : {};
    if (request.method === 'OPTIONS' && r.cors) {
      return withHeaders(noContent(), cors);
    }
    const handler = r.methods[request.method];
    if (!handler) {
      const res = json({ error: 'method_not_allowed', message: `${request.method} isn't allowed here.` }, 405);
      res.headers.set('Allow', Object.keys(r.methods).join(', '));
      return withHeaders(res, cors);
    }
    try {
      return withHeaders(await handler(request, env, ctx, m[1] ?? ''), cors);
    } catch (err) {
      if (err instanceof HttpError) {
        return withHeaders(errorResponse(err), cors);
      }
      throw err;
    }
  }
  return json({ error: 'not_found', message: 'No such route.' }, 404);
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    try {
      return await route(request, env, ctx);
    } catch (err) {
      console.error('unhandled error', err);
      return json({ error: 'internal', message: 'Something went wrong.' }, 500);
    }
  },

  async scheduled(_controller, env, ctx): Promise<void> {
    ctx.waitUntil(maintain(env).then((r) => console.log('maintenance', r)));
  },
} satisfies ExportedHandler<Env>;
