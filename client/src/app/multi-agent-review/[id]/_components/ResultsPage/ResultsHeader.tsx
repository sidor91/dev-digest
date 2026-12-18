/* Results page header (AC-46): pull request number and title, "N selected agents · parallel",
   the totals (AC-20) or "in progress", Configure run, "Cancel all" while a run is active, and the
   Columns / Tabs switch. */
"use client";

import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { Button } from "@devdigest/ui";
import type { MultiRunRead } from "@devdigest/shared";
import { CostValue } from "@/components/review-run/CostValue/CostValue";
import { formatRunDuration, type ViewMode } from "../helpers";
import styles from "./ResultsPage.module.css";

const CONFIGURE_RUN_HREF = "/multi-agent-review";
const MODES: readonly ViewMode[] = ["columns", "tabs"];

export interface ResultsHeaderProps {
  run: MultiRunRead;
  mode: ViewMode;
  onModeChange: (mode: ViewMode) => void;
  /** Present while any agent run is queued or running. */
  onCancelAll?: () => void;
  cancelling: boolean;
}

export function ResultsHeader({
  run,
  mode,
  onModeChange,
  onCancelAll,
  cancelling,
}: ResultsHeaderProps) {
  const t = useTranslations("runs.results");
  const title = t("title");

  return (
    <header className={styles.header} aria-label={title}>
      <div className={styles.headerRow}>
        <Link href={CONFIGURE_RUN_HREF} className={styles.configureLink}>
          {t("configureRun")}
        </Link>
        <h1 className={styles.title}>{title}</h1>
        <span className={styles.muted}>{t("selectedAgents", { count: run.agent_count })}</span>
        <div className={styles.spacer} />
        {onCancelAll && (
          <Button type="button" kind="danger" size="sm" onClick={onCancelAll} disabled={cancelling}>
            {t("cancelAll")}
          </Button>
        )}
        <ModeSwitch mode={mode} onChange={onModeChange} />
      </div>
      <div className={styles.headerRow}>
        <span className={`mono ${styles.muted}`}>#{run.pr_number}</span>
        <span className={`${styles.prTitle} ${styles.truncate}`} title={run.pr_title}>
          {run.pr_title}
        </span>
        <div className={styles.spacer} />
        <Totals run={run} />
      </div>
    </header>
  );
}

function ModeSwitch({ mode, onChange }: { mode: ViewMode; onChange: (mode: ViewMode) => void }) {
  const t = useTranslations("runs.results.mode");
  return (
    <div role="group" aria-label={t("label")} className={styles.modeSwitch}>
      {MODES.map((option) => (
        <button
          key={option}
          type="button"
          aria-pressed={mode === option}
          className={styles.modeButton}
          onClick={() => onChange(option)}
        >
          {t(option)}
        </button>
      ))}
    </div>
  );
}

/** AC-20 totals of an ended multi-run, or "in progress" (AC-21). */
function Totals({ run }: { run: MultiRunRead }) {
  const t = useTranslations("runs.results");
  const format = useFormatter();
  if (run.in_progress) return <span className={styles.muted}>{t("inProgress")}</span>;

  const { totals } = run;
  const wallTime = formatRunDuration(totals.wall_time_ms);
  return (
    <span className={styles.totals}>
      {wallTime && <span>{t("wallTime", { duration: wallTime })}</span>}
      <span>
        {t("tokens", {
          tokensIn: format.number(totals.tokens_in),
          tokensOut: format.number(totals.tokens_out),
        })}
      </span>
      <CostValue usd={totals.cost_usd} partial={totals.cost_partial} />
    </span>
  );
}
