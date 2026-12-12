import type { LineRange } from './changed-ranges.js';

/**
 * The facts a PR Brief is written from and their blocks (AC-23, AC-24, AC-27;
 * plan D4).
 *
 * Each block renders its content at a size: a list keeps its first `size`
 * items and ends with a `+K more` line; a text block keeps the first `size`
 * characters of its cuttable text and ends with `BRIEF_CUT_MARKER`. The
 * budget filler chooses the size; this module only renders. Items are JSON
 * encoded one per line, so an untrusted path or title cannot fake another
 * line. Changed files carry line ranges only, never patch text (AC-24).
 */

/** Smart Diff role of a changed file (same names as the reviews module's roles). */
export type BriefFileRole = 'core' | 'tests' | 'wiring' | 'docs' | 'boilerplate';

/** Name of one fact input, as stored in the brief's inputs (contract `BriefInputName`). */
export type BriefPromptInput =
  | 'intent'
  | 'diff_stats'
  | 'blast_radius'
  | 'description'
  | 'linked_issue'
  | 'findings'
  | `document:${string}`;

export interface BriefChangedFileFact {
  path: string;
  additions: number;
  deletions: number;
  role: BriefFileRole;
  /** New-side changed line ranges from the hunk headers; never patch text (AC-24). */
  ranges: readonly LineRange[];
}

/** The facts a brief is written from (AC-23). `null` or empty: the input is missing. */
export interface BriefPromptFacts {
  intent: {
    intent: string;
    in_scope: readonly string[];
    out_of_scope: readonly string[];
    risk_areas: readonly string[];
  } | null;
  changedFiles: readonly BriefChangedFileFact[] | null;
  blast: { summary: string; callerFiles: readonly string[]; degradedReason?: string | null } | null;
  description: { title: string; body: string };
  linkedIssue: { number: number; title: string; body: string } | null;
  /** Findings of the latest review; an empty list is still given; null: no review. */
  findings: readonly { file: string; line: number; severity: string; title: string }[] | null;
  documents: readonly { path: string; text: string }[];
}

/** One fact block before wrapping. `content(size)` gives its text at a size in `[minSize, maxSize]`. */
export interface FactBlock {
  input: BriefPromptInput;
  label: string;
  /** Trusted line before the block; names only the block's purpose. */
  purpose: string;
  minSize: number;
  maxSize: number;
  content(size: number): string;
  /** Paths listed at a size: changed files for `diff_stats`, caller files for `blast_radius`. */
  listed?(size: number): string[];
}

/** Ends a text block that was cut to fit the input budget (AC-27). */
export const BRIEF_CUT_MARKER = '[… cut to fit the input budget]';

/** Order of the roles in the changed-files list (AC-27). */
const ROLE_ORDER: readonly BriefFileRole[] = ['core', 'wiring', 'tests', 'docs', 'boilerplate'];

/** Fact blocks in the AC-23 order; a missing input gives no block. */
export function factBlocks(facts: BriefPromptFacts): FactBlock[] {
  const blocks: FactBlock[] = [];
  if (facts.intent !== null) blocks.push(intentBlock(facts.intent));
  if (facts.changedFiles !== null && facts.changedFiles.length > 0) blocks.push(diffStatsBlock(facts.changedFiles));
  if (facts.blast !== null) blocks.push(blastBlock(facts.blast));
  blocks.push(
    textBlock({
      input: 'description',
      label: 'description',
      purpose: 'Pull request title and description, written by its author.',
      head: `Title: ${facts.description.title}\n\n`,
      text: facts.description.body,
    }),
  );
  if (facts.linkedIssue !== null) {
    const issue = facts.linkedIssue;
    blocks.push(
      textBlock({
        input: 'linked_issue',
        label: 'linked-issue',
        purpose: 'Linked issue: its number, title, and body.',
        head: `Issue #${issue.number}: ${issue.title}\n\n`,
        text: issue.body,
      }),
    );
  }
  if (facts.findings !== null) {
    blocks.push(
      listBlock({
        input: 'findings',
        label: 'findings',
        purpose: 'Findings of the latest review: file, start line, severity, and title.',
        items: facts.findings.map(({ file, line, severity, title }) => JSON.stringify({ file, line, severity, title })),
        more: 'findings',
        minItems: 1,
      }),
    );
  }
  for (const doc of [...facts.documents].sort((a, b) => compare(a.path, b.path))) {
    blocks.push(
      textBlock({
        input: `document:${doc.path}`,
        label: `document:${doc.path}`,
        purpose: 'Project document attached by the team; the block label names its path.',
        head: '',
        text: doc.text,
      }),
    );
  }
  return blocks;
}

/** Changed files by role (core, wiring, tests, docs, boilerplate), then additions plus deletions descending, then path. */
export function orderChangedFiles(files: readonly BriefChangedFileFact[]): BriefChangedFileFact[] {
  return [...files].sort(
    (a, b) =>
      ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role) ||
      b.additions + b.deletions - (a.additions + a.deletions) ||
      compare(a.path, b.path),
  );
}

function intentBlock(intent: NonNullable<BriefPromptFacts['intent']>): FactBlock {
  const content = JSON.stringify(
    {
      intent: intent.intent,
      in_scope: intent.in_scope,
      out_of_scope: intent.out_of_scope,
      risk_areas: intent.risk_areas,
    },
    null,
    2,
  );
  return {
    input: 'intent',
    label: 'intent',
    purpose: 'Intent: what the pull request means to do, from an earlier analysis.',
    minSize: 0,
    maxSize: 0,
    content: () => content,
  };
}

function diffStatsBlock(files: readonly BriefChangedFileFact[]): FactBlock {
  const ordered = orderChangedFiles(files);
  const block = listBlock({
    input: 'diff_stats',
    label: 'diff-stats',
    purpose:
      'Changed files, most important first: path, Smart Diff role, additions, deletions, and changed line ranges on the new side. Only these files may carry a review_focus item.',
    items: ordered.map((file) =>
      JSON.stringify({
        path: file.path,
        role: file.role,
        additions: file.additions,
        deletions: file.deletions,
        changed_lines: rangesText(file.ranges),
      }),
    ),
    more: 'files',
    minItems: 1,
  });
  return { ...block, listed: (size) => ordered.slice(0, size).map((file) => file.path) };
}

function blastBlock(blast: NonNullable<BriefPromptFacts['blast']>): FactBlock {
  const callers = [...new Set(blast.callerFiles)];
  const degraded = blast.degradedReason ? `Degraded: ${blast.degradedReason}\n` : '';
  const block = listBlock({
    input: 'blast_radius',
    label: 'blast-radius',
    purpose: 'Blast radius: a summary of the changed symbols and the files that call them.',
    head: `Summary: ${blast.summary}\n${degraded}Caller files:`,
    items: callers.map((file) => JSON.stringify(file)),
    more: 'caller files',
    minItems: 0,
  });
  return { ...block, listed: (size) => callers.slice(0, size) };
}

/**
 * A list block: `head` (if any), then the first `size` items one per line,
 * then `+K more <noun>` when items were left out.
 */
function listBlock(options: {
  input: BriefPromptInput;
  label: string;
  purpose: string;
  head?: string;
  items: readonly string[];
  more: string;
  /** Fewest items of the smallest form; capped by the item count. */
  minItems: number;
}): FactBlock {
  const { items } = options;
  return {
    input: options.input,
    label: options.label,
    purpose: options.purpose,
    minSize: Math.min(options.minItems, items.length),
    maxSize: items.length,
    content: (size) => {
      const lines = options.head === undefined ? [] : [options.head];
      if (items.length === 0) lines.push('none');
      lines.push(...items.slice(0, size));
      if (size < items.length) lines.push(`+${items.length - size} more ${options.more}`);
      return lines.join('\n');
    },
  };
}

/**
 * A text block: `head` in full, then the first `size` characters of `text`,
 * then the cut marker when `text` was cut. Without a head, the smallest form
 * keeps at least one character.
 */
function textBlock(options: {
  input: BriefPromptInput;
  label: string;
  purpose: string;
  head: string;
  text: string;
}): FactBlock {
  const { head, text } = options;
  return {
    input: options.input,
    label: options.label,
    purpose: options.purpose,
    minSize: head === '' ? Math.min(1, text.length) : 0,
    maxSize: text.length,
    content: (size) => (size >= text.length ? head + text : `${head}${cutChars(text, size)}\n${BRIEF_CUT_MARKER}`),
  };
}

function rangesText(ranges: readonly LineRange[]): string {
  if (ranges.length === 0) return 'none';
  return ranges.map(({ start, end }) => (start === end ? String(start) : `${start}-${end}`)).join(', ');
}

/** The first `max` UTF-16 code units of `text`, without leaving half a surrogate pair. */
function cutChars(text: string, max: number): string {
  if (max <= 0) return '';
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/** Code unit order, for a stable order independent of the locale. */
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
