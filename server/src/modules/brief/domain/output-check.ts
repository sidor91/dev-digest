import type { LineRange } from './changed-ranges.js';
import { BRIEF_MAX_FOCUS_ITEMS, BRIEF_MAX_RISKS } from './limits.js';

/**
 * Checks of the model output against the pull request (AC-31 to AC-35,
 * plan D7). Paths are compared by exact string equality, so a path in another
 * case, with a leading `./`, or naming a directory is dropped (spec, Edge
 * cases).
 */

export type BriefRiskSeverity = 'high' | 'medium' | 'low';

export interface BriefRiskDraft {
  kind: string;
  title: string;
  explanation: string;
  severity: BriefRiskSeverity;
  file_refs: string[];
}

export interface ReviewFocusDraft {
  file: string;
  line: number;
  reason: string;
}

export interface BriefOutputDraft {
  risks: BriefRiskDraft[];
  review_focus: ReviewFocusDraft[];
}

export interface OutputCheckFacts {
  /** Every changed file of the pull request with its changed line ranges. */
  changedFiles: readonly { path: string; ranges: readonly LineRange[] }[];
  /** Changed files listed to the model; only these may carry a focus item (Q2). */
  listedChangedFiles: readonly string[];
  /** Blast radius caller files listed to the model. */
  listedCallerFiles: readonly string[];
  /** Start lines of the latest review's findings. */
  findings: readonly { file: string; line: number }[];
}

export function checkBriefOutput(draft: BriefOutputDraft, facts: OutputCheckFacts): BriefOutputDraft {
  return { risks: checkRisks(draft.risks, facts), review_focus: checkReviewFocus(draft.review_focus, facts) };
}

/**
 * Keeps a file ref only if it is a changed file (listed or not) or a listed
 * caller file, once per risk; drops a risk with no ref left; keeps the first
 * 5 in the model's order.
 */
function checkRisks(risks: readonly BriefRiskDraft[], facts: OutputCheckFacts): BriefRiskDraft[] {
  const known = new Set<string>([...facts.changedFiles.map((f) => f.path), ...facts.listedCallerFiles]);
  const kept: BriefRiskDraft[] = [];
  for (const risk of risks) {
    if (kept.length === BRIEF_MAX_RISKS) break;
    const refs = [...new Set(risk.file_refs.filter((ref) => known.has(ref)))];
    if (refs.length > 0) kept.push({ ...risk, file_refs: refs });
  }
  return kept;
}

/**
 * Keeps an item only on a listed changed file, moves its line onto the
 * nearest changed or finding line (lower on a tie), drops it when the file
 * has neither, drops a repeated (file, line), and keeps the first 6.
 */
function checkReviewFocus(items: readonly ReviewFocusDraft[], facts: OutputCheckFacts): ReviewFocusDraft[] {
  const listed = new Set(facts.listedChangedFiles);
  const ranges = new Map(facts.changedFiles.map((f) => [f.path, f.ranges] as const));
  const findingLines = new Map<string, number[]>();
  for (const finding of facts.findings) {
    const lines = findingLines.get(finding.file) ?? [];
    lines.push(finding.line);
    findingLines.set(finding.file, lines);
  }

  const seen = new Set<string>();
  const kept: ReviewFocusDraft[] = [];
  for (const item of items) {
    if (kept.length === BRIEF_MAX_FOCUS_ITEMS) break;
    if (!listed.has(item.file)) continue;
    const line = nearestValidLine(item.line, ranges.get(item.file) ?? [], findingLines.get(item.file) ?? []);
    if (line === null) continue;
    const key = `${line}:${item.file}`;
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push({ ...item, line });
  }
  return kept;
}

/** The line itself when valid, else the nearest valid line (lower on a tie), or null when none exists. */
function nearestValidLine(line: number, ranges: readonly LineRange[], findingLines: readonly number[]): number | null {
  let best: number | null = null;
  let bestDistance = Infinity;
  const consider = (candidate: number) => {
    const distance = Math.abs(candidate - line);
    if (distance < bestDistance || (distance === bestDistance && best !== null && candidate < best)) {
      best = candidate;
      bestDistance = distance;
    }
  };
  for (const range of ranges) {
    if (line >= range.start && line <= range.end) return line;
    consider(line < range.start ? range.start : range.end);
  }
  for (const findingLine of findingLines) consider(findingLine);
  return best;
}
