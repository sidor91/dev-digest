/** One color per metric on both dashboards: recall, precision and grounding pass rate
    ("Citation"), as in design-02 and design-03. */
export const METRIC_COLOR = {
  recall: "var(--accent)",
  precision: "var(--ok)",
  grounding: "var(--warn)",
} as const;

export type DashboardMetric = keyof typeof METRIC_COLOR;
