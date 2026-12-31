"""Keeps one comment on a pull request saying where its preview is, for preview.yml.

Usage: preview_comment.py starting|ready|failed

The links go in only once the preview answers at both. Before that its hostnames may not be in DNS, and whoever opens
one gets an NXDOMAIN that their machine then remembers. Once in, they stay for later pushes, which keep the hostnames.

Python with no packages, since the in-cluster runner has no gh.
"""

import json
import os
import sys
import urllib.request

MARKER = "<!-- restock-radar-preview -->"

ABOUT = (
    "It runs this PR's code on a copy of last night's database backup, offline: it doesn't poll the store, publish, or "
    "send alerts, and its changes are thrown away when it restarts. Subscribing doesn't work on the public site "
    "preview. It goes away when the PR is merged or closed."
)


def body(state, has_links, web, site, sha, run):
    """The comment for a state; has_links says whether the preview was already up, so its links work."""
    commit = f"`{sha[:7]}`"
    if state == "ready":
        status = f"Running {commit}."
    elif state == "starting" and has_links:
        status = f"Updating to {commit}. Until that's done, it may be down or show the previous commit."
    elif state == "starting":
        status = f"Starting, with {commit}. The links will be here once it's up, usually within a few minutes."
    elif has_links:
        status = f"⚠️ It didn't start running {commit}, so it may be down or show an earlier commit. [What happened]({run})"
    else:
        status = f"⚠️ It didn't come up with {commit}. [What happened]({run})"

    parts = [MARKER + "\n### Preview", status]
    if state == "ready" or has_links:
        parts.append(f"| | |\n|---|---|\n| Web UI | {web} |\n| Public site | {site} |\n\nBoth are behind Authelia.")
    parts.append(ABOUT)
    return "\n\n".join(parts)


def api(method, path, data=None):
    request = urllib.request.Request(
        f"{os.environ.get('GITHUB_API_URL', 'https://api.github.com')}/repos/{os.environ['GITHUB_REPOSITORY']}/{path}",
        method=method,
        data=None if data is None else json.dumps(data).encode(),
        headers={
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {os.environ['GH_TOKEN']}",
            "Content-Type": "application/json",
        },
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def find_comment(pr):
    page = 1
    while comments := api("GET", f"issues/{pr}/comments?per_page=100&page={page}"):
        for comment in comments:
            if comment["body"].startswith(MARKER):
                return comment
        page += 1
    return None


def main():
    state = sys.argv[1] if len(sys.argv) == 2 else ""
    if state not in ("starting", "ready", "failed"):
        sys.exit(__doc__)
    env = os.environ
    comment = find_comment(env["PR"])
    # A comment left from before the PR was closed, or its label taken off, has links to a preview that's gone.
    has_links = bool(comment) and env["PREVIEW_URL"] in comment["body"] and env["PREVIEW_DEPLOYED"] == "true"
    run = f"{env['GITHUB_SERVER_URL']}/{env['GITHUB_REPOSITORY']}/actions/runs/{env['GITHUB_RUN_ID']}"
    text = body(state, has_links, env["PREVIEW_URL"], env["PREVIEW_SITE_URL"], env["SHA"], run)
    if comment:
        api("PATCH", f"issues/comments/{comment['id']}", {"body": text})
    else:
        api("POST", f"issues/{env['PR']}/comments", {"body": text})


if __name__ == "__main__":
    main()
