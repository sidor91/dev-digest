/* FindingCard — ported from findings.jsx (createElement → TSX).
   Severity icon+label, category, file:line, confidence, markdown rationale +
   suggestion, accept/dismiss actions and "Turn into eval case". Accept/dismiss
   reflect persisted timestamps. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import {
  Icon,
  SeverityBadge,
  CategoryTag,
  MonoLink,
  ConfidenceNum,
  Button,
  Markdown,
  type Severity,
  type Category,
} from "@devdigest/ui";
import type { FindingRecord, FindingActionKind } from "@devdigest/shared";
import { SEV_COLOR, SEV_COLOR_FALLBACK } from "./constants";
import { evalCaseAction, lineLabel, type FindingAgent } from "./helpers";
import { githubBlobUrl } from "../../../../../../../lib/github-urls";
import { s } from "./styles";

export function FindingCard({
  f,
  focused,
  defaultExpanded,
  onAction,
  pending,
  repoFullName,
  headSha,
  evalAgent,
}: {
  f: FindingRecord;
  focused?: boolean;
  defaultExpanded?: boolean;
  onAction?: (action: FindingActionKind, reply?: string) => void;
  pending?: boolean;
  repoFullName?: string | null;
  headSha?: string | null;
  /** The agent that produced the finding's review; without it the card offers no
      "Turn into eval case" (EP AC-1..AC-3, AC-7). */
  evalAgent?: FindingAgent;
}) {
  const t = useTranslations("prReview");
  const [expanded, setExpanded] = React.useState(defaultExpanded ?? false);
  const sevColor = SEV_COLOR[f.severity] ?? SEV_COLOR_FALLBACK;
  const fileHref =
    repoFullName && headSha
      ? githubBlobUrl(repoFullName, headSha, f.file, f.start_line, f.end_line)
      : undefined;
  const accepted = !!f.accepted_at;
  const dismissed = !!f.dismissed_at;
  const muted = accepted || dismissed;

  return (
    <div data-finding-id={f.id} style={s.card(!!focused, sevColor, muted)}>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((e) => !e)}
        style={{
          ...s.header,
          width: "100%",
          border: 0,
          background: "transparent",
          textAlign: "left",
          color: "inherit",
        }}
      >
        <div style={s.badgeWrap}>
          <SeverityBadge severity={f.severity as Severity} compact />
        </div>
        <div style={s.headerMain}>
          <div style={s.titleRow(expanded)}>
            <span style={s.title(muted, dismissed)}>{f.title}</span>
            <CategoryTag category={f.category as Category} />
            {accepted && <span style={s.acceptedTag}>{t("finding.accepted")}</span>}
            {dismissed && <span style={s.dismissedTag}>{t("finding.dismissed")}</span>}
          </div>
        </div>
        <Icon.ChevronDown size={16} style={s.chevron(expanded)} />
      </button>

      {expanded && (
        <div style={s.body}>
          <div style={s.metaRow}>
            <MonoLink href={fileHref}>
              {f.file}:{lineLabel(f)}
            </MonoLink>
            <ConfidenceNum value={f.confidence} />
          </div>
          <div style={s.prose}>
            <Markdown>{f.rationale}</Markdown>
          </div>
          {f.suggestion && (
            <div style={s.suggestionWrap}>
              <div style={s.suggestionLabel}>{t("finding.suggestedFix")}</div>
              <div style={s.prose}>
                <Markdown>{f.suggestion}</Markdown>
              </div>
            </div>
          )}

          <div style={s.actions}>
            <Button
              kind="secondary"
              size="sm"
              icon="Check"
              disabled={pending}
              active={accepted}
              onClick={() => onAction?.("accept")}
            >
              {t("finding.accept")}
            </Button>
            <Button
              kind="ghost"
              size="sm"
              icon="X"
              disabled={pending}
              active={dismissed}
              onClick={() => onAction?.("dismiss")}
            >
              {t("finding.dismiss")}
            </Button>
            {evalAgent && <TurnIntoEvalCaseButton f={f} agent={evalAgent} />}
          </div>
        </div>
      )}
    </div>
  );
}

const EVAL_CASE_HINT = {
  undecided: "finding.evalCaseUndecided",
  agentDeleted: "finding.evalCaseAgentDeleted",
} as const;

/** Opens the case editor pre-filled from the finding, or stays disabled with the reason.
    Navigation only: nothing is saved here (EP AC-2, AC-3). */
function TurnIntoEvalCaseButton({ f, agent }: { f: FindingRecord; agent: FindingAgent }) {
  const t = useTranslations("prReview");
  const router = useRouter();
  const hintId = React.useId();
  const action = evalCaseAction(f, agent);
  const label = t("finding.turnIntoEvalCase");

  if (action.kind === "available") {
    return (
      <Button
        kind="ghost"
        size="sm"
        icon="FlaskConical"
        type="button"
        onClick={() => router.push(action.href)}
      >
        {label}
      </Button>
    );
  }
  const hint = t(EVAL_CASE_HINT[action.reason]);
  // A disabled button gets no pointer events in some browsers, so the tooltip sits on a wrapper.
  return (
    <span title={hint}>
      <Button
        kind="ghost"
        size="sm"
        icon="FlaskConical"
        type="button"
        disabled
        aria-describedby={hintId}
      >
        {label}
      </Button>
      <span id={hintId} hidden>
        {hint}
      </span>
    </span>
  );
}
