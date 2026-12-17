import type { CSSProperties } from "react";

export const s = {
  errors: {
    border: "1px solid var(--warn)",
    background: "var(--warn-bg)",
    borderRadius: 8,
    padding: "10px 14px",
    marginBottom: 14,
    fontSize: 12.5,
  } satisfies CSSProperties,
  errorsTitle: { fontWeight: 600, marginBottom: 6 } satisfies CSSProperties,
  errorsList: {
    margin: 0,
    padding: 0,
    listStyle: "none",
    display: "grid",
    gap: 4,
  } satisfies CSSProperties,
  errorRepo: { fontWeight: 600, marginRight: 8 } satisfies CSSProperties,
  errorReason: { color: "var(--text-secondary)" } satisfies CSSProperties,
};
