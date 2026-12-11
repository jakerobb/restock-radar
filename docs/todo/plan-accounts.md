# Plan: accounts and login

Status: needs a plan. Nothing is decided.

Today identity comes only from the proxy: the server trusts Authelia's
identity headers on the LAN (DESIGN.md, Access control), and principals hold
permissions such as `overrides:write`. Visitors have no accounts; plans live
in the browser's local storage. Several later features need a user who can be
told apart from others and reached: [alert subscriptions](plan-subscriptions.md),
[stock watch for a plan](plan-stock-watch.md) and
[notifications](plan-notifications.md).

## What the plan must answer

- **Who gets an account.** Only people who want alerts or synced plans, or
  every visitor? Anonymous use should keep working as it does now.
- **How they sign in.** Options: passkeys; email magic link; OAuth through
  GitHub, Google or Apple; a hosted identity provider (Auth0, Clerk, Cognito,
  Cloudflare Access); or extending Authelia beyond the LAN. Each differs in
  cost, data held and work to run.
- **Where it runs.** The public site is planned as static files
  ([static publish plan](../static-publish-plan.md)). Accounts need a small
  stateful service beside it, which also must not reach the home LAN. Decide
  whether that is a Cloudflare Worker with D1/KV, a separate small server, or
  something hosted.
- **What is stored per user.** Email (if any), plans, watched plans and
  products, notification settings, alert subscriptions. Keep it minimal.
- **How it fits the principal seam.** A visitor account becomes another
  principal source with a member role (ui-roadmap.md, Access control); the
  owner's admin permissions must never be reachable from it.
- **Privacy and deletion.** A privacy note, account deletion, data export.
- **Abuse.** Sign-up spam, rate limits per account and per IP.

## Static publish

The account service is outside the static tier by definition; the static
site calls it from the browser.
