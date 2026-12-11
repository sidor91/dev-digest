"use client";

import React from "react";
import { Button, Icon, LiveLogStream, SectionLabel, type LogLine } from "@devdigest/ui";
import type { PullIntent, RunEvent } from "@devdigest/shared";
import { BlastRadiusCard, type BlastRadiusCardProps } from "../BlastRadiusCard";
import { PrBriefBlock, type PrBriefBlockProps } from "../PrBriefBlock";
import { RiskAreasList } from "../RiskAreasList";
import { useBriefGenerating, usePullBrief } from "@/lib/hooks/brief";
import { s } from "./styles";
import styles from "./OverviewTab.module.css";

/** The PR Brief on the Overview tab: the block's inputs plus the paths the brief's Risk areas may open. */
export interface OverviewBriefProps extends PrBriefBlockProps {
  /** Paths of the pull request's changed files; a risk file among them opens Files changed. */
  changedFiles?: readonly string[];
}

interface OverviewTabProps {
  prBody: string | null | undefined;
  intent?: PullIntent;
  generating?: boolean;
  generationError?: boolean;
  onGenerate?: () => void;
  intentEvents?: RunEvent[];
  intentError?: boolean;
  blast?: BlastRadiusCardProps;
  /** The PR Brief block above the cards, and its Risk areas in the Intent card; omitted, the tab
      shows the cards only, with Intent's risk chips. */
  brief?: OverviewBriefProps;
}

function safeSourceUrl(url: string | null): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

export function OverviewTab({
  prBody,
  intent,
  generating = false,
  generationError = false,
  onGenerate,
  intentEvents = [],
  intentError = false,
  blast,
  brief,
}: OverviewTabProps) {
  const status = intent?.status;
  const pending = generating && (!intent || status === "not_generated");
  const showsIntent =
    !pending && !intentError && !!intent && status !== "not_generated" && status !== "unavailable";
  const intentChips =
    showsIntent && intent ? (
      <RiskAreas
        risks={
          intent.risk_area_details ?? intent.risk_areas.map((label) => ({ label, level: null }))
        }
      />
    ) : null;
  // AC-36, Q5: a stored brief's Risk areas replace Intent's chips in every Intent state.
  const riskAreas = brief ? (
    <BriefRiskAreas
      prId={brief.prId}
      changedFiles={brief.changedFiles}
      onOpenFile={brief.onOpenFile}
      intentChips={intentChips}
    />
  ) : (
    intentChips
  );
  return (
    <>
      {brief && (
        <PrBriefBlock prId={brief.prId} reviews={brief.reviews} onOpenFile={brief.onOpenFile} />
      )}
      <div className={styles.cardsRow}>
        <section className={styles.card} aria-label="PR intent">
          <SectionLabel icon="Target">Intent</SectionLabel>
          <Button kind="secondary" size="sm" onClick={onGenerate} disabled={generating}>
            Generate or update Intent
          </Button>
          {generationError && (
            <p role="alert" className={styles.message}>
              Could not update intent. Try again.
            </p>
          )}
          {intentEvents.length > 0 && (
            <LiveLogStream
              log={intentEvents.map((event) => ({
                t: event.t,
                k: event.kind as LogLine["k"],
                m: event.msg,
              }))}
              running={generating}
              height={120}
            />
          )}
          {intentEvents.length === 0 && intent?.model_call && (
            <div className={styles.sources}>
              <h3>Intent model call</h3>
              <p className={styles.message}>
                {intent.model_call.model} · estimated {intent.model_call.estimated_tokens} tokens
              </p>
              <p className={styles.message}>Prompt blocks: {intent.model_call.blocks.join(", ")}</p>
              <p className={styles.message}>
                Source IDs: {intent.model_call.source_ids.join(", ") || "None"}
              </p>
            </div>
          )}
          {generating && !pending && (
            <p role="status" className={styles.message}>
              Updating intent…
            </p>
          )}
          {pending ? (
            <p role="status" className={styles.message}>
              Preparing intent…
            </p>
          ) : intentError ? (
            <p role="alert" className={styles.message}>
              Could not load intent. Refresh to try again.
            </p>
          ) : !intent ? (
            <p role="status" className={styles.message}>
              Loading intent…
            </p>
          ) : status === "not_generated" ? (
            <p className={styles.message}>Generate intent to see the intended scope.</p>
          ) : status === "unavailable" ? (
            <div>
              <p className={styles.status}>Intent unavailable</p>
              <p className={styles.message}>
                {intent.reason ?? "Intent could not be prepared for this review."}
              </p>
              <Sources sources={intent.sources} />
            </div>
          ) : (
            <>
              {status === "incomplete" && <p className={styles.status}>Incomplete sources</p>}
              {intent.reason && <p className={styles.message}>{intent.reason}</p>}
              {(intent.summary ?? intent.intent) && (
                <p className={styles.motivation}>{intent.summary ?? intent.intent}</p>
              )}
              {intent.confidence && (
                <p className={styles.confidence}>{intent.confidence} confidence</p>
              )}
              <div className={styles.scopeGrid}>
                <Scope kind="in" items={intent.in_scope} />
                <Scope kind="out" items={intent.out_of_scope} />
              </div>
              {riskAreas}
              <Sources sources={intent.sources} />
            </>
          )}
          {!showsIntent && riskAreas}
        </section>
        {blast && <BlastRadiusCard {...blast} />}
      </div>
      {prBody && (
        <section>
          <SectionLabel icon="MessageSquare">Description</SectionLabel>
          <div style={s.descriptionBox}>{prBody}</div>
        </section>
      )}
    </>
  );
}

/** The brief's Risk areas while a brief is stored, a skeleton while one generates, and Intent's
    risk chips otherwise (AC-3, AC-36). Nothing while the brief state is still loading. */
function BriefRiskAreas({
  prId,
  changedFiles,
  onOpenFile,
  intentChips,
}: {
  prId: string | null;
  changedFiles?: readonly string[];
  onOpenFile?: (path: string, line?: number) => void;
  intentChips: React.ReactNode;
}) {
  const query = usePullBrief(prId);
  const generating = useBriefGenerating(prId);
  if (!prId) return <>{intentChips}</>;
  if (generating) return <RiskAreasList risks={[]} loading />;
  const stored = query.data?.brief;
  if (stored) {
    return (
      <RiskAreasList
        risks={stored.risks.risks}
        changedFiles={changedFiles}
        onOpenFile={onOpenFile ? (path) => onOpenFile(path) : undefined}
      />
    );
  }
  return query.isPending ? null : <>{intentChips}</>;
}

function Sources({ sources }: { sources: PullIntent["sources"] }) {
  if (!sources.length) return null;
  return (
    <div className={styles.sources}>
      <h3>Sources</h3>
      <ul>
        {sources.map((source) => {
          const url =
            source.status === "used" || source.status === "read"
              ? safeSourceUrl(source.url)
              : undefined;
          return (
            <li key={source.id}>
              {url ? (
                <a href={url} target="_blank" rel="noopener noreferrer">
                  {source.label}
                </a>
              ) : (
                source.label
              )}
              {source.status !== "used" && <span> · {source.status}</span>}
              {source.reason && <span> · {source.reason}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Scope({ kind, items }: { kind: "in" | "out"; items: string[] }) {
  const included = kind === "in";
  const ScopeIcon = included ? Icon.Check : Icon.X;
  return (
    <div className={included ? styles.inScope : styles.outOfScope}>
      <h3 className={styles.scopeHeading}>
        <ScopeIcon size={13} aria-hidden="true" />
        {included ? "In scope" : "Out of scope"}
      </h3>
      {items.length ? (
        <ul>
          {items.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </ul>
      ) : (
        <p className={styles.message}>Not specified</p>
      )}
    </div>
  );
}

const RISK_STYLE = {
  high: { RiskIcon: Icon.Shield, description: "High risk" },
  medium: { RiskIcon: Icon.Workflow, description: "Medium risk" },
  low: { RiskIcon: Icon.Zap, description: "Low risk" },
  unknown: { RiskIcon: Icon.Info, description: "Risk level unavailable" },
};

function RiskAreas({ risks }: { risks: NonNullable<PullIntent["risk_area_details"]> }) {
  if (!risks.length) return null;
  return (
    <div className={styles.risks}>
      <SectionLabel icon="AlertTriangle">Risk areas</SectionLabel>
      <ul className={styles.riskList} role="list" aria-label="Risk areas">
        {risks.map(({ label, level }, index) => {
          const variant = level ?? "unknown";
          const { RiskIcon, description } = RISK_STYLE[variant];
          return (
            <li
              className={styles.riskChip}
              data-risk-level={variant}
              key={`${label}-${index}`}
              title={description}
            >
              <RiskIcon className={styles.riskIcon} size={14} aria-hidden="true" />
              <span className={styles.visuallyHidden}>{description} </span>
              <span>{label}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
