"use client";

import { useTranslations } from "next-intl";
import type { EvalRun } from "@devdigest/shared/contracts/eval";
import { Badge, ProgressBar } from "@devdigest/ui";
import { runProgress } from "./helpers";
import { STATUS_COLOR, s } from "./styles";

/** A run's status and, while it is queued or running, its progress as finished case-trials out
    of all case-trials (EP AC-35). A failed run keeps its reason on hover. */
export function RunStatusBadge({
  run,
}: {
  run: Pick<EvalRun, "status" | "progress" | "failure_reason">;
}) {
  const t = useTranslations("eval.runs.status");
  const progress = runProgress(run);
  const { color, bg } = STATUS_COLOR[run.status];

  return (
    <span style={s.status}>
      <Badge color={color} bg={bg} dot>
        <span title={run.failure_reason ?? undefined}>{t(run.status)}</span>
      </Badge>
      {progress && (
        <span style={s.progress}>
          <span
            role="progressbar"
            aria-label={t("progressLabel", progress)}
            aria-valuemin={0}
            aria-valuemax={progress.total}
            aria-valuenow={progress.done}
            style={{ flex: 1 }}
          >
            <ProgressBar
              value={progress.total ? (progress.done / progress.total) * 100 : 0}
              height={4}
            />
          </span>
          <span className="tnum" style={s.progressText}>
            {t("progress", progress)}
          </span>
        </span>
      )}
    </span>
  );
}
