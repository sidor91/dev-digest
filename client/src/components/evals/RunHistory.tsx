"use client";

import { useState } from "react";
import { useTimeZone, useTranslations } from "next-intl";
import type { EvalRun } from "@devdigest/shared/contracts/eval";
import { Button } from "@devdigest/ui";
import { CompareRunsDialog } from "./CompareRunsDialog";
import {
  canCompare,
  datasetLabel,
  erroredCount,
  formatRate,
  formatRunCost,
  formatStartTime,
  passedText,
  runRates,
  toggleSelection,
} from "./helpers";
import { RunDetailDialog } from "./RunDetailDialog";
import { RunStatusBadge } from "./RunStatusBadge";
import { RunVersion } from "./RunVersion";
import { s } from "./styles";

const COLUMNS = [
  "startedAt",
  "version",
  "dataset",
  "recall",
  "precision",
  "grounding",
  "passed",
  "cost",
  "status",
] as const;

/** An agent's runs, newest first as given, with a checkbox per run; Compare opens the
    comparison of exactly two selected runs (EP AC-46..AC-48), and a run's start time opens its
    stored results (EP AC-19, AC-44). `runs` is undefined while loading.
    The caller chooses the runs, so the Evals tab and the agent dashboard share this view. */
export function RunHistory({ runs }: { runs: readonly EvalRun[] | undefined }) {
  const t = useTranslations("eval.runs.history");
  const [selected, setSelected] = useState<string[]>([]);
  const [comparing, setComparing] = useState<readonly [string, string] | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  // A run that left the list (another period) is no longer selected.
  const shown = selected.filter((id) => runs?.some((run) => run.id === id));
  const compareEnabled = canCompare(shown.length);

  function openComparison() {
    const [first, second] = shown;
    if (first && second) setComparing([first, second]);
  }

  return (
    <section style={s.history}>
      <div style={s.historyHeader}>
        <h3 style={s.historyHeading}>{t("heading")}</h3>
        <span style={s.historyCount}>
          {shown.length > 0 && t("selected", { count: shown.length })}
        </span>
        <Button
          type="button"
          kind="primary"
          size="sm"
          disabled={!compareEnabled}
          title={compareEnabled ? undefined : t("compareHint")}
          onClick={openComparison}
        >
          {t("compare")}
        </Button>
      </div>
      <RunTable
        runs={runs}
        selected={shown}
        onToggle={(id) => setSelected(toggleSelection(shown, id))}
        onOpen={setOpened}
      />
      {comparing && (
        <CompareRunsDialog
          baseId={comparing[0]}
          headId={comparing[1]}
          onClose={() => setComparing(null)}
        />
      )}
      {opened && <RunDetailDialog runId={opened} onClose={() => setOpened(null)} />}
    </section>
  );
}

function RunTable({
  runs,
  selected,
  onToggle,
  onOpen,
}: {
  runs: readonly EvalRun[] | undefined;
  selected: readonly string[];
  onToggle: (id: string) => void;
  onOpen: (id: string) => void;
}) {
  const t = useTranslations("eval.runs.history");
  if (runs === undefined) return <p style={s.muted}>{t("loading")}</p>;
  if (runs.length === 0) return <p style={s.muted}>{t("empty")}</p>;

  return (
    <div style={s.tableWrap}>
      <table aria-label={t("region")} style={s.table}>
        <thead>
          <tr>
            <th style={s.th}>
              <span style={s.srOnly}>{t("columns.select")}</span>
            </th>
            {COLUMNS.map((column) => (
              <th key={column} style={s.th}>
                {t(`columns.${column}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {runs.map((run) => (
            <RunRow
              key={run.id}
              run={run}
              checked={selected.includes(run.id)}
              onToggle={() => onToggle(run.id)}
              onOpen={() => onOpen(run.id)}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RunRow({
  run,
  checked,
  onToggle,
  onOpen,
}: {
  run: EvalRun;
  checked: boolean;
  onToggle: () => void;
  onOpen: () => void;
}) {
  const t = useTranslations("eval.runs.history");
  const timeZone = useTimeZone();
  const startedAt = formatStartTime(run.started_at, timeZone);
  const rates = runRates(run);
  const errored = erroredCount(run.metrics);
  const passed = passedText(run);
  const passedCell = errored === null ? passed : `${passed} · ${t("errored", { count: errored })}`;

  return (
    <tr>
      <td style={s.td}>
        <input
          type="checkbox"
          checked={checked}
          onChange={onToggle}
          aria-label={t("select", { time: startedAt })}
        />
      </td>
      <td style={s.tdMono}>
        <button
          type="button"
          aria-label={t("open", { time: startedAt })}
          style={s.openRun}
          onClick={onOpen}
        >
          <time dateTime={run.started_at}>{startedAt}</time>
        </button>
      </td>
      <td style={s.tdMono}>
        <RunVersion run={run} />
      </td>
      <td style={s.tdMono}>{datasetLabel(run.dataset_version)}</td>
      <td style={s.tdMono}>{formatRate(rates.recall)}</td>
      <td style={s.tdMono}>{formatRate(rates.precision)}</td>
      <td style={s.tdMono}>{formatRate(rates.grounding)}</td>
      <td style={s.tdMono}>{passedCell}</td>
      <td style={s.tdMono}>{formatRunCost(run)}</td>
      <td style={s.td}>
        <RunStatusBadge run={run} />
      </td>
    </tr>
  );
}
