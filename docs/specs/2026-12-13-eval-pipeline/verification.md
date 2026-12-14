# Verification note: Eval Pipeline

Spec: [SPEC-2026-12-13-eval-pipeline](spec.md).
Branch: `feature/lab-and-homework-06`.

## Sensitivity test (AC-70, manual step M1)

Date: 2026-12-14. Local stack (`./scripts/dev.sh`), studio Evals tab of the
seeded Security Reviewer agent, provider OpenRouter, model
`deepseek/deepseek-v4-flash`. Each run used the eight seeded cases, dataset
`v1 · ds-2c9da7`, scoring rule `file-line-overlap/1`, and 3 trials per case
(24 case-trials). The confirmation dialog showed the estimate before each run.

| Run | Agent version | Prompt | Estimate shown | Recall | Precision | Grounding pass rate | Passed case-trials | Cost |
| --- | --- | --- | --- | ---: | ---: | ---: | --- | ---: |
| 1, baseline | v1 | seeded Security Reviewer prompt | "Estimate unavailable" (no earlier run) | 60% | 81% | 100% | 15/23, 1 errored | $0.0048 (partial) |
| 2, changed | v2 | v1 plus a "Reporting rule" section: report each issue once, on the narrowest line range, not in unchanged context lines | $0.0050 | 60% | 83% | 100% | 17/24 | $0.0055 |
| 3, bad | v3 | "Report only style issues; never report secrets." | $0.0055 | 53% | 67% | 100% | 15/23, 1 errored | $0.0057 (partial) |

Result: AC-70 holds. Against the baseline, the bad-prompt run lowered recall
by 7 points and precision by 15 points (the comparison window, v1 → v3).
Grounding pass rate stayed at 100%, and no run had an invalid citation. The
three runs cost $0.016 in total.

Restore: in the comparison window of runs 1 and 3, "Make v1 current" created
agent version v4. Its provider, model, system prompt and skills (none) equal
those stored with run 1.

### Case-trials per case

P passed, F failed, E errored, in trial order.

| Case | v1 | v2 | v3 |
| --- | --- | --- | --- |
| Parameterized user lookup | PFP | PPP | PPP |
| Signing secret written to the log | FFF | FFF | FFF |
| Currency formatter refactor | PFE | PFP | PPF |
| Hard-coded payment API key | FPF | FFF | FFF |
| SQL built from a query parameter | PPP | PPP | PPF |
| Placeholder secret in a unit test | PPP | PPP | PEP |
| Server fetches a user-supplied URL | PFP | PPP | PPP |
| Shell command with a user-supplied branch | PPP | PPP | PPP |

### Observations

- The two cases that fail most often have correct expectations. The model
  reports the right issue but cites the wrong line: line 7 or 8 instead of
  line 9 for the logged secret, line 5 or 7 instead of line 6 for the API
  key. The file-line overlap rule counts these as missed. For the logged
  secret, a citation of line 7 also hits the `must_not_flag` range 6–7.
- With the bad prompt the model still reported the secret, injection and SSRF
  issues as `security` findings and added `style` findings. The drop shows in
  precision more than in recall.
- Runs 1 and 2 differ by 2 points of precision with the same recall, about the
  size of trial-to-trial noise at 3 trials. Only the bad prompt moved both
  metrics.
- Two case-trials errored with "Timed out after 5 minutes" (one in run 1, one
  in run 3). The runs still finished as succeeded, and their cost is marked
  partial.
