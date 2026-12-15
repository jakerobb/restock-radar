# Publish a static snapshot

Generate the read-only API and the UI as static files, upload them to object
storage, and serve them publicly from there, so visitors never reach the home
LAN or the Go server.

## Fix

The design is in the [static publish plan](../static-publish-plan.md): a
handler-driven snapshot builder in `internal/publish`, a public-field
allowlist with a leak test, versioned prefixes behind a `latest.json` pointer,
Cloudflare R2 on `restock-radar.dev`, and a public UI build that is an
installable web app with subscribe controls. Steps 1 to 6 and 8 of its
implementation order are built (filesystem and S3 storage, snapshot builder,
allowlist, the `publish:` config section, publishing from the server after
polls and edits, and publish metrics with a stale-publish alert in the homelab
repo's SigNoz rules), with `restock-radar snapshot --out DIR` for a local
static preview and `--to-bucket` for a one-off publish, and documented in
DESIGN.md and the README. The R2 hosting is set up in the homelab repo and
passed its check with a preview bucket, and the public UI build (step 6) is
published with every snapshot. The site is live, read-only, at
`restock-radar.dev` since December 2026. The installable app and
subscribing (step 7) wait for the subscriber service.

The plan was rechecked in December 2026 against the endpoints the UI reads,
the file sizes and R2's pricing, and against the accounts, subscriptions and
notifications plans.

## Static publish

This is the static publish.
