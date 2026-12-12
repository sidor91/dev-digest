/* VerdictBanner — ported from findings.jsx.
   request_changes / approve / comment + summary + finding/blocker counts + score.
   The PR Brief reuses it with `verdict: null` when the pull request has no review
   (summary only: no verdict label, counts, or score) and puts its refresh control,
   out-of-date marker, tokens, and cost in the `actions` slot. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Icon, Badge, CircularScore } from "@devdigest/ui";
import type { Verdict } from "@devdigest/shared";
import { VERDICT_META } from "./constants";
import { s } from "./styles";

export function VerdictBanner({
  verdict,
  summary,
  score,
  findingsCount,
  blockers,
  agentName,
  actions,
}: {
  verdict: Verdict | null;
  summary: string | null;
  score: number | null;
  findingsCount: number;
  blockers: number;
  agentName?: string | null;
  /** Controls shown at the right of the summary, before the score. */
  actions?: React.ReactNode;
}) {
  const t = useTranslations("prReview");
  const m = verdict ? (VERDICT_META[verdict] ?? VERDICT_META.comment) : null;
  const VIcon = m ? Icon[m.icon] : null;
  return (
    <div style={s.wrap}>
      {m && VIcon && (
        <div style={s.iconBox(m.bg, m.c)}>
          <VIcon size={22} />
        </div>
      )}
      <div style={s.main}>
        {m && (
          <div style={s.titleRow}>
            <span style={s.label(m.c)}>{t(`verdict.${m.labelKey}`)}</span>
            <Badge color="var(--text-secondary)">
              {t("verdict.findingsCount", { count: findingsCount })}
              {blockers > 0 ? t("verdict.blockers", { count: blockers }) : ""}
            </Badge>
            {agentName && (
              <Badge color="var(--accent-text)" bg="var(--accent-bg)" icon="Cpu">
                {agentName}
              </Badge>
            )}
          </div>
        )}
        {summary && <p style={m ? s.summary : s.summaryOnly}>{summary}</p>}
      </div>
      {actions && <div style={s.actions}>{actions}</div>}
      {m && score != null && (
        <div style={s.scoreCol}>
          <CircularScore score={score} size={52} stroke={5} />
          <span style={s.scoreLabel}>{t("verdict.prScore")}</span>
        </div>
      )}
    </div>
  );
}
