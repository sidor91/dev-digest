# DevDigest

DevDigest is a local-first pull request review tool. It helps a reviewer understand what a pull request changes and what else that change can affect.

## Language

### Blast radius

**Blast radius**:
The map of what else in the repository a pull request can affect. It lists the pull request's changed symbols, their callers, and the affected endpoints and crons. It is read from the repository index, never recomputed for one request.
_Avoid_: Impact map, impact analysis, dependency graph

**Changed symbol**:
A function, class, or other named declaration that is declared in a file the pull request changes.
_Avoid_: Changed function, touched symbol

**Caller**:
A place in another file that imports or calls a changed symbol, identified by file, line, and enclosing symbol. A file the pull request also changes can still hold a caller. The file that declares the symbol never does.
_Avoid_: Consumer, dependent, usage, reference

**Affected endpoint**:
An HTTP route, written as `METHOD /path`, that is declared in a file holding a caller of a changed symbol.
_Avoid_: Impacted route, touched API

**Affected cron**:
A scheduled job declared in a file holding a caller of a changed symbol.
_Avoid_: Affected job, cron/job

**Degraded blast radius**:
A blast radius that is known to be incomplete, together with the reason: the feature is turned off, the repository index failed, is partial, or is missing, or the repository is too large to index.
_Avoid_: Partial result, empty map

### Repository index

**Repository index**:
The symbols, references, file ranks, and file facts that DevDigest builds for a repository when it clones it, recorded at one commit, the indexed commit.
_Avoid_: Repo map, code index (when you mean the stored data)

**Indexed commit**:
The commit at which the repository index was last built. Line numbers in a blast radius refer to this commit.
_Avoid_: Last sync, base commit

### Onboarding tour

**Onboarding tour**:
The five-part tour of one repository: Architecture overview, Critical paths, How to run locally, Guided reading path, and First tasks. The system picks its files, order, and tasks from the repository index at the indexed commit; one model call writes only the prose, the diagram, the one-line reasons, and run-command proposals. One tour is stored per repository and replaced on each generation.
_Avoid_: Onboarding guide, onboarding doc, onboarding page (the add-repository page at `/onboarding` is a different screen)

**Critical path**:
A top-ranked eligible file of the repository, listed with the number of files that import it. Eligible means not a test, configuration, declaration, migration, or fixture file, and not named `styles.*` or `constants.*`. The tour lists the top 5.
_Avoid_: Dependency chain, call chain (`getCriticalPaths` in repo-intel returns chains and is a different thing)

**Reading path**:
The ordered list of up to 8 files, starting at the primary entry point and following the import graph breadth-first, that a newcomer reads in the order a request flows through the code.
_Avoid_: Reading list, learning path

**First task**:
A `TODO` or `FIXME` line in an indexed non-test source file, with its path, line, marker, and text. The tour lists at most 10, found without a model call.
_Avoid_: Starter issue, good first issue

### PR Brief

**PR Brief**:
The stored, model-written summary, Risk areas, and Review focus of one pull request at one head commit. The system builds it from precomputed facts (stored Intent, blast radius, latest review, changed files) and one model call. One brief is stored per pull request and replaced on each generation; it is reported out of date when the head commit moves on.
_Avoid_: Risk brief (that is the name of its model feature in Settings), PR summary, digest

**Review focus**:
The ordered `file:line — reason` places in changed files of the pull request that a reviewer should read first. Selecting one opens the Files changed tab at that file and line.
_Avoid_: Hotspots, reading list (the Onboarding tour's Reading path is a different thing)

**Risk area**:
One concrete risk of a pull request, with a title, severity, explanation, and files from the pull request or its blast radius. Shown in the Intent card.
_Avoid_: Risk chip (the Intent's own short risk labels), finding (a reviewer agent's result)

### Eval pipeline

**Eval case**:
A saved input of one reviewer agent: a unified diff, the pull request title and description, and expectations about what the agent must find and must not flag. It is stored with the agent and can be made from a finding or written by hand.
_Avoid_: Test case, fixture (the eval cases of the `evals/` package test Claude Code skills and agents, not product agents)

**Expectation**:
A statement in an Eval case about one file and a range of new-side lines of its diff. It is either `must_find` or `must_not_flag`.
_Avoid_: Assertion, label

**must_find**:
An Expectation that the agent must report a problem touching its file and line range. A kept finding that overlaps the range counts as found.
_Avoid_: Positive case, expected finding

**must_not_flag**:
An Expectation that a report touching its file and line range is a mistake. A kept finding that overlaps the range counts as a false positive.
_Avoid_: Negative case, false-positive guard

**Expect no findings**:
A flag of an Eval case meaning that any kept finding in the case is a mistake.
_Avoid_: Clean case, empty case

**Eval run**:
One execution of an agent's frozen Eval cases under a frozen copy of its configuration, with 1 to 5 trials. It copies the cases, the configuration, and the Scoring rule version when it starts and is scored only from those copies.
_Avoid_: Eval job, benchmark, review run (a review run reviews a pull request)

**Case-trial**:
One execution of one Eval case inside an Eval run. A run has cases × trials of them.
_Avoid_: Attempt, sample

**Dataset version**:
The identity of an Eval run's frozen case set: a content fingerprint and a per-agent number, shown for example as `v3 · ds-1a2b3c`. Runs with the same fingerprint used the same cases.
_Avoid_: Case set version, snapshot

**Scoring rule version**:
The version of the match and metric rules that scored an Eval run, for example `file-line-overlap/1` ([ADR-0001](docs/adr/0001-mechanical-eval-scoring.md)): a finding matches an Expectation when it has the same file and an overlapping line range. Runs scored by different versions are not directly comparable.
_Avoid_: Metric version, scorer version

**Grounding pass rate**:
The kept findings of an Eval run divided by its kept and dropped findings. The review engine keeps a finding whose range touches a hunk of its file and drops the rest; dropped findings do not count toward recall, precision, or whether a case passes.
_Avoid_: Accuracy, citation score

**Invalid citation**:
A dropped finding: one whose cited range does not touch a hunk of its file in the diff. An Eval run reports their number next to the Grounding pass rate.
_Avoid_: Hallucination, bad finding

**Trial run**:
A single execution of one Eval case from the case editor or a case row, with the agent's current configuration. Its result is shown and never stored, so it is not part of any Eval run.
_Avoid_: Test run, dry run

### Multi-Agent Review

**Multi-run**:
One launch of a chosen set of agents (1 to 50) on one pull request. It groups one agent run per distinct agent. It is the unit the results page shows, and it is not an Eval run ([spec](docs/specs/2026-12-17-multi-agent-review/spec.md)).
_Avoid_: Batch, multi-agent job

**Finding cluster**:
A group of findings of one multi-run that the clustering rule treats as the same issue: same file, line ranges that share at least one line, and similar titles. Matching is transitive, and a finding that matches no other is a cluster of one. Clusters are computed on every read and never stored.
_Avoid_: Duplicate group, merged finding

**Take**:
One agent's stance on one Finding cluster: the highest severity among its findings in the cluster, `did not flag`, `failed`, or `pending`.
_Avoid_: Vote, opinion

**Conflict**:
A Finding cluster where at least one agent flagged it and at least one did not, or where the agents that flagged it gave different severities. The results page shows conflicts under "Where agents disagree".
_Avoid_: Disagreement (as a name of the data), mismatch

**Removed finding**:
A finding the model returned that the review engine removed before saving, by one of three filters: the grounding gate, the out-of-scope filter (a non-critical finding outside the PR Intent's scope), or the repeated-critical filter (a critical finding that repeats an earlier one). The run trace lists them with the filter and a reason.
_Avoid_: Lost finding, hidden finding

### Export to CI

**CI installation**:
One agent exported to one GitHub repository, with its workflow and config. It is pending until the first real review of it is collected, then active. A repository holds at most one installation; installing another agent replaces it after confirmation.
_Avoid_: CI integration, CI setup, deployment

**CI run**:
One run of an installation's workflow on GitHub for a pull request, collected into DevDigest with its verdict, finding counts, and link to GitHub.
_Avoid_: Pipeline, build, review run (an agent run started in the Studio is a different thing)

**CI verdict**:
The status of a CI run: `running` (queued or in progress), `passed`, `blocked` (the agent's gate tripped), or `error` (no usable result, or the run failed). Not the same as a review's verdict on a pull request.
_Avoid_: Check result, conclusion

**Fail CI on**:
The agent's `ci_fail_on` gate (never, critical, warning, any): the lowest finding severity that makes a CI run `blocked`.
_Avoid_: Fail threshold, severity gate
