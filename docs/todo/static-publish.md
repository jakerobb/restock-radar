# Publish a static snapshot

Generate the read-only API and the UI as static files, upload them to object
storage, and serve them publicly from there, so visitors never reach the home
LAN or the Go server.

## Fix

The design is in the [static publish plan](../static-publish-plan.md): a
handler-driven snapshot builder in `internal/publish`, a public-field
allowlist with a leak test, versioned prefixes behind a `latest.json` pointer,
Cloudflare R2 on `restock-radar.dev`, and a public UI build that is an
installable web app with subscribe controls. It is all built: the site has
been live at `restock-radar.dev` since December 2026, and the installable app
and subscribing (step 7) followed once the subscriber service and the push
sender were built. Nothing is left to do here; the store apps belong to
[notifications phase 2](plan-notifications.md#phase-2-store-apps-if-phase-1-falls-short).

The plan was rechecked in December 2026 against the endpoints the UI reads,
the file sizes and R2's pricing, and against the accounts, subscriptions and
notifications plans.
