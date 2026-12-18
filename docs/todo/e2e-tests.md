# End-to-end tests: what's left

The suite itself is built, and runs against PR previews too:
[e2e/README.md](../../e2e/README.md). Left:

## Make the e2e check required

After a few weeks of steady runs, add `e2e` to the branch protection's
required checks. Then GitHub's auto-merge (`gh pr merge --auto`) can merge a
pull request when it passes: Renovate's minor and patch updates first, and the
weekly fixture pull request.

## More tests

The suite covers the pages, the product list, search, regions, the plan,
permissions and spec corrections, on the web UI and (against a preview) the
public site. Not yet: the finders, compare, recommendations beyond loading,
the status page's numbers, adding a product (offline, it can only fail), the
public site's alerts page, and the public site in `ci.yml`'s run (it would
need `restock-radar snapshot` and a static server in `serve.sh`).
Screenshot comparisons would catch layout regressions, but need a pinned
browser and fonts (Playwright's container image) to be stable.
