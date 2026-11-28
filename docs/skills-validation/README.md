# DevDigest Skills validation

Validated on 2026-11-27 against the [correction specification](https://chatgpt.com/space/page_725f5e04f058819182c9f37a6f1dfa27) and the [original Skills plan](https://chatgpt.com/space/page_3e59dd4607a08191941608d7072a52e0). The checkout was `/Users/serhiisydorenko/.codex/worktrees/lab-and-homework-02/lab-and-homework-02` on `codex/goit-homework-plan` at `3ff7ffc9ddc4d5d6efea47cab1deb862e864b0a4`, with the existing uncommitted change set. The PR base and merge base were `a2962494211970ff084fc0cf0b3f243838f3dd7c`. The [manual self-review](pr-self-review.md) records the diff layers and criteria.

| Requirement | Acceptance evidence |
| --- | --- |
| 1. Repeatable demo seed | On fresh PostgreSQL, concurrent seeds created one Test Quality Reviewer with three ordered links. A separate database seeded with the old code migrated from `0012` to `0013`. After a rename, body edit, pause and reorder, two concurrent `pnpm db:seed` calls preserved all original IDs, records, snapshots and link values. The same-name custom skill kept its own ID. |
| 2. Line diff and restore | Chrome showed both columns for `A / keep / Z` and `B / keep / Y`, with only the changed lines highlighted. Restoring v1 after v2 produced v3 and showed v1 Markdown in Config and Preview. Client tests covered pure insertion, pure deletion, identical text, blank lines and exact column text. Chrome loaded the background worker and verified the common line and both exact columns on a 1,301-line comparison. |
| 3. Prompt and attribution | The Postgres integration test checked the actual request at the stubbed LLM adapter, stored trace, metadata and Stats. An empty body and a whitespace-only body each yielded one completed run and one finding without attribution or a Skills block. The mixed snapshot preserved original whitespace and order and counted one finding for each included skill. Editing after Run All launched affected the next launch. A historical run with an explicit null block kept its place in the denominator and lost its erroneous skill attribution. |
| 4. Catalog | Chrome opened the first skill in Config by default, honored a valid deep link on reload and fell back from an unknown ID. At 1280 × 780, the last card stayed visible with the header and tabs while the list and form scrolled independently. At 390 × 844 the search, selection and Markdown form were usable. The client regression covered a reorder on background refresh and one bulk summaries request. |
| 5. Config draft | In Chrome, Preview rendered the draft, changing Enabled kept its text, and Cancel restored the original estimate and body. A metadata-only save kept v1. One body save produced v2. The trace estimate still came from the complete submitted Skills block. |
| 6. Stats | The eight-run fixture in PostgreSQL and Chrome showed **1 / 25% / 66.7% / 4**, with two findings each in `bug` and `test`. The card and Stats agreed. The integration test also counted an eligible link for an agent excluded from Run All. The seeded catalog and empty Stats covered missing denominators and zero findings. |
| 7. Agent Editor | In Chrome the filter preserved **2 of 10 enabled**. Global pause and resume changed the count to **1 of 10** and back to **2 of 10**. The checkbox, Unlink menu and drag reorder worked, and the saved order survived reload. |

## Controlled experiment

Reviewed the local synthetic PR `example/checkout#1` at commit `b10d51c1c4cd7a2a40f44bb3c100a78cfa139e11`. The [fixture patch](shipping-fixture.patch) adds a shipping quote and one test at 7,500 cents. That test leaves the `RangeError` branch and equality at 5,000 cents uncovered.

Both runs used Test Quality Reviewer v1, agent `f10ba14a-b1f0-4431-b75d-6b42ef3536e5`, OpenRouter model `deepseek/deepseek-v4-flash`, and single-pass mode with Repo Intel off. The system prompt, PR description, diff, and remaining assembled request matched byte for byte after removing the Skills block. Only the four per-agent enabled flags changed. The block order was Error branch coverage, Mock fidelity, Exact boundary values, and Deterministic tests.

| Condition | Run ID | Findings | Prompt tokens reported by provider | Skills estimate |
| --- | --- | ---: | ---: | ---: |
| [Skills off](skills-off.trace.json) | `0e3fefc4-7618-4fca-a7df-58b4dcc241d0` | 3 WARNING | 854 | 0 |
| [Skills on](skills-on.trace.json) | `ad116652-2b59-4e41-af29-f11680e35a9c` | 3 WARNING | 1,054 | 199 |

Both runs returned `comment`, scored 64, and grounded 3 of 3 findings. Each flagged invalid-input coverage, the exact threshold, and standard shipping below the threshold. The enabled run cited the validation guard and threshold comparison directly and proposed 4,999, 5,000, and 5,001 as adjacent boundary inputs. The expected difference in finding presence did not occur in this pair. The [persisted findings and run metadata](results.json) capture both outputs.

The off trace lacked skill metadata and a Skills block. The on trace recorded the four skill IDs and v1 snapshots and estimated 199 tokens for the block. The provider reported a 200-token difference in total prompt use. For this acceptance pass, the saved artifacts were replayed into an isolated PostgreSQL database. After the imported skill was renamed and its Markdown changed to v2, the trace API returned the same historical payload. Chrome displayed the archived Skills text and the 199-token estimate with Skills on. The off trace showed no Skills block. Stats still attributed one run, three `test` findings and zero decisions to the historical skill.

The [new import demo](import-demo.webm) runs for 21 seconds at 1440 × 1050. It shows three seeded links, the `exact-boundary.md` preview and its disclosure about the file author's instructions, confirmation, linking, moving the fourth skill up, saving and reloading the agent. The saved order is Error branch coverage, Mock fidelity, Exact boundary values and Deterministic tests.

## Package checks

| Package | Commands and result |
| --- | --- |
| Server | `pnpm test` 217/217 across 29 files, including real Postgres integration. `pnpm typecheck` and `pnpm build` passed. The upgrade and seed checks used PostgreSQL 16 with pgvector. |
| Client | `pnpm test` 59/59 across 17 files. `pnpm typecheck` and `pnpm build` passed. The pnpm 10 frozen lockfile check passed. |
| Reviewer core | `npm test` 29/29 and `npm run typecheck` passed. |
| E2E | `./scripts/e2e.sh` 8/8 on isolated Postgres and Chrome. `npm run typecheck` in `e2e/` passed. |
| Repository | `node server/architecture/check.mjs` and `node --test server/architecture/check.test.mjs` passed. |
