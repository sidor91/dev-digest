# ADR-0001: Score eval runs mechanically by file and overlapping line range

Status: accepted
Date: 2026-12-13
Supersedes: none

## Context

The eval pipeline ([SPEC-2026-12-13-eval-pipeline](../specs/2026-12-13-eval-pipeline/spec.md))
runs a reviewer agent on a frozen set of eval cases. Each case has
expectations: a `must_find` expectation names a file and a line range where
the agent must report a problem, and a `must_not_flag` expectation names a
file and a line range where a report is a mistake. A case can also say that
the agent must report nothing. Every run needs a rule that decides whether an
agent finding matches an expectation. Recall, precision and the number of
cases passed depend on this rule.

The run history is the product. Users change a system prompt, a model or a
skill and compare a new run with an older one. A comparison means something
only if both runs were scored by the same rule, and if the same agent answer
always gets the same score.

The review engine already gives every finding a file and a line range, and
already drops findings whose range does not touch the diff
(`reviewer-core/src/grounding.ts`, `groundFindings`). A known limit of that
check also applies here: an overlapping range does not prove that the finding
describes the same problem (see the 2026-11-26 entry in
`reviewer-core/INSIGHTS.md` on citations that end one line before the query
they describe).

## Decision

A finding matches an expectation when both have the same file path and their
line ranges overlap, with both ends inclusive. The match rule does not use
the finding's title, rationale, severity, category or kind, and it makes no
model call. Severity, category and title may be stored with an expectation for
display only.

Recall, precision, grounding pass rate and the number of cases passed are
computed only from such matches and from the engine's kept and dropped
findings. Together these rules are scoring rule version
`file-line-overlap/1`. A future score for the quality of a finding's explanation, for
example one given by an AI judge, will be a separate metric with its own name.
It will never change recall, precision or whether a case passes.

```mermaid
flowchart TD
  finding[Kept finding] --> sameFile{Same file path as the expectation?}
  sameFile -- no --> noMatch[No match]
  sameFile -- yes --> overlap{Line ranges overlap, ends inclusive?}
  overlap -- no --> noMatch
  overlap -- yes --> match[Match]
  match --> kind{Expectation kind}
  kind -- must_find --> found[Expectation found, finding is a true positive]
  kind -- must_not_flag --> hit[Expectation hit, finding is a false positive]
```

## Considered options

- **File and overlapping line range (chosen).** It is deterministic and free,
  a unit test can check it, and two runs of the same answers always get the
  same score. It cannot tell two different problems on the same lines apart.
  It also counts a finding at the right place with a wrong explanation as
  found.
- **An AI judge decides each match.** It can tell whether a finding describes
  the expected problem. But every run pays for extra model calls, the score
  changes between runs of the same answers, the judge's own model and prompt
  become part of the configuration being measured, and scoring can no longer
  be tested without a model.
- **Location first, then an AI judge on the matched pairs.** It costs less
  than judging every pair, but its results are as unstable as the judge's and
  scoring still needs a model.
- **Location plus equal category or severity, or similar titles.** It is
  still mechanical but stricter. Category and severity are labels the model
  chooses and they vary between runs (`reviewer-core/INSIGHTS.md`, 2026-12-01,
  on model-set `kind` values), so correct findings would be missed for
  reasons unrelated to the problem found.

## Consequences

- Scoring is a pure function of the stored expectations and the findings.
  The model-free eval check command tests it, and scoring never adds cost to
  a run.
- The rule has known limits, listed in the spec's Non-functional section:
  - two problems on the same lines count as one;
  - one finding can satisfy several overlapping `must_find` expectations;
  - several findings on one `must_find` each count as a true positive;
  - full-file finding kinds skip the engine's line check;
  - a renamed file or shifted lines break the match.
- Every run stores the version of the scoring rules that scored it. This ADR
  defines version `file-line-overlap/1`. Changing the rule later makes earlier
  runs incomparable with new ones. Such a change needs a new ADR that
  supersedes this one and a new scoring rule version. Comparisons, trends and
  metric changes then warn about, or skip, runs scored by a different version.
- A metric for explanation quality, if added, appears next to recall and
  precision and never replaces them.
