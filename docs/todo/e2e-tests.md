# End-to-end tests: what's left

The suite itself is built: [e2e/README.md](../../e2e/README.md). Left:

## Refresh the fixture weekly

Once a week, make `e2e/fixture.sql` from the newest nightly backup and open a
pull request with it. If the tests pass on it, merging it makes it every pull
request's fixture from then on; if they fail, the data has a shape the code
(or a test) doesn't handle, which is worth knowing either way. The diff shows
what changed in the data since last week.

It has to run where the backups are, so on the cluster (jakerobb/homelab):

- A CronJob mounting the backups share read-only, like the PR previews'
  `restock-radar-backups` volume.
- An init container running the production image's
  `/restock-radar fixture make <newest backup>` into an `emptyDir`. The
  production image is built from `main`, so it knows every table `main` has.
- A container with `git` and `gh` that commits it to a branch
  (`fixture/YYYY-MM-DD`) and opens the pull request, with a fine-grained token
  on this repo only (Contents and Pull requests: read and write), from
  1Password like the preview ApplicationSet's.
- A network policy allowing egress to GitHub only.

Not a GitHub workflow on the ARC runners: they can't reach the share, and
mounting backups (which hold the subscribers' push keys) into pods that run
pull requests' code would be a leak.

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
