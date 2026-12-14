import type { CSSProperties } from "react";
import type { EvalRunStatus } from "@devdigest/shared/contracts/eval";
import type { CaseOutcome, DeltaTone, PromptLine } from "./helpers";

/** Co-located styles for the shared eval run views. */

export const STATUS_COLOR: Record<EvalRunStatus, { color: string; bg: string }> = {
  queued: { color: "var(--text-secondary)", bg: "var(--bg-hover)" },
  running: { color: "var(--accent)", bg: "var(--accent-bg, var(--bg-hover))" },
  succeeded: { color: "var(--ok)", bg: "var(--ok-bg, var(--bg-hover))" },
  failed: { color: "var(--crit)", bg: "var(--crit-bg, var(--bg-hover))" },
};

export const TONE_COLOR: Record<DeltaTone, string> = {
  good: "var(--ok)",
  bad: "var(--crit)",
  neutral: "var(--text-muted)",
};

const OUTCOME_COLOR: Record<CaseOutcome, string> = {
  passed: "var(--ok)",
  failed: "var(--crit)",
  errored: "var(--warn, #d29922)",
};

const LINE_STYLE: Record<PromptLine["kind"], CSSProperties> = {
  added: { background: "var(--ok-bg, rgba(46, 160, 67, 0.12))", textDecoration: "none" },
  removed: { background: "var(--crit-bg, rgba(248, 81, 73, 0.12))", textDecoration: "none" },
  same: {},
};

const ellipsis = {
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
} satisfies CSSProperties;

const section = { display: "flex", flexDirection: "column", gap: 8 } satisfies CSSProperties;

const sectionLabel = {
  fontSize: 11.5,
  fontWeight: 600,
  letterSpacing: "0.08em",
  textTransform: "uppercase",
  color: "var(--text-muted)",
  margin: 0,
} satisfies CSSProperties;

const cell = {
  padding: "10px 12px",
  borderBottom: "1px solid var(--border)",
  textAlign: "left",
  fontSize: 13,
} satisfies CSSProperties;

export const s = {
  // ---- Status ----
  control: { display: "inline-flex", alignItems: "center", gap: 6 } satisfies CSSProperties,
  controlLabel: { fontSize: 12.5, color: "var(--text-secondary)" } satisfies CSSProperties,
  select: {
    height: 30,
    padding: "0 8px",
    fontSize: 13,
    color: "var(--text-primary)",
    background: "var(--bg-elevated)",
    border: "1px solid var(--border)",
    borderRadius: 7,
  } satisfies CSSProperties,
  status: { display: "inline-flex", alignItems: "center", gap: 8 } satisfies CSSProperties,
  progress: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    width: 96,
  } satisfies CSSProperties,
  progressText: { fontSize: 12, color: "var(--text-secondary)" } satisfies CSSProperties,

  // ---- History ----
  history: section,
  historyHeader: { display: "flex", alignItems: "center", gap: 12 } satisfies CSSProperties,
  historyHeading: { ...sectionLabel, flex: "0 0 auto" } satisfies CSSProperties,
  historyCount: { fontSize: 12.5, color: "var(--text-secondary)", flex: 1 } satisfies CSSProperties,
  tableWrap: {
    overflowX: "auto",
    border: "1px solid var(--border)",
    borderRadius: 10,
  } satisfies CSSProperties,
  table: { width: "100%", borderCollapse: "collapse" } satisfies CSSProperties,
  th: {
    ...cell,
    fontSize: 11.5,
    fontWeight: 600,
    letterSpacing: "0.06em",
    textTransform: "uppercase",
    color: "var(--text-muted)",
    background: "var(--bg-surface)",
  } satisfies CSSProperties,
  td: cell,
  tdMono: { ...cell, fontFamily: "var(--font-mono, monospace)" } satisfies CSSProperties,
  muted: { fontSize: 13, color: "var(--text-secondary)", margin: 0 } satisfies CSSProperties,

  // ---- Comparison ----
  body: {
    display: "flex",
    flexDirection: "column",
    gap: 20,
    padding: "20px 24px",
  } satisfies CSSProperties,
  section,
  sectionLabel,
  warning: {
    margin: 0,
    padding: "10px 14px",
    borderRadius: 8,
    border: "1px solid var(--warn, #d29922)",
    color: "var(--text-primary)",
    fontSize: 13,
  } satisfies CSSProperties,
  metrics: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
    gap: 12,
  } satisfies CSSProperties,
  metric: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    padding: "12px 14px",
    border: "1px solid var(--border)",
    borderRadius: 10,
  } satisfies CSSProperties,
  metricValues: {
    fontSize: 15,
    display: "flex",
    gap: 6,
    alignItems: "baseline",
    flexWrap: "wrap",
  } satisfies CSSProperties,
  metricOlder: { color: "var(--text-secondary)" } satisfies CSSProperties,
  metricNewer: { fontWeight: 700 } satisfies CSSProperties,
  delta: (tone: DeltaTone) =>
    ({ fontSize: 12.5, fontWeight: 600, color: TONE_COLOR[tone] }) satisfies CSSProperties,
  legend: {
    display: "flex",
    gap: 16,
    fontSize: 12.5,
    color: "var(--text-secondary)",
  } satisfies CSSProperties,
  prompt: {
    listStyle: "none",
    margin: 0,
    padding: "12px 0",
    borderRadius: 8,
    background: "var(--bg-surface)",
    fontFamily: "var(--font-mono, monospace)",
    fontSize: 12.5,
    maxHeight: 320,
    overflow: "auto",
  } satisfies CSSProperties,
  promptLine: {
    display: "flex",
    gap: 8,
    padding: "1px 14px",
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
    minHeight: "1.4em",
  } satisfies CSSProperties,
  promptMarker: { width: 10, flex: "0 0 auto", color: "var(--text-muted)" } satisfies CSSProperties,
  promptText: (kind: PromptLine["kind"]) =>
    ({ flex: 1, ...LINE_STYLE[kind] }) satisfies CSSProperties,
  list: {
    margin: 0,
    paddingLeft: 18,
    display: "flex",
    flexDirection: "column",
    gap: 4,
    fontSize: 13,
  } satisfies CSSProperties,
  caseItem: { display: "flex", gap: 12, fontSize: 13 } satisfies CSSProperties,
  caseName: { ...ellipsis, flex: 1, minWidth: 0 } satisfies CSSProperties,
  caseTally: {
    fontFamily: "var(--font-mono, monospace)",
    whiteSpace: "nowrap",
  } satisfies CSSProperties,
  footer: {
    display: "flex",
    gap: 10,
    justifyContent: "flex-end",
    flexWrap: "wrap",
  } satisfies CSSProperties,
  error: { margin: 0, fontSize: 13, color: "var(--crit)" } satisfies CSSProperties,
  inlineError: { display: "flex", alignItems: "center", gap: 12 } satisfies CSSProperties,
  ellipsis,

  // ---- Run confirmation ----
  facts: {
    display: "grid",
    gridTemplateColumns: "max-content 1fr",
    gap: "10px 24px",
    margin: 0,
    padding: "20px 24px",
    fontSize: 14,
  } satisfies CSSProperties,
  factLabel: { color: "var(--text-secondary)" } satisfies CSSProperties,
  factValue: { margin: 0, fontWeight: 600 } satisfies CSSProperties,

  // ---- Run details ----
  openRun: {
    padding: 0,
    border: "none",
    background: "none",
    color: "var(--accent)",
    font: "inherit",
    cursor: "pointer",
    textDecoration: "underline",
  } satisfies CSSProperties,
  summary: {
    display: "grid",
    gridTemplateColumns: "max-content 1fr",
    gap: "8px 24px",
    margin: 0,
    fontSize: 13,
  } satisfies CSSProperties,
  results: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    gap: 12,
  } satisfies CSSProperties,
  result: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    padding: "12px 14px",
    border: "1px solid var(--border)",
    borderRadius: 10,
  } satisfies CSSProperties,
  resultHead: { display: "flex", alignItems: "baseline", gap: 12 } satisfies CSSProperties,
  outcome: (outcome: CaseOutcome) =>
    ({ fontSize: 12.5, fontWeight: 600, color: OUTCOME_COLOR[outcome] }) satisfies CSSProperties,

  /** Text read by screen readers only. */
  srOnly: {
    position: "absolute",
    width: 1,
    height: 1,
    overflow: "hidden",
    clip: "rect(0 0 0 0)",
    whiteSpace: "nowrap",
  } satisfies CSSProperties,
};
