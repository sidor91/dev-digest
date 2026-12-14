"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import type { EvalComparison, EvalRun } from "@devdigest/shared/contracts/eval";
import {
  comparisonWarnings,
  datasetLabel,
  deltaTone,
  formatCost,
  formatCostDelta,
  formatCountDelta,
  formatPointsDelta,
  formatRate,
} from "./helpers";
import { RunVersion } from "./RunVersion";
import { s } from "./styles";

type Deltas = EvalComparison["deltas"];

interface MetricRow {
  key: "recall" | "precision" | "grounding" | "invalidCitations" | "cost";
  value: (run: EvalRun) => string;
  delta: (deltas: Deltas) => string;
  /** The raw change, for its colour; a rate rise is good, more citations or cost is bad. */
  raw: (deltas: Deltas) => number | null;
  higherIsBetter: boolean;
}

const METRICS: readonly MetricRow[] = [
  {
    key: "recall",
    value: (run) => formatRate(run.metrics.recall),
    delta: (d) => formatPointsDelta(d.recall),
    raw: (d) => d.recall,
    higherIsBetter: true,
  },
  {
    key: "precision",
    value: (run) => formatRate(run.metrics.precision),
    delta: (d) => formatPointsDelta(d.precision),
    raw: (d) => d.precision,
    higherIsBetter: true,
  },
  {
    key: "grounding",
    value: (run) => formatRate(run.metrics.grounding_pass_rate),
    delta: (d) => formatPointsDelta(d.grounding_pass_rate),
    raw: (d) => d.grounding_pass_rate,
    higherIsBetter: true,
  },
  {
    key: "invalidCitations",
    value: (run) => String(run.metrics.invalid_citations),
    delta: (d) => formatCountDelta(d.invalid_citations),
    raw: (d) => d.invalid_citations,
    higherIsBetter: false,
  },
  {
    key: "cost",
    value: (run) => formatCost(run.cost_usd),
    delta: (d) => formatCostDelta(d.cost_usd),
    raw: (d) => d.cost_usd,
    higherIsBetter: false,
  },
];

/** EP AC-51, AC-52: why the metrics are not directly comparable, when they are not. */
export function ComparisonWarnings({ comparison }: { comparison: EvalComparison }) {
  const t = useTranslations("eval.runs.compare.warnings");
  return comparisonWarnings(comparison).map((warning) => (
    <p key={warning} role="note" style={s.warning}>
      {t(warning)}
    </p>
  ));
}

/** EP AC-49: older value → newer value and the change, for each compared metric. */
export function MetricDeltas({ comparison }: { comparison: EvalComparison }) {
  const t = useTranslations("eval.runs.compare");
  return (
    <div role="group" aria-label={t("metricsRegion")} style={s.metrics}>
      {METRICS.map((metric) => (
        <div key={metric.key} role="group" aria-label={t(`metrics.${metric.key}`)} style={s.metric}>
          <span style={s.sectionLabel}>{t(`metrics.${metric.key}`)}</span>
          <span className="tnum" style={s.metricValues}>
            <span style={s.metricOlder}>{metric.value(comparison.base)}</span>
            {" → "}
            <span style={s.metricNewer}>{metric.value(comparison.head)}</span>{" "}
            <span style={s.delta(deltaTone(metric.raw(comparison.deltas), metric.higherIsBetter))}>
              {metric.delta(comparison.deltas)}
            </span>
          </span>
        </div>
      ))}
    </div>
  );
}

/** EP AC-49: each run's model, agent version, dataset label, scoring rule and trial count. */
export function RunFacts({ comparison }: { comparison: EvalComparison }) {
  const t = useTranslations("eval.runs.compare.facts");
  const rows: { key: string; cell: (run: EvalRun) => ReactNode }[] = [
    { key: "model", cell: (run) => run.config.model },
    { key: "version", cell: (run) => <RunVersion run={run} /> },
    { key: "dataset", cell: (run) => datasetLabel(run.dataset_version) },
    { key: "scoringRule", cell: (run) => run.scoring_rule_version },
    { key: "trials", cell: (run) => String(run.trials) },
  ];

  return (
    <table aria-label={t("region")} style={s.table}>
      <thead>
        <tr>
          <th style={s.th}>{t("field")}</th>
          <th style={s.th}>{t("older")}</th>
          <th style={s.th}>{t("newer")}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key}>
            <td style={s.td}>{t(row.key)}</td>
            <td style={s.tdMono}>{row.cell(comparison.base)}</td>
            <td style={s.tdMono}>{row.cell(comparison.head)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
