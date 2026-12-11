/* PrBriefBlock — the PR Brief on the Overview tab (SPEC-2026-12-08-pr-brief, AC-1 to AC-10,
   AC-14, AC-29, AC-42, AC-46, AC-48). States: loading, Empty (Generate), Generating (skeletons,
   buttons disabled), Failed (message by code, retry, previous brief kept), Ready, Out of date.
   The brief's Risk areas, and their skeleton, show in the Intent card (OverviewTab).
   Every model-written text renders as React text: never Markdown or HTML. */
"use client";

import { useId, useRef } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Button, SectionLabel, Skeleton } from "@devdigest/ui";
import type { ReviewRecord } from "@devdigest/shared";
import type {
  BriefInputName,
  BriefMissingReason,
  BriefInputs,
  PrBrief,
} from "@devdigest/shared/contracts/brief";
import { CostValue } from "@/app/repos/[repoId]/pulls/_components/CostValue/CostValue";
import {
  useBriefGenerating,
  useGeneratePullBrief,
  usePullBrief,
  type BriefFailureCode,
} from "@/lib/hooks/brief";
import { ReviewFocusList } from "../ReviewFocusList";
import { VerdictBanner } from "../VerdictBanner";
import { shortenMiddle } from "../briefText";
import { latestReviewBanner } from "./helpers";
import styles from "./PrBriefBlock.module.css";

export interface PrBriefBlockProps {
  prId: string | null;
  /** The pull request's reviews, newest first; the banner shows the latest one of kind `review`. */
  reviews?: ReviewRecord[];
  /** Opens Files changed at a file, and at a line when given. Without it Review focus items are plain text. */
  onOpenFile?: (path: string, line?: number) => void;
}

/** Where a missing API key is added. */
const API_KEYS_SETTINGS_HREF = "/settings/api-keys";
const DOCUMENT_PREFIX = "document:";
const DEGRADED_PREFIX = "degraded:";

export function PrBriefBlock({ prId, reviews, onOpenFile }: PrBriefBlockProps) {
  const t = useTranslations("brief");
  const query = usePullBrief(prId);
  const generate = useGeneratePullBrief(prId);
  const state = query.data;
  const stored = state?.brief ?? null;
  // Not `generate.isPending`: it belongs to this observer, and the block remounts with the Overview tab.
  const generating = useBriefGenerating(prId);
  const failure = generate.isPending ? null : generate.errorCode;

  // `isPending` reaches the buttons one tick after the click; the ref makes a fast second click a no-op.
  const requesting = useRef(false);
  const start = () => {
    if (requesting.current || generating) return;
    requesting.current = true;
    generate.mutate(undefined, {
      onSettled: () => {
        requesting.current = false;
      },
    });
  };

  return (
    <section className={styles.block} aria-label={t("pr.title")}>
      <SectionLabel icon="FileText">{t("pr.title")}</SectionLabel>
      {failure && <FailureNotice code={failure} canRetry={!generating} onRetry={start} />}
      {query.isPending ? (
        <div className={styles.panel} aria-busy="true">
          <Skeleton height={16} width="60%" />
        </div>
      ) : query.isError && !state ? (
        <div className={styles.notice} role="alert">
          <p>{t("pr.loadError")}</p>
          <Button type="button" size="sm" onClick={() => void query.refetch()}>
            {t("pr.retry")}
          </Button>
        </div>
      ) : generating ? (
        <GeneratingPanel hasBrief={!!stored} />
      ) : stored ? (
        <ReadyPanel
          brief={stored}
          outOfDate={!!state?.out_of_date}
          reviews={reviews}
          onRefresh={start}
          onOpenFile={onOpenFile}
        />
      ) : (
        <div className={styles.panel}>
          <p className={styles.emptyTitle}>{t("pr.emptyTitle")}</p>
          <p className={styles.text}>{t("pr.emptyBody")}</p>
          {!failure && (
            <Button type="button" kind="primary" size="sm" icon="Sparkles" onClick={start}>
              {t("pr.generate")}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

function FailureNotice({
  code,
  canRetry,
  onRetry,
}: {
  code: BriefFailureCode;
  canRetry: boolean;
  onRetry: () => void;
}) {
  const t = useTranslations("brief");
  return (
    <div className={styles.notice} role="alert">
      <p>
        {t(`errors.${code}`)}
        {code === "missing_api_key" && (
          <>
            {" "}
            <Link href={API_KEYS_SETTINGS_HREF}>{t("pr.settingsLink")}</Link>
          </>
        )}
      </p>
      <Button type="button" size="sm" disabled={!canRetry} onClick={onRetry}>
        {t("pr.retry")}
      </Button>
    </div>
  );
}

/** AC-3: skeletons in place of the summary and Review focus (the Intent card shows the Risk areas
    one); the action is shown disabled. */
function GeneratingPanel({ hasBrief }: { hasBrief: boolean }) {
  const t = useTranslations("brief");
  return (
    <div className={styles.panel}>
      <div className={styles.toolbar}>
        <p className={styles.muted} role="status">
          {t("pr.generating")}
        </p>
        <span style={{ flex: 1 }} />
        {hasBrief ? (
          <Button
            type="button"
            size="sm"
            icon="RefreshCw"
            aria-label={t("pr.refresh")}
            title={t("pr.refresh")}
            disabled
          />
        ) : (
          <Button type="button" kind="primary" size="sm" icon="Sparkles" disabled>
            {t("pr.generate")}
          </Button>
        )}
      </div>
      <div className={styles.skeletonGroup} aria-busy="true">
        <Skeleton height={14} />
        <Skeleton height={14} width="80%" />
      </div>
      <div className={styles.focus}>
        <ReviewFocusList loading />
      </div>
    </div>
  );
}

function ReadyPanel({
  brief,
  outOfDate,
  reviews,
  onRefresh,
  onOpenFile,
}: {
  brief: PrBrief;
  outOfDate: boolean;
  reviews?: ReviewRecord[];
  onRefresh: () => void;
  onOpenFile?: (path: string, line?: number) => void;
}) {
  const t = useTranslations("brief");
  const review = latestReviewBanner(reviews);
  const tokens = { tokensIn: brief.tokens_in, tokensOut: brief.tokens_out };
  const actions = (
    <>
      <div className={styles.toolbar}>
        {outOfDate && (
          <span className={styles.outOfDate} title={t("pr.outOfDateHint")}>
            {t("pr.outOfDate")}
          </span>
        )}
        <Button
          type="button"
          size="sm"
          icon="RefreshCw"
          aria-label={t("pr.refresh")}
          title={t("pr.refresh")}
          onClick={onRefresh}
        />
      </div>
      <span className={`${styles.usage} mono`}>
        {brief.cost_usd != null && <CostValue usd={brief.cost_usd} />}
        <span aria-hidden="true">{t("pr.tokens", tokens)}</span>
        <span className={styles.visuallyHidden}>{t("pr.tokensLabel", tokens)}</span>
      </span>
    </>
  );
  return (
    <>
      <VerdictBanner
        verdict={review?.verdict ?? null}
        summary={brief.summary}
        score={review?.score ?? null}
        findingsCount={review?.findingsCount ?? 0}
        blockers={review?.blockers ?? 0}
        actions={actions}
      />
      <MissingInputs missing={brief.inputs.missing} />
      <ReviewFocusList items={brief.review_focus} onOpenFile={onOpenFile} />
    </>
  );
}

/** AC-29: each input the brief was written without, with its reason. */
function MissingInputs({ missing }: { missing: BriefInputs["missing"] }) {
  const t = useTranslations("brief");
  const titleId = useId();
  if (missing.length === 0) return null;
  return (
    <div className={styles.inputs}>
      <h3 id={titleId}>{t("inputs.title")}</h3>
      <ul aria-labelledby={titleId}>
        {missing.map(({ input, reason }) => {
          const path = documentPath(input);
          return (
            <li key={`${input}-${reason}`}>
              <span title={path ?? undefined}>
                {t("inputs.item", { input: inputName(t, input), reason: reasonText(t, reason) })}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

type BriefT = ReturnType<typeof useTranslations<"brief">>;

function documentPath(input: BriefInputName): string | null {
  return input.startsWith(DOCUMENT_PREFIX) ? input.slice(DOCUMENT_PREFIX.length) : null;
}

function inputName(t: BriefT, input: BriefInputName): string {
  const path = documentPath(input);
  if (path != null) return t("inputs.document", { path: shortenMiddle(path) });
  return t(`inputs.names.${input as Exclude<BriefInputName, `document:${string}`>}`);
}

function reasonText(t: BriefT, reason: BriefMissingReason): string {
  if (reason.startsWith(DEGRADED_PREFIX)) {
    const degraded = reason.slice(DEGRADED_PREFIX.length) as
      "flag_off" | "index_failed" | "index_partial" | "repo_too_large" | "no_data";
    return t("inputs.reasons.degraded", { reason: t(`inputs.degraded.${degraded}`) });
  }
  return t(`inputs.reasons.${reason as "not_generated" | "unavailable" | "none" | "over_budget"}`);
}
