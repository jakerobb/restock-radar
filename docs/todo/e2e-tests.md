# End-to-end tests: what's left

The suite itself is built, and runs against PR previews too:
[e2e/README.md](../../e2e/README.md). Left:

## Auto-merge

Both end-to-end checks are required: `ci.yml`'s `e2e` and `preview.yml`'s
`preview-e2e`. Left: let GitHub's auto-merge (`gh pr merge --auto`) merge a
pull request when they pass: Renovate's minor and patch updates first, and the
weekly fixture pull request.

## Screenshot comparisons

They would catch layout regressions, but need a pinned browser and fonts
(Playwright's container image) to be stable.
