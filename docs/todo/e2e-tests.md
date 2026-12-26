# End-to-end tests: what's left

The suite itself is built, and runs against PR previews too:
[e2e/README.md](../../e2e/README.md). Left:

## Auto-merge

Renovate merges its own minor and patch updates once every check passes, both
end-to-end checks included ([renovate.json](../../renovate.json)). Left: the
weekly fixture pull request, which the homelab repo opens.

## Screenshot comparisons

They would catch layout regressions, but need a pinned browser and fonts
(Playwright's container image) to be stable.
