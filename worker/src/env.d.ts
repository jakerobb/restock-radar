// Secrets aren't in wrangler.jsonc, so `wrangler types` doesn't know them. Either
// may be missing (before it's set, or in `wrangler dev` without .dev.vars); the
// routes that need one answer 503 until it is.
interface Secrets {
  HOME_TOKEN?: string;
  TURNSTILE_SECRET?: string;
}

// eslint-disable-next-line @typescript-eslint/no-empty-object-type
interface Env extends Secrets {}

declare namespace Cloudflare {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface Env extends Secrets {}
}
