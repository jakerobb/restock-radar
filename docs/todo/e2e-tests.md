# End-to-end tests: what's left

The suite itself is built: [e2e/README.md](../../e2e/README.md). Left:

## Make the e2e check required

After a few weeks of steady runs, add `e2e` to the branch protection's
required checks. Then GitHub's auto-merge (`gh pr merge --auto`) can merge a
pull request when it passes: Renovate's minor and patch updates first, and the
weekly fixture pull request.

## Tests against the PR previews

A few quick checks against each PR's preview (it boots, migrates last night's
full backup, its pages render), from the ARC runners, which are in the
cluster: straight to the preview's Service with the `Remote-*` headers, not
through the Gateway and Authelia. Needs a CiliumNetworkPolicy rule letting the
`arc-runners` namespace reach the preview pods on 8080 and 8081, and the
runner image to have Chromium's libraries (or API checks only).

## More tests

The suite covers the pages, the product list, search, regions, the plan,
permissions and spec corrections. Not yet: the finders, compare, recommendations
beyond loading, the status page's numbers, adding a product (offline, it can
only fail), and the public build (`dist-public`, reading a published snapshot).
Screenshot comparisons would catch layout regressions, but need a pinned
browser and fonts (Playwright's container image) to be stable.
