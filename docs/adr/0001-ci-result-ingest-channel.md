# ADR-0001: Collect CI results by pulling GitHub Actions artifacts

Status: accepted
Date: 2026-12-17
Supersedes: none

## Context

[SPEC-2026-12-17-export-to-ci](../specs/2026-12-17-export-to-ci/spec.md)
runs a DevDigest reviewer agent in a repository's GitHub Actions and shows the
results on DevDigest's CI Runs page and the agent's CI tab. Each result must
reach DevDigest with its repository, pull request number, and commit SHA, and
DevDigest must be able to tell that the result is real.

DevDigest is local-first. The API runs on the user's machine, usually on
`localhost`, with one local workspace and no login. GitHub-hosted runners
cannot reach it. The user already gives DevDigest a GitHub token to read pull
requests and post reviews. The first version of the feature must stay simple.

## Decision

The workflow uploads the runner's `devdigest-result.json` and a
workflow-written `devdigest-run.json` (commit SHA, repository, pull request
number) as the Actions artifact `devdigest-result`. DevDigest pulls them. When
the user opens CI Runs or an agent's CI tab, or selects Refresh on CI Runs,
the server lists the runs of the installed workflow file through the GitHub
API with the user's token and downloads the artifacts of completed runs.
There is no background polling.

DevDigest takes the facts that matter from GitHub's API, not from the files:
the repository, the workflow path, the run, its head SHA, its conclusion, and
whether the head repository is a fork. It accepts the files only when they
match those facts and pass size, schema, and secret-pattern checks. Artifacts
of fork runs are never read.

There is no ingest endpoint, no ingest token, and no webhook.

## Considered options

- **Pull artifacts through the GitHub API (chosen).** It needs no public
  endpoint and no new secret, and it works with the local server and the
  existing token. Authenticity rests on GitHub's own record of the run.
- **Push to a DevDigest ingest endpoint with a per-installation token** kept
  in GitHub Secrets. Results arrive at once, but the API has to be reachable
  from the internet (a tunnel or a hosted deployment), and tokens have to be
  issued, stored, and rotated. Fork runs get no secret, so they cannot push.
- **A GitHub App with webhooks.** This gives the strongest identity and
  real-time delivery, but needs app registration, a public webhook URL, and
  installation flows. It is too heavy for the first version.
- **Pull and push together.** This gives the benefits of both and the costs
  of both. Rejected for the first version.

## Consequences

- Results appear only after a collection (opening CI Runs or the CI tab, or
  Refresh), not in real time. The CI tab's "Active in N repos" counts only
  collected runs.
- The token needs Actions read access to download artifacts. A classic token
  needs the `workflow` scope to install the workflow by pull request.
- Artifacts expire (90 days by default), so a run collected after expiry is
  recorded as an error without results.
- Collection costs GitHub API calls per installation and is bounded by a
  window and a run limit.
- Trust limit: the artifact is written inside a job that runs the pull
  request's code. The workflow restores `.devdigest/` from the base commit,
  so a pull request cannot change its own manifest, skills, runner, or gate.
  GitHub still takes the workflow file itself from the pull request, so a
  person who can push branches to the repository can change it in their own
  pull request and forge that run's result. The checks stop forks and
  mismatched commits or repositories, not repository writers.
- Moving to push or a GitHub App later needs a new endpoint and a new
  authenticity model, so this decision is costly to reverse once users depend
  on the artifact format.
