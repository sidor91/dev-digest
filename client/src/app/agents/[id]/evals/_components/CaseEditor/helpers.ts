/* helpers.ts — pure rules of the eval case editor (SPEC-2026-12-13-eval-pipeline, AC-6, AC-11..AC-17,
   AC-20). The server checks every case again and answers with its reasons (AC-12..AC-15); these rules
   give the same answer early, so the editor can warn and disable Save before a request. */
import { z } from "zod";
import type {
  EvalCaseDraft,
  EvalCaseInput,
  EvalCaseResult,
  EvalExpectation,
} from "@devdigest/shared/contracts/eval";
import { ApiError } from "../../../../../../lib/api";

// ---- Diff parsing ----

export interface DiffHunk {
  newStart: number;
  newLines: number;
  /** New-side lines of the hunk's context and added rows. */
  newLineNumbers: number[];
}

export interface DiffFile {
  path: string;
  hunks: DiffHunk[];
}

/** One line of the pasted diff as the diff view shows it. `file` is the new-side path of the file
    the line belongs to, or "" before a file starts; `newLine` is its new-side number. */
export interface DiffRow {
  kind: "meta" | "hunk" | "add" | "del" | "ctx";
  text: string;
  file: string;
  newLine?: number;
}

export interface CaseDiff {
  files: DiffFile[];
  rows: DiffRow[];
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/**
 * Parse a pasted unified diff into files, hunks and view rows.
 *
 * It follows the server's `parseUnifiedDiff` (`server/src/adapters/git/diff-parser.ts`) line for
 * line, because the server decides which files and lines a case diff has: a file starts at
 * `diff --git` (or at the first `+++` header), takes its path from `+++ b/…`, and is dropped when
 * it has no new-side path (a deleted file). Inside a hunk every line that is not an added or
 * deleted line counts as a context line, as the server counts it.
 */
export function parseCaseDiff(raw: string): CaseDiff {
  const files: DiffFile[] = [];
  const rows: DiffRow[] = [];
  let file: DiffFile | null = null;
  let hunk: DiffHunk | null = null;
  let cursor = 0;

  const flushHunk = () => {
    if (file && hunk) file.hunks.push(hunk);
    hunk = null;
  };
  const flushFile = () => {
    flushHunk();
    if (file) files.push(file);
    file = null;
  };
  const lines = raw.split("\n");
  // A trailing newline leaves an empty last element; the view does not show it.
  const shown =
    lines.length > 0 && lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;

  lines.forEach((line, index) => {
    const show = (row: Omit<DiffRow, "file">) => {
      if (index < shown) rows.push({ ...row, file: file?.path ?? "" });
    };
    if (line.startsWith("diff --git")) {
      flushFile();
      file = { path: "", hunks: [] };
      show({ kind: "meta", text: line });
      return;
    }
    if (line.startsWith("+++ ")) {
      // A header row belongs to no file's lines, so it is shown before the path is set.
      show({ kind: "meta", text: line });
      if (!file) file = { path: "", hunks: [] };
      const path = line.slice(4).replace(/^b\//, "").trim();
      if (path !== "/dev/null") file.path = path;
      return;
    }
    if (line.startsWith("--- ")) {
      show({ kind: "meta", text: line });
      return;
    }
    const header = line.match(HUNK_HEADER);
    if (header) {
      flushHunk();
      const newStart = Number(header[3]);
      hunk = { newStart, newLines: header[4] ? Number(header[4]) : 1, newLineNumbers: [] };
      cursor = newStart;
      show({ kind: "hunk", text: line });
      return;
    }
    if (!file || !hunk) {
      show({ kind: "meta", text: line });
      return;
    }
    const current: DiffHunk = hunk;
    if (line.startsWith("+")) {
      current.newLineNumbers.push(cursor);
      show({ kind: "add", text: line.slice(1), newLine: cursor });
      cursor++;
    } else if (line.startsWith("-")) {
      show({ kind: "del", text: line.slice(1) });
    } else {
      current.newLineNumbers.push(cursor);
      show({ kind: "ctx", text: line.slice(1), newLine: cursor });
      cursor++;
    }
  });
  flushFile();
  return { files: files.filter((f) => f.path !== ""), rows };
}

export type DiffStatus = "empty" | "unparseable" | "ok";

/** AC-11: a case diff needs at least one file with at least one hunk. */
export function diffStatus(raw: string, diff: CaseDiff): DiffStatus {
  if (raw.trim() === "") return "empty";
  return diff.files.some((file) => file.hunks.length > 0) ? "ok" : "unparseable";
}

/** The message under the Diff input: AC-8's request for a diff the server could not load, a hint
    for an empty diff, or AC-11's parse error. A parsed diff needs none. */
export function diffNotice(
  status: DiffStatus,
  diffUnavailable: boolean,
): "diffUnavailable" | "diffEmpty" | "diffUnparseable" | null {
  if (status === "ok") return null;
  if (status === "unparseable") return "diffUnparseable";
  return diffUnavailable ? "diffUnavailable" : "diffEmpty";
}

/** The files an expectation can name (AC-10), each once, in diff order. */
export function diffFilePaths(diff: CaseDiff): string[] {
  return [...new Set(diff.files.map((file) => file.path))];
}

/** A new expectation row (AC-10): `must_find` on the first covered line of the diff's first file,
    or on line 1 with no file before a diff is pasted. */
export function newExpectation(diff: CaseDiff): EvalExpectation {
  const first = diff.files[0];
  const hunk = first?.hunks[0];
  const line = hunk ? (hunk.newLineNumbers[0] ?? hunk.newStart) : 1;
  return { kind: "must_find", file: first?.path ?? "", start_line: line, end_line: line };
}

// ---- Hunk coverage (AC-6) ----

/** An inclusive range of new-side lines. */
type Span = readonly [first: number, last: number];

/** New-side lines that hunks cover, per file path, as sorted disjoint spans. */
export type Coverage = ReadonlyMap<string, readonly Span[]>;

/**
 * The lines the review engine treats as inside the diff, as `diffLines` in
 * `server/src/modules/eval/domain/case-rules.ts` computes them: a hunk's new-side lines, or its
 * declared new range when it has none, and the last entry of a path repeated in the diff wins.
 */
export function diffCoverage(diff: CaseDiff): Coverage {
  const coverage = new Map<string, readonly Span[]>();
  for (const file of diff.files) {
    const spans: Span[] = [];
    for (const hunk of file.hunks) {
      if (hunk.newLineNumbers.length > 0) {
        for (const line of hunk.newLineNumbers) spans.push([line, line]);
      } else {
        spans.push([hunk.newStart, hunk.newStart + Math.max(hunk.newLines, 1) - 1]);
      }
    }
    coverage.set(file.path, mergeSpans(spans));
  }
  return coverage;
}

function mergeSpans(spans: readonly Span[]): Span[] {
  const merged: [number, number][] = [];
  for (const [first, last] of [...spans].sort((a, b) => a[0] - b[0])) {
    const previous = merged[merged.length - 1];
    if (previous && first <= previous[1] + 1) previous[1] = Math.max(previous[1], last);
    else merged.push([first, last]);
  }
  return merged;
}

/** True for a range the server can check against hunks: whole numbers, start ≥ 1, end ≥ start. */
function isWellFormedRange(start: number, end: number): boolean {
  return Number.isInteger(start) && Number.isInteger(end) && start >= 1 && end >= start;
}

export interface RowWarning {
  code: "file_not_in_diff" | "lines_outside_hunks";
  file: string;
  start: number;
  end: number;
}

/**
 * AC-6: why an expectation cannot be saved against the diff, naming its file and lines, or null.
 * A malformed range is left to the server, which names its reason on the row (AC-13).
 */
export function rowWarning(row: EvalExpectation, coverage: Coverage): RowWarning | null {
  const { file, start_line: start, end_line: end } = row;
  const spans = coverage.get(file);
  if (!spans) return { code: "file_not_in_diff", file, start, end };
  if (!isWellFormedRange(start, end)) return null;
  const touches = spans.some(([first, last]) => first <= end && last >= start);
  return touches ? null : { code: "lines_outside_hunks", file, start, end };
}

/** AC-6, AC-11: whether Save and Run case may send the editor content now. */
export function editorBlockers(state: {
  name: string;
  diff: DiffStatus;
  warnings: readonly (RowWarning | null)[];
  busy: boolean;
}): { canSave: boolean; canRun: boolean } {
  const sendable =
    state.name.trim() !== "" &&
    state.diff === "ok" &&
    state.warnings.every((warning) => warning === null) &&
    !state.busy;
  return { canSave: sendable, canRun: sendable };
}

// ---- Server reasons (AC-12..AC-15) ----

export interface CaseIssue {
  /** The reason code, e.g. `end_before_start`, or the zod issue code of a contract failure. */
  code: string;
  /** The server's text, shown when the editor has no text of its own for `code`. */
  message: string;
  /** For `conflicting_expectations`: the 0-based row the reason's row overlaps (AC-14). */
  conflictsWith: number | null;
}

export interface CaseIssues {
  /** AC-15: another case of the agent has this name. */
  nameTaken: boolean;
  /** Reasons about the whole case, such as AC-12's expectation count or the diff. */
  form: CaseIssue[];
  /** Reasons per 0-based expectation row (AC-13, AC-14). */
  rows: ReadonlyMap<number, CaseIssue[]>;
}

/** One entry of a 422 body's `details`: the case rules and the request validation share it. */
const ValidationDetail = z.object({
  instancePath: z.string(),
  keyword: z.string(),
  message: z.string().optional(),
  params: z.object({ conflicts_with: z.number().int().optional() }).passthrough().optional(),
});

const ROW_PATH = /^\/expectations\/(\d+)(?:\/|$)/;

/**
 * The reasons a save or trial run was refused with, placed on the name, the form or a row: a 409
 * `name_taken` (AC-15) or a 422 `validation_error` whose details name a field or row (AC-12..AC-14).
 * Any other error is null: the global toast reports it.
 */
export function caseIssuesFromError(error: unknown): CaseIssues | null {
  if (!(error instanceof ApiError)) return null;
  if (error.status === 409 && error.code === "name_taken") {
    return { nameTaken: true, form: [], rows: new Map() };
  }
  if (error.status !== 422 || error.code !== "validation_error") return null;

  const details = z.array(ValidationDetail).safeParse(error.details);
  if (!details.success || details.data.length === 0) {
    return {
      nameTaken: false,
      form: [{ code: "validation_error", message: error.message, conflictsWith: null }],
      rows: new Map(),
    };
  }
  const form: CaseIssue[] = [];
  const rows = new Map<number, CaseIssue[]>();
  for (const detail of details.data) {
    const issue: CaseIssue = {
      code: detail.keyword,
      message: detail.message ?? error.message,
      conflictsWith: detail.params?.conflicts_with ?? null,
    };
    const row = detail.instancePath.match(ROW_PATH);
    if (!row) {
      form.push(issue);
      continue;
    }
    const index = Number(row[1]);
    rows.set(index, [...(rows.get(index) ?? []), issue]);
  }
  return { nameTaken: false, form, rows };
}

// ---- JSON view (AC-17) ----

/** AC-17: the expectations and the "Expect no findings" switch as `EvalCaseInput` JSON. */
export function expectationsJson(content: {
  expectations: readonly EvalExpectation[];
  expect_no_findings: boolean;
}): string {
  const shown = {
    expectations: content.expectations.map(({ kind, file, start_line, end_line, ...display }) => ({
      kind,
      file,
      start_line,
      end_line,
      ...display,
    })),
    expect_no_findings: content.expect_no_findings,
  };
  // JSON writes a missing number (NaN) as null.
  return JSON.stringify(shown, null, 2);
}

// ---- Diff highlight (AC-16) ----

/** AC-16: a diff line is highlighted when it is in the selected expectation's file and range. */
export function isLineHighlighted(row: DiffRow, selected: EvalExpectation | null): boolean {
  if (!selected || row.newLine === undefined || row.file !== selected.file) return false;
  return row.newLine >= selected.start_line && row.newLine <= selected.end_line;
}

// ---- Trial result (AC-20) ----

/** "expected N, got M": N is the number of `must_find` expectations, M the number of kept
    findings (plan A3). */
export function trialCounts(result: EvalCaseResult): { expected: number; got: number } {
  return {
    expected: result.expectations.filter((row) => row.kind === "must_find").length,
    got: result.kept_findings.length,
  };
}

/** A cost in US dollars; a cost under one cent keeps four decimals, an unknown cost is "—". */
export function formatCost(usd: number | null): string {
  if (usd === null) return "—";
  return `$${usd > 0 && usd < 0.01 ? usd.toFixed(4) : usd.toFixed(2)}`;
}

/** A duration in seconds with one decimal. */
export function formatDuration(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

// ---- Form content ----

/** Content the editor opens with: a draft's case (its diff may be empty) or a saved case. */
export type CaseContent = EvalCaseDraft["case"];

/** The editor's content: a case input whose diff may still be empty (AC-8) and whose notes are
    text. */
export interface CaseForm {
  name: string;
  input_diff: string;
  pr_title: string;
  pr_description: string;
  expectations: EvalExpectation[];
  expect_no_findings: boolean;
  notes: string;
  source_finding_id: string | null;
}

/** The editor fields of a draft or saved case; fields of a saved case outside the input are
    dropped, so a save sends only `EvalCaseInput`. */
export function caseFormOf(content: CaseContent): CaseForm {
  return {
    name: content.name,
    input_diff: content.input_diff,
    pr_title: content.pr_title,
    pr_description: content.pr_description,
    expectations: content.expectations,
    expect_no_findings: content.expect_no_findings,
    notes: content.notes ?? "",
    source_finding_id: content.source_finding_id ?? null,
  };
}

/** The body of a save or trial run; blank notes are sent as no notes. */
export function caseInputOf(form: CaseForm): EvalCaseInput {
  return { ...form, notes: form.notes.trim() === "" ? null : form.notes };
}

/** "line 12" or "lines 12–14"; a missing or malformed number is "?". */
export function formatLines(start: number, end: number): string {
  const shown = (line: number) => (Number.isFinite(line) ? String(line) : "?");
  return start === end ? `line ${shown(start)}` : `lines ${shown(start)}–${shown(end)}`;
}
