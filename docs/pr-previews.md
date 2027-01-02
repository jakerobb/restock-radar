# PR previews

Status: built, December 2026.

Every pull request from this repository (not forks) gets a preview on the
homelab cluster, kept up to date on every push and taken down when the PR is
merged or closed:

- `https://pr<N>-restock-radar.jakerobb.org`: the server's web UI and API, as
  at `restock-radar.jakerobb.org`.
- `https://pr<N>-restock-radar-dev.jakerobb.org`: the public site, as at
  `restock-radar.dev`.

Both are behind Authelia. A comment on the PR has the links, once they work.
A preview's page heading says "PR #<N>" in place of the logo and name, and its
tab title starts with it, so it can't be mistaken for the real site. On the
home page, that badge opens a menu with links to the preview's other site and
to the PR.

## How it works

1. [`preview.yml`](../.github/workflows/preview.yml) builds the PR's image on
   each push, to `ghcr.io/jakerobb/restock-radar-preview:pr-<N>-<head sha>`,
   labels the PR `preview`, and comments that the preview is on its way. It
   passes the PR's number to the build as `PREVIEW_PR`, which both UI builds
   read as `VITE_PREVIEW_PR` for the heading and title, and the commit as
   `REVISION`, which `/health` reports.
2. The homelab repo's `restock-radar-preview` ApplicationSet lists the open
   PRs with that label every minute, and deploys each as an Application from
   `manifests/restock-radar-preview/app/`, with that image. A new head commit
   means a new image tag, so a push redeploys it. When the PR closes, or the
   label comes off, its Application is deleted, and the preview with it.
3. The pod copies production's newest backup, makes the public
   snapshot from it with `restock-radar snapshot`, then serves the web UI and
   API from the server and the snapshot from a static file server.
4. `preview.yml`'s `preview-ready` job waits until the preview's `/health`
   reports the PR's head commit and the public site answers, then puts the
   links in the comment. A new PR's hostnames aren't in DNS until the cluster
   has deployed it, and a link opened before then keeps failing for a while
   after, since DNS servers and browsers remember the NXDOMAIN. If the preview
   isn't up within 20 minutes, the comment says so.
5. The `preview-e2e` job then runs the end-to-end tests against both sites (see
   [e2e/README.md](../e2e/README.md#against-a-preview)).

The homelab side is described in its `docs/restock-radar-previews.md`.

## What a preview can and can't do

- **It's offline.** Its config sets [`offline: true`](../README.md#configuration),
  so it doesn't poll the store, and refreshing or adding a product is
  refused. Publishing, push alerts and ntfy are off. Its namespace allows no
  outbound connections at all, so this holds whatever the PR's code does.
- **Its data is production's as of the last backup**, and doesn't change:
  nothing polls. The PR's migrations run on the copy. When a preview needs
  newer data (a store region just added, say), use "Back up now" on the Tools
  tab of production's status page, then push to the PR: a preview reads the
  backup only when its pod starts.
- **Edits work, and are thrown away.** Its database is in the pod, so a new
  push (a new pod) starts again from the backup.
- **Subscribing doesn't work on the public site preview.** Its `/api/` has no
  subscriber service behind it, and pointing it at the real one would add
  real subscribers.
- **Right after a push, the old commit may still be showing**, or the preview
  may be down, for a few minutes. The comment keeps its links and says it's
  updating until the new commit is running.

## Turning one off

Take the `preview` label off the PR. The workflow puts it back on the next
push.
