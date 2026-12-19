"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import type { EvalAgentDashboard } from "@devdigest/shared/contracts/eval";
import { ErrorState, Icon, Skeleton } from "@devdigest/ui";
import { erroredCount } from "@/components/evals/helpers";
import { metricCards, type MetricCardView } from "./helpers";
import { s } from "./styles";

interface DashboardState {
  data: EvalAgentDashboard | undefined;
  isError: boolean;
  error: Error | null;
  refetch: () => unknown;
}

/** AC-57, AC-67: the latest finished run's metrics with their changes, and the link to the
    agent's full dashboard. */
export function MetricsSection({ agentId, board }: { agentId: string; board: DashboardState }) {
  const t = useTranslations("eval.evalsTab");
  return (
    <section aria-label={t("metricsTitle")} style={s.section}>
      <div style={s.sectionHeader}>
        <Icon.Gauge size={14} style={{ color: "var(--text-muted)" }} />
        <h2 style={s.sectionLabel}>{t("metricsTitle")}</h2>
        <Link href={`/evals/${encodeURIComponent(agentId)}`} style={s.dashboardLink}>
          {t("viewDashboard")}
        </Link>
      </div>
      <MetricsBody board={board} />
    </section>
  );
}

function MetricsBody({ board }: { board: DashboardState }) {
  const t = useTranslations("eval.evalsTab");
  if (board.isError) {
    return (
      <ErrorState
        title={t("metricsError")}
        body={board.error?.message}
        onRetry={() => void board.refetch()}
      />
    );
  }
  if (!board.data) {
    return (
      <div role="status" aria-label={t("loadingMetrics")}>
        <Skeleton height={96} />
      </div>
    );
  }
  const { latest, previous_comparable: previous } = board.data;
  if (!latest) return <p style={s.muted}>{t("noFinishedRun")}</p>;
  // AC-32: the errored case-trials are shown on the passed case-trials card.
  const errored = erroredCount(latest.metrics);
  const erroredNote = errored === null ? undefined : t("errored", { count: errored });
  return (
    <div style={s.cards}>
      {metricCards(latest, previous).map((view) => (
        <MetricCard
          key={view.key}
          view={view}
          note={view.key === "passed" ? erroredNote : undefined}
        />
      ))}
    </div>
  );
}

function MetricCard({ view, note }: { view: MetricCardView; note?: string }) {
  const t = useTranslations("eval.evalsTab");
  const label = t(`metrics.${view.key}`);
  return (
    <div role="group" aria-label={label} style={s.card}>
      <span style={s.cardLabel}>{label}</span>
      <div style={s.cardValueRow}>
        <span className="tnum" style={s.cardValue}>
          {view.value}
        </span>
        {view.change.kind === "new" ? (
          <span style={s.newCaseSet}>{t("newCaseSet")}</span>
        ) : (
          <span className="tnum" style={s.change(view.change.tone)}>
            {view.change.text}
          </span>
        )}
      </div>
      {note && <span style={s.newCaseSet}>{note}</span>}
    </div>
  );
}
