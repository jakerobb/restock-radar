# Publish a static snapshot

Generate the read-only API and the UI as static files, upload them to object
storage, and serve them publicly from there, so visitors never reach the home
LAN or the Go server.

## Fix

The design is in the [static publish plan](../static-publish-plan.md): a
handler-driven snapshot builder in `internal/publish`, a public-field
allowlist with a leak test, versioned prefixes behind a `latest.json` pointer,
Cloudflare R2 behind a custom domain, and a read-only UI build. Nothing of it
is built yet. Its implementation order starts with steps 1 and 2 (filesystem
storage, snapshot builder, allowlist), which give a local static preview on
their own.

Before starting, recheck the plan against what has changed since it was
written: new endpoints the UI now reads, the file sizes in its Hosting
section, and R2's pricing.

## Static publish

This is the static publish.
