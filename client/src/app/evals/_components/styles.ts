import type { CSSProperties } from "react";

/** Styles shared by the Eval Dashboard and the agent dashboard. */

export const ellipsis = {
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
} satisfies CSSProperties;

export const sectionLabel = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  fontSize: 11.5,
  fontWeight: 600,
  letterSpacing: "0.08em",
  textTransform: "uppercase",
  color: "var(--text-muted)",
  margin: 0,
} satisfies CSSProperties;

export const s = {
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
  sectionLabel,
  section: { display: "flex", flexDirection: "column", gap: 10 } satisfies CSSProperties,
  muted: { fontSize: 13, color: "var(--text-secondary)", margin: 0 } satisfies CSSProperties,
  rate: { display: "inline-flex", alignItems: "center", gap: 8 } satisfies CSSProperties,
  rateBar: { width: 72 } satisfies CSSProperties,
  rateText: {
    fontFamily: "var(--font-mono, monospace)",
    fontSize: 12.5,
    color: "var(--text-secondary)",
    minWidth: 34,
    textAlign: "right",
  } satisfies CSSProperties,
} as const;
