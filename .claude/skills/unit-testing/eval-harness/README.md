# unit-testing skill evals

Test cases and scripts that check whether the [unit-testing skill](../SKILL.md) changes the tests an agent writes. A run with the skill is compared with a run without it on the same task.

## Layout

```
.claude/skills/unit-testing/
├── SKILL.md
├── evals/                         # one folder per test case, the Skill Creator / `claude plugin eval` layout
│   └── <case-name>/
│       ├── prompt.md              # run settings, then the user's task
│       ├── case.yaml              # name and the expected outcome
│       ├── graders/NN-*.md        # one checkable statement per file
│       ├── files/                 # the fixture: code the agent writes tests for
│       └── place-files.sh         # copies files/ into the run folder (for the CLI)
└── eval-harness/
    ├── prepare.mjs                # creates an iteration folder from evals/
    ├── run.sh                     # runs the tests in one folder with the server's Vitest
    ├── run-all.sh                 # runs the tests of every run in an iteration
    └── vitest.config.mjs          # used by run.sh
```

Results go to `.scratch/unit-testing-eval/iteration-<N>/`, which Git ignores:

```
iteration-<N>/
├── <case-name>/
│   ├── eval_metadata.json         # prompt and assertions for the viewer
│   ├── with_skill/
│   │   ├── outputs/               # fixture + the test the agent wrote
│   │   ├── vitest.log, vitest.exit
│   │   ├── grading.json
│   │   └── timing.json
│   └── without_skill/             # the same for the run without the skill
├── benchmark.json
└── benchmark.md
```

## Run an iteration

Commands run from the repository root. `run.sh` needs `vitest` and `zod` in `server/node_modules`; in a worktree without them it uses the main checkout's, or `EVAL_NODE_MODULES`.

1. Prepare the folders:

   ```bash
   node .claude/skills/unit-testing/eval-harness/prepare.mjs .scratch/unit-testing-eval/iteration-1
   ```

   To compare with an earlier version of the skill, copy its `SKILL.md` to `.scratch/unit-testing-eval/skill-snapshot-<name>/` and add the configuration `old_skill`: `prepare.mjs <iteration dir> with_skill old_skill without_skill`.

2. Ask Claude Code to run the evals with the Skill Creator skill. For each case it starts one agent per configuration with the same task: one told to read `SKILL.md`, one told to read the snapshot (`old_skill`), and one told to read no skill. Each writes into its `outputs/` folder, runs `run.sh` there, and saves its final reply as `report.md`. Subagents may be refused writing `report.md`; then save their reply there yourself.

3. Run every test the agents wrote:

   ```bash
   .claude/skills/unit-testing/eval-harness/run-all.sh .scratch/unit-testing-eval/iteration-1
   ```

4. Grade each run in three steps with `grade.mjs`. Graders that code can decide (tests pass, no snapshots, a comment before each assertion, stubs and cleanup, `MockLLMProvider`) are listed in its `SCRIPT_CHECKS`; the rest go to a judge agent that does not know which run is which.

   ```bash
   node .claude/skills/unit-testing/eval-harness/grade.mjs script .scratch/unit-testing-eval/iteration-1
   node .claude/skills/unit-testing/eval-harness/grade.mjs blind .scratch/unit-testing-eval/iteration-1 <key file outside .scratch>
   ```

   Then start one judge agent per case on `iteration-1/blind/<case>/`: it grades the statements in `graders.json` for runs A, B, C and writes `<letter>/judge-checks.json`. Keep the key file away from the judge. Then:

   ```bash
   node .claude/skills/unit-testing/eval-harness/grade.mjs merge .scratch/unit-testing-eval/iteration-1 <key file>
   ```

   `grading.json` marks each verdict `[script]` or `[judge]`.

5. Aggregate and build the viewer with the Skill Creator scripts: `python -m scripts.aggregate_benchmark <iteration dir> --skill-name unit-testing`, then `eval-viewer/generate_review.py <iteration dir> --skill-name unit-testing --benchmark <iteration dir>/benchmark.json --static <iteration dir>/review.html`. Open `review.html` in a browser.

For the next iteration, use a new folder (`iteration-2`) and pass `--previous-workspace` to the viewer.

## Add a case

1. Create `evals/<case-name>/` with a lowercase hyphenated name that says what is tested.
2. Put the code under test in `files/`, with no comments that hint at the expected test.
3. Copy `prompt.md`, `case.yaml`, and `place-files.sh` from an existing case and change the task, the name, and the expected outcome. End the prompt with `Input files: <names>`.
4. Write one statement per rule the case should exercise in `graders/NN-few-words.md`, with the same front matter as the other graders. Make each statement checkable from the test file or its run.

The same cases also run with the Claude Code CLI from the skill folder: `claude plugin eval . --allow-tools Write,Edit,Bash --scaffold`. These are billed model runs.
