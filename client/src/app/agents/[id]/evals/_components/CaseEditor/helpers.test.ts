import { describe, expect, it } from "vitest";
import type { EvalCaseResult, EvalExpectation } from "@devdigest/shared/contracts/eval";
import { ApiError } from "../../../../../../lib/api";
import {
  caseFormOf,
  caseInputOf,
  caseIssuesFromError,
  diffCoverage,
  diffFilePaths,
  diffNotice,
  diffStatus,
  editorBlockers,
  expectationsJson,
  formatCost,
  formatDuration,
  formatLines,
  isLineHighlighted,
  newExpectation,
  parseCaseDiff,
  rowWarning,
  trialCounts,
  type DiffRow,
} from "./helpers";

// Two files; config.ts covers new lines 10..13 (11 is added), util.ts covers 1..2.
const TWO_FILES = [
  "diff --git a/src/config.ts b/src/config.ts",
  "--- a/src/config.ts",
  "+++ b/src/config.ts",
  "@@ -10,3 +10,4 @@",
  " export const config = {",
  "+  stripeKey: 'sk_test_x',",
  "-  old: 1,",
  "   port: 3000,",
  " };",
  "diff --git a/src/util.ts b/src/util.ts",
  "--- a/src/util.ts",
  "+++ b/src/util.ts",
  "@@ -1 +1,2 @@",
  " a",
  "+b",
].join("\n");

function expectation(overrides: Partial<EvalExpectation> = {}): EvalExpectation {
  return { kind: "must_find", file: "src/config.ts", start_line: 11, end_line: 11, ...overrides };
}

describe("parseCaseDiff", () => {
  it("reads each file's path and the new-side lines its hunks cover", () => {
    const diff = parseCaseDiff(TWO_FILES);
    // Both files are found, in diff order, with the new-side lines of context and added lines.
    expect(diff.files).toEqual([
      {
        path: "src/config.ts",
        hunks: [{ newStart: 10, newLines: 4, newLineNumbers: [10, 11, 12, 13] }],
      },
      { path: "src/util.ts", hunks: [{ newStart: 1, newLines: 2, newLineNumbers: [1, 2] }] },
    ]);
  });

  it("numbers added and context rows on the new side and leaves deleted rows unnumbered", () => {
    const rows = parseCaseDiff(TWO_FILES).rows.filter((row) => row.file === "src/config.ts");
    // Rows keep their diff order; a deletion consumes no new-side line.
    expect(rows.map((row) => [row.kind, row.newLine ?? null])).toEqual([
      ["hunk", null],
      ["ctx", 10],
      ["add", 11],
      ["del", null],
      ["ctx", 12],
      ["ctx", 13],
    ]);
    // A row's text drops the one-character diff prefix.
    expect(rows[2]?.text).toBe("  stripeKey: 'sk_test_x',");
  });

  it("reads a diff without a `diff --git` line from its `+++` header", () => {
    const diff = parseCaseDiff("--- a/a.ts\n+++ b/a.ts\n@@ -1,1 +1,1 @@\n-x\n+y");
    // The `+++` path names the file.
    expect(diff.files.map((file) => file.path)).toEqual(["a.ts"]);
  });

  it("drops a deleted file, which has no new-side path", () => {
    const diff = parseCaseDiff(
      "diff --git a/gone.ts b/gone.ts\n--- a/gone.ts\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-x",
    );
    // A file with no new-side path cannot be named by an expectation.
    expect(diff.files).toEqual([]);
  });

  it("reads a hunk header without line counts as one line", () => {
    const diff = parseCaseDiff("+++ b/a.ts\n@@ -3 +7 @@\n+y");
    // The omitted count is 1, as in `git diff`.
    expect(diff.files[0]?.hunks[0]).toMatchObject({ newStart: 7, newLines: 1 });
  });
});

describe("diffStatus", () => {
  it.each([
    ["an empty input", ""],
    ["a blank input", "  \n\t\n"],
  ])("reports %s as empty", (_label, raw) => {
    // Nothing was pasted yet.
    expect(diffStatus(raw, parseCaseDiff(raw))).toBe("empty");
  });

  it.each([
    ["text that is not a diff", "hello world"],
    ["a file header without a hunk", "+++ b/a.ts\n"],
    ["a hunk before any file header", "@@ -1 +1 @@\n+x"],
  ])("reports %s as unparseable", (_label, raw) => {
    // AC-11: a diff needs at least one file with at least one hunk.
    expect(diffStatus(raw, parseCaseDiff(raw))).toBe("unparseable");
  });

  it("reports a file with a hunk as ok", () => {
    // AC-11: one file with one hunk is enough.
    expect(diffStatus(TWO_FILES, parseCaseDiff(TWO_FILES))).toBe("ok");
  });
});

describe("diffFilePaths", () => {
  it("lists each file of the diff once, in diff order", () => {
    const repeated = `${TWO_FILES}\ndiff --git a/src/config.ts b/src/config.ts\n+++ b/src/config.ts\n@@ -40 +40 @@\n+z`;
    // AC-10: the expectation's file is chosen from the files in the diff.
    expect(diffFilePaths(parseCaseDiff(repeated))).toEqual(["src/config.ts", "src/util.ts"]);
  });

  it("lists no file for an empty diff", () => {
    // Nothing to choose from before a diff is pasted.
    expect(diffFilePaths(parseCaseDiff(""))).toEqual([]);
  });
});

describe("rowWarning", () => {
  const coverage = diffCoverage(parseCaseDiff(TWO_FILES));

  it("names the file and lines of an expectation whose file is not in the diff", () => {
    const row = expectation({ file: "src/other.ts", start_line: 3, end_line: 5 });
    // AC-6: the warning names the file and lines.
    expect(rowWarning(row, coverage)).toEqual({
      code: "file_not_in_diff",
      file: "src/other.ts",
      start: 3,
      end: 5,
    });
  });

  it.each([
    ["ends one line before the hunk", 1, 9],
    ["starts one line after the hunk", 14, 20],
  ])("names the file and lines of a range that %s", (_label, start, end) => {
    // AC-6: a range that touches no hunk is named with its file and lines.
    expect(rowWarning(expectation({ start_line: start, end_line: end }), coverage)).toEqual({
      code: "lines_outside_hunks",
      file: "src/config.ts",
      start,
      end,
    });
  });

  it.each([
    ["ends on the hunk's first line", 1, 10],
    ["starts on the hunk's last line", 13, 30],
    ["lies inside the hunk", 11, 11],
    ["spans the whole hunk", 1, 100],
  ])("accepts a range that %s", (_label, start, end) => {
    // AC-6: a range that shares a line with a hunk is fine.
    expect(rowWarning(expectation({ start_line: start, end_line: end }), coverage)).toBeNull();
  });

  it("uses a hunk's declared range when it lists no lines", () => {
    const declared = diffCoverage(parseCaseDiff("+++ b/a.ts\n@@ -1,0 +5,3 @@"));
    // The engine treats a hunk without line rows as covering its declared new range (5..7).
    expect(rowWarning(expectation({ file: "a.ts", start_line: 7, end_line: 7 }), declared)).toBe(
      null,
    );
    // Line 8 lies past the declared range.
    expect(rowWarning(expectation({ file: "a.ts", start_line: 8, end_line: 8 }), declared)).toEqual(
      { code: "lines_outside_hunks", file: "a.ts", start: 8, end: 8 },
    );
  });

  it("uses the last entry of a file that appears twice in the diff", () => {
    const repeated = diffCoverage(
      parseCaseDiff(
        "diff --git a/a.ts b/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n+x\ndiff --git a/a.ts b/a.ts\n+++ b/a.ts\n@@ -40 +40 @@\n+y",
      ),
    );
    // The engine keeps the last entry of a path, so line 1 is no longer covered.
    expect(rowWarning(expectation({ file: "a.ts", start_line: 1, end_line: 1 }), repeated)).toEqual(
      { code: "lines_outside_hunks", file: "a.ts", start: 1, end: 1 },
    );
  });

  it.each([
    ["a start line below 1", 0, 12],
    ["an end line before the start line", 12, 11],
    ["a missing start line", Number.NaN, 12],
    ["a fractional end line", 11, 11.5],
  ])("leaves %s to the server's reason", (_label, start, end) => {
    // AC-13: a malformed range is reported by the save, not as a hunk warning.
    expect(rowWarning(expectation({ start_line: start, end_line: end }), coverage)).toBeNull();
  });
});

describe("editorBlockers", () => {
  const ready = { name: "stripe-key-leak", diff: "ok" as const, warnings: [null], busy: false };

  it("allows Save and Run case for a named case with a parsed diff and no warning", () => {
    // Nothing blocks either action.
    expect(editorBlockers(ready)).toEqual({ canSave: true, canRun: true });
  });

  it.each([
    ["a blank name", { name: "   " }],
    ["an empty diff", { diff: "empty" as const }],
    ["an unparseable diff", { diff: "unparseable" as const }],
    [
      "a row warning",
      { warnings: [null, { code: "file_not_in_diff" as const, file: "x", start: 1, end: 1 }] },
    ],
    ["a request in flight", { busy: true }],
  ])("disables Save and Run case for %s", (_label, change) => {
    // AC-6 and AC-11: Save and Run case stay disabled until the case can be sent.
    expect(editorBlockers({ ...ready, ...change })).toEqual({ canSave: false, canRun: false });
  });
});

describe("caseIssuesFromError", () => {
  function invalid(details: unknown) {
    return new ApiError("The eval case is invalid", 422, "validation_error", details);
  }

  it("ignores an error that is not an API error", () => {
    // Only API answers carry reasons.
    expect(caseIssuesFromError(new Error("boom"))).toBeNull();
  });

  it.each([
    ["a rate limit", new ApiError("Too many", 429, "internal_error")],
    ["another 409", new ApiError("Busy", 409, "run_active")],
    ["a server error", new ApiError("Boom", 500, "internal_error")],
  ])("ignores %s, which the global toast reports", (_label, error) => {
    // These errors have no place in the form.
    expect(caseIssuesFromError(error)).toBeNull();
  });

  it("reports a taken name", () => {
    // AC-15: a 409 name_taken marks the name.
    expect(caseIssuesFromError(new ApiError("taken", 409, "name_taken"))).toEqual({
      nameTaken: true,
      form: [],
      rows: new Map(),
    });
  });

  it("puts each 422 reason on its row or on the form", () => {
    const issues = caseIssuesFromError(
      invalid([
        { instancePath: "/expectations", keyword: "no_expectations", message: "Add one." },
        {
          instancePath: "/expectations/1/end_line",
          keyword: "end_before_start",
          message: "End first.",
        },
        {
          instancePath: "/expectations/0",
          keyword: "conflicting_expectations",
          message: "Overlap.",
          params: { conflicts_with: 2 },
        },
        { instancePath: "/expectations/1/file", keyword: "file_not_in_diff", message: "No file." },
      ]),
    );
    // AC-12: a case-level reason goes to the form.
    expect(issues?.form).toEqual([
      { code: "no_expectations", message: "Add one.", conflictsWith: null },
    ]);
    // AC-13 and AC-14: row reasons go to their 0-based rows, with the other row of a conflict.
    expect([...(issues?.rows ?? new Map())]).toEqual([
      [
        1,
        [
          { code: "end_before_start", message: "End first.", conflictsWith: null },
          { code: "file_not_in_diff", message: "No file.", conflictsWith: null },
        ],
      ],
      [0, [{ code: "conflicting_expectations", message: "Overlap.", conflictsWith: 2 }]],
    ]);
    // A 422 is not a name conflict.
    expect(issues?.nameTaken).toBe(false);
  });

  it("puts a reason about another field on the form", () => {
    const issues = caseIssuesFromError(
      invalid([{ instancePath: "/input_diff", keyword: "diff_unparseable", message: "No hunk." }]),
    );
    // AC-11: a diff reason is not a row reason.
    expect(issues?.form).toEqual([
      { code: "diff_unparseable", message: "No hunk.", conflictsWith: null },
    ]);
  });

  it.each([
    ["no details", undefined],
    ["details that are not a list", { oops: true }],
    ["a detail without a path", [{ keyword: "x", message: "y" }]],
  ])("falls back to the error message for a 422 with %s", (_label, details) => {
    // The user still sees why the save failed.
    expect(caseIssuesFromError(invalid(details))).toEqual({
      nameTaken: false,
      form: [
        { code: "validation_error", message: "The eval case is invalid", conflictsWith: null },
      ],
      rows: new Map(),
    });
  });
});

describe("expectationsJson", () => {
  it("shows the expectations and the switch in the EvalCaseInput shape", () => {
    const json = expectationsJson({
      expectations: [
        expectation({ severity: "CRITICAL", category: "security", title: "Stripe key" }),
        expectation({ kind: "must_not_flag", file: "src/util.ts", start_line: 2, end_line: 2 }),
      ],
      expect_no_findings: false,
    });
    // AC-17: the view is the contract's JSON, display fields included when present.
    expect(JSON.parse(json)).toEqual({
      expectations: [
        {
          kind: "must_find",
          file: "src/config.ts",
          start_line: 11,
          end_line: 11,
          severity: "CRITICAL",
          category: "security",
          title: "Stripe key",
        },
        { kind: "must_not_flag", file: "src/util.ts", start_line: 2, end_line: 2 },
      ],
      expect_no_findings: false,
    });
    // The view is indented for reading.
    expect(json).toContain('\n  "expectations": [');
  });

  it("shows a missing line number as null", () => {
    const json = expectationsJson({
      expectations: [expectation({ start_line: Number.NaN })],
      expect_no_findings: true,
    });
    // An empty number field has no value in the JSON view.
    expect(JSON.parse(json)).toMatchObject({
      expectations: [{ start_line: null }],
      expect_no_findings: true,
    });
  });
});

describe("isLineHighlighted", () => {
  const added: DiffRow = { kind: "add", text: "x", file: "src/config.ts", newLine: 11 };

  it.each([
    ["the range's only line", true, 11, 11],
    ["the range's first line", true, 11, 13],
    ["the range's last line", true, 9, 11],
    ["a line after the range", false, 9, 10],
    ["a line before the range", false, 12, 13],
  ])("treats %s as highlighted: %s", (_label, highlighted, start, end) => {
    // AC-16: the selected row's lines are highlighted, and no others.
    expect(isLineHighlighted(added, expectation({ start_line: start, end_line: end }))).toBe(
      highlighted,
    );
  });

  it("does not highlight a line of another file", () => {
    // AC-16: only the row's file is highlighted.
    expect(isLineHighlighted(added, expectation({ file: "src/util.ts" }))).toBe(false);
  });

  it("does not highlight a row without a new-side line", () => {
    const deleted: DiffRow = { kind: "del", text: "x", file: "src/config.ts" };
    // A deleted line has no new-side number to match.
    expect(isLineHighlighted(deleted, expectation({ start_line: 1, end_line: 99 }))).toBe(false);
  });

  it("highlights nothing when no row is selected", () => {
    // AC-16: highlighting follows a selection.
    expect(isLineHighlighted(added, null)).toBe(false);
  });
});

describe("trialCounts", () => {
  function result(overrides: Partial<EvalCaseResult>): EvalCaseResult {
    return {
      case_id: null,
      case_name: "stripe-key-leak",
      case_deleted: false,
      trial: 1,
      status: "scored",
      error: null,
      expectations: [],
      kept_findings: [],
      dropped_findings: [],
      pass: true,
      cost_usd: null,
      duration_ms: 0,
      ...overrides,
    };
  }
  const finding = {
    id: "f1",
    severity: "CRITICAL" as const,
    category: "security" as const,
    title: "Key",
    file: "src/config.ts",
    start_line: 11,
    end_line: 11,
    rationale: "r",
    confidence: 0.9,
  };

  it("counts the must_find expectations as expected and the kept findings as got", () => {
    const counts = trialCounts(
      result({
        expectations: [
          { ...expectation(), outcome: "found" },
          { ...expectation({ start_line: 12, end_line: 12 }), outcome: "missed" },
          { ...expectation({ kind: "must_not_flag" }), outcome: "not_hit" },
        ],
        kept_findings: [finding],
        dropped_findings: [{ finding, reason: "outside the diff" }],
      }),
    );
    // "expected N, got M": must_not_flag rows and dropped findings are not counted.
    expect(counts).toEqual({ expected: 2, got: 1 });
  });

  it("expects nothing for a case that expects no findings", () => {
    // A case without expectations expects 0 findings.
    expect(trialCounts(result({}))).toEqual({ expected: 0, got: 0 });
  });
});

describe("formatCost", () => {
  it.each([
    [null, "—"],
    [0, "$0.00"],
    [0.0004, "$0.0004"],
    [0.01, "$0.01"],
    [0.0234, "$0.02"],
    [1.5, "$1.50"],
  ])("formats %s as %s", (usd, text) => {
    // AC-20: an unknown cost is a dash, and a cost under a cent keeps four decimals.
    expect(formatCost(usd)).toBe(text);
  });
});

describe("formatDuration", () => {
  it.each([
    [0, "0.0s"],
    [1800, "1.8s"],
    [125_049, "125.0s"],
  ])("formats %s ms as %s", (ms, text) => {
    // AC-20: the duration is shown in seconds with one decimal.
    expect(formatDuration(ms)).toBe(text);
  });
});

describe("formatLines", () => {
  it.each([
    [12, 12, "line 12"],
    [12, 14, "lines 12–14"],
    [Number.NaN, 14, "lines ?–14"],
    [12, Number.NaN, "lines 12–?"],
  ])("formats %s..%s as %s", (start, end, text) => {
    // AC-6: a warning names the lines; a missing number is a question mark.
    expect(formatLines(start, end)).toBe(text);
  });
});

describe("caseFormOf and caseInputOf", () => {
  const content = {
    name: "stripe-key-leak",
    input_diff: "",
    pr_title: "Add Stripe",
    pr_description: "Wires payments.",
    expectations: [expectation()],
    expect_no_findings: false,
    notes: null,
    source_finding_id: "finding-1",
  };

  it("opens missing notes and source as empty values", () => {
    // AC-2, AC-18: the editor shows the stored content, with empty notes as an empty field.
    expect(caseFormOf({ ...content, source_finding_id: undefined })).toEqual({
      ...content,
      notes: "",
      source_finding_id: null,
    });
  });

  it("sends blank notes as null and keeps the source finding", () => {
    // AC-5: the save keeps the source finding; blank notes are no notes.
    expect(caseInputOf({ ...caseFormOf(content), notes: "  " })).toEqual({
      ...content,
      notes: null,
    });
  });

  it("sends written notes as they are", () => {
    // Notes are free text and are not trimmed.
    expect(caseInputOf({ ...caseFormOf(content), notes: " Seeded from PR 12 " }).notes).toBe(
      " Seeded from PR 12 ",
    );
  });
});

describe("newExpectation", () => {
  it("starts on the first covered line of the diff's first file", () => {
    // AC-10: a new row names a file of the diff and a range inside its first hunk.
    expect(newExpectation(parseCaseDiff(TWO_FILES))).toEqual({
      kind: "must_find",
      file: "src/config.ts",
      start_line: 10,
      end_line: 10,
    });
  });

  it("starts on a hunk's declared first line when it lists no lines", () => {
    // The declared new range is the coverage of a hunk without line rows.
    expect(newExpectation(parseCaseDiff("+++ b/a.ts\n@@ -1,0 +5,3 @@"))).toMatchObject({
      file: "a.ts",
      start_line: 5,
      end_line: 5,
    });
  });

  it("starts with no file and line 1 before a diff is pasted", () => {
    // Without a diff there is no file to choose yet.
    expect(newExpectation(parseCaseDiff(""))).toEqual({
      kind: "must_find",
      file: "",
      start_line: 1,
      end_line: 1,
    });
  });
});

describe("diffNotice", () => {
  it.each([
    ["an empty diff of a draft without a diff", "empty", true, "diffUnavailable"],
    ["an empty diff of any other case", "empty", false, "diffEmpty"],
    ["an unparseable diff", "unparseable", true, "diffUnparseable"],
    ["a parsed diff", "ok", true, null],
  ] as const)("shows %s as %s", (_label, status, unavailable, notice) => {
    // AC-8 and AC-11: an empty or unparseable diff explains what to paste.
    expect(diffNotice(status, unavailable)).toBe(notice);
  });
});
