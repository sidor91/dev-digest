"use client";

import { useTranslations } from "next-intl";
import type { EvalAgentDashboard } from "@devdigest/shared/contracts/eval";
import { Sparkline } from "@devdigest/ui";
import { erroredCount } from "@/components/evals/helpers";
import { TONE_COLOR } from "@/components/evals/styles";
import { METRIC_COLOR } from "../metricColors";
import { metricCardViews, type MetricCardView } from "./helpers";
import { s } from "./styles";

/** AC-61, AC-67: the latest finished run's recall, precision and grounding pass rate, each with a
    sparkline over the period and its change, or "New case set", and its errored case-trials
    (AC-32). */
export function MetricCards({ board }: { board: EvalAgentDashboard }) {
  const t = useTranslations("eval.agentDashboard");
  const views = metricCardViews(board);
  if (!views || !board.latest) return <p style={s.muted}>{t("noFinishedRun")}</p>;
  const errored = erroredCount(board.latest.metrics);
  return (
    <section aria-label={t("metricsRegion")} style={s.metricsSection}>
      <div style={s.cards}>
        {views.map((view) => (
          <MetricCard key={view.key} view={view} />
        ))}
      </div>
      {errored !== null && <p style={s.muted}>{t("errored", { count: errored })}</p>}
    </section>
  );
}

function MetricCard({ view }: { view: MetricCardView }) {
  const t = useTranslations("eval.agentDashboard");
  const label = t(`metrics.${view.key}`);
  return (
    <div role="group" aria-label={label} style={s.card}>
      <div style={s.cardTop}>
        <span style={s.cardLabel}>{label}</span>
        {view.trend.length > 0 && (
          <span data-testid="metric-sparkline" aria-hidden>
            <Sparkline data={view.trend} color={METRIC_COLOR[view.key]} w={88} h={26} />
          </span>
        )}
      </div>
      <div style={s.cardValueRow}>
        <span className="tnum" style={s.cardValue}>
          {view.value}
        </span>
        {view.change.kind === "new" ? (
          <span style={s.newCaseSet}>{t("newCaseSet")}</span>
        ) : (
          <span className="tnum" style={s.change(TONE_COLOR[view.change.tone])}>
            {view.change.text}
          </span>
        )}
      </div>
    </div>
  );
}
