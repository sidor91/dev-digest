import type { ExpectationKind } from './scoring.js';

/** An expectation as stored in a case copy; the display fields are optional. */
export interface DatasetExpectation {
  kind: ExpectationKind;
  file: string;
  start_line: number;
  end_line: number;
  severity?: string | null;
  category?: string | null;
  title?: string | null;
}

/** The content of a case that defines the dataset; name, notes and id are not part of it. */
export interface DatasetCaseContent {
  input_diff: string;
  pr_title: string;
  pr_description: string;
  expectations: readonly DatasetExpectation[];
  expect_no_findings: boolean;
}

/** Turns text into a stable digest; injected so the domain needs no `node:crypto`. */
export type HashText = (text: string) => string;

/** JSON of one expectation with a fixed key order; a missing display field is null. */
function canonicalExpectation(expectation: DatasetExpectation): string {
  return JSON.stringify([
    expectation.kind,
    expectation.file,
    expectation.start_line,
    expectation.end_line,
    expectation.severity ?? null,
    expectation.category ?? null,
    expectation.title ?? null,
  ]);
}

function sorted(values: readonly string[]): string[] {
  return [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** JSON of one case's content: the fields of AC-45 only, with the expectations sorted. */
function canonicalCase(content: DatasetCaseContent): string {
  return JSON.stringify([
    content.input_diff,
    content.pr_title,
    content.pr_description,
    sorted(content.expectations.map(canonicalExpectation)),
    content.expect_no_findings,
  ]);
}

/**
 * The canonical content string of a case set: each case's content in a fixed
 * shape, cases sorted, so neither case nor expectation order matters while an
 * added duplicate case still counts.
 */
export function canonicalCaseSet(cases: readonly DatasetCaseContent[]): string {
  return JSON.stringify(sorted(cases.map(canonicalCase)));
}

/** The dataset fingerprint of AC-45: the injected hash of the canonical content. */
export function datasetFingerprint(cases: readonly DatasetCaseContent[], hash: HashText): string {
  return hash(canonicalCaseSet(cases));
}

/** A dataset version: per-agent number and content fingerprint (`EvalDatasetVersion`). */
export interface DatasetVersion {
  number: number;
  fingerprint: string;
}

export interface AssignedDatasetVersion {
  version: DatasetVersion;
  /** True when the agent has not run this fingerprint before, so the pair must be stored. */
  is_new: boolean;
}

/**
 * AC-45 numbering over the agent's known `{fingerprint, number}` pairs: a known
 * fingerprint keeps its number; a new one gets the highest number + 1 (1 first).
 */
export function assignDatasetNumber(fingerprint: string, known: readonly DatasetVersion[]): AssignedDatasetVersion {
  const existing = known.find((version) => version.fingerprint === fingerprint);
  if (existing) return { version: { number: existing.number, fingerprint }, is_new: false };
  const highest = known.reduce((max, version) => Math.max(max, version.number), 0);
  return { version: { number: highest + 1, fingerprint }, is_new: true };
}

/** The shown dataset version, for example `v3 · ds-1a2b3c` (AC-45). */
export function datasetLabel(version: DatasetVersion): string {
  return `v${version.number} · ds-${version.fingerprint.slice(0, 6)}`;
}
