"use client";

import { useTimeZone, useTranslations } from "next-intl";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { EvalTrendPoint } from "@devdigest/shared/contracts/eval";
import { Icon } from "@devdigest/ui";
import { METRIC_COLOR, type DashboardMetric } from "../metricColors";
import { hasMixedVersions, trendPointFacts, trendRows, versionMarkers } from "./helpers";
import { s } from "./styles";

const LINES: DashboardMetric[] = ["recall", "precision", "grounding"];
const CHART_HEIGHT = 260;

/** AC-64..AC-66: recall, precision and grounding pass rate of the period's finished runs in start
    order, with null metrics as gaps, a tooltip per point, a marker where the dataset or scoring
    rule version changes, and a warning when the period mixes them. */
export function TrendsChart({ trend }: { trend: readonly EvalTrendPoint[] }) {
  const t = useTranslations("eval.agentDashboard.trend");
  const markers = versionMarkers(trend);
  return (
    <section aria-label={t("heading")} style={s.chart}>
      <div style={s.chartHeader}>
        <h2 style={s.chartHeading}>
          <Icon.TrendingUp size={14} aria-hidden />
          {t("heading")}
        </h2>
        <ul style={s.legend}>
          {LINES.map((metric) => (
            <li key={metric} style={s.legendItem}>
              <span style={s.legendSwatch(METRIC_COLOR[metric])} aria-hidden />
              {t(`legend.${metric}`)}
            </li>
          ))}
          {markers.length > 0 && (
            <li style={s.legendItem}>
              <span style={s.markerSwatch} aria-hidden />
              {t("marker")}
            </li>
          )}
        </ul>
      </div>
      {hasMixedVersions(trend) && <p style={s.warning}>{t("mixed")}</p>}
      {trend.length === 0 ? (
        <p style={s.muted}>{t("empty")}</p>
      ) : (
        <TrendLines trend={trend} markers={markers} />
      )}
    </section>
  );
}

function TrendLines({
  trend,
  markers,
}: {
  trend: readonly EvalTrendPoint[];
  markers: readonly number[];
}) {
  const t = useTranslations("eval.agentDashboard.trend");
  return (
    <div style={{ width: "100%", height: CHART_HEIGHT }}>
      <ResponsiveContainer
        width="100%"
        height="100%"
        initialDimension={{ width: 640, height: CHART_HEIGHT }}
      >
        <LineChart data={trendRows(trend)} margin={{ top: 12, right: 16, bottom: 8, left: -8 }}>
          <CartesianGrid stroke="var(--border)" vertical={false} />
          <XAxis dataKey="index" hide />
          <YAxis
            domain={[0, 1]}
            tick={{ fontSize: 12, fill: "var(--text-muted)" }}
            tickFormatter={(value: number) => `${Math.round(value * 100)}%`}
            axisLine={false}
            tickLine={false}
            width={44}
          />
          {markers.map((index) => (
            <ReferenceLine
              key={index}
              x={index}
              stroke="var(--warn)"
              strokeDasharray="4 4"
              label={{ value: "◆", position: "top", fill: "var(--warn)", fontSize: 10 }}
              ifOverflow="extendDomain"
            />
          ))}
          <Tooltip content={(props) => <TrendTooltip {...props} points={trend} />} />
          {LINES.map((metric) => (
            <Line
              key={metric}
              type="monotone"
              dataKey={metric}
              name={t(`legend.${metric}`)}
              stroke={METRIC_COLOR[metric]}
              strokeWidth={2}
              dot={{ r: 2.5 }}
              connectNulls={false}
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

/** AC-65: the facts of the pointed run: start time, model, agent version with the asterisk and
    its explanation (AC-47), dataset version label, cost and trial count. Recharts passes
    `active` and the pointed row in `payload`. */
export function TrendTooltip({
  active,
  payload,
  points,
}: {
  active?: boolean;
  payload?: readonly { payload?: { index: number } }[];
  points: readonly EvalTrendPoint[];
}) {
  const t = useTranslations("eval.agentDashboard.trend.tooltip");
  const tRuns = useTranslations("eval.runs");
  const timeZone = useTimeZone();
  const index = payload?.[0]?.payload?.index;
  const point = active && index !== undefined ? points[index] : undefined;
  if (!point) return null;

  const facts = trendPointFacts(point, timeZone);
  const rows = [
    ["model", facts.model],
    ["version", facts.version],
    ["dataset", facts.dataset],
    ["cost", facts.cost],
    ["trials", String(facts.trials)],
  ] as const;
  return (
    <div role="tooltip" style={s.tooltip}>
      <span style={s.tooltipTitle}>{facts.startedAt}</span>
      {rows.map(([key, value]) => (
        <TooltipRow key={key} label={t(key)} value={value} />
      ))}
      {facts.skillsChanged && (
        <p style={s.tooltipNote}>{tRuns("skillsChanged", { version: point.agent_version })}</p>
      )}
    </div>
  );
}

function TooltipRow({ label, value }: { label: string; value: string }) {
  return (
    <>
      <span style={s.tooltipLabel}>{label}</span>
      <span style={s.tooltipValue}>{value}</span>
    </>
  );
}
