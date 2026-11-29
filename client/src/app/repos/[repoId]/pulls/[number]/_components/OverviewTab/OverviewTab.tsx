"use client";

import React from "react";
import { Button, LiveLogStream, SectionLabel, type LogLine } from "@devdigest/ui";
import type { PullIntent, RunEvent } from "@devdigest/shared";
import { s } from "./styles";
import styles from "./OverviewTab.module.css";

interface OverviewTabProps {
  prBody: string | null | undefined;
  intent?: PullIntent;
  generating?: boolean;
  generationError?: boolean;
  onGenerate?: () => void;
  intentEvents?: RunEvent[];
  intentError?: boolean;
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

export function OverviewTab({ prBody, intent, generating = false, generationError = false, onGenerate, intentEvents = [], intentError = false }: OverviewTabProps) {
  const status = intent?.status;
  const pending = generating && (!intent || status === "not_generated");
  return (
    <>
      <section className={styles.card} aria-label="PR intent">
        <SectionLabel icon="Target">Intent</SectionLabel>
        <Button kind="secondary" size="sm" onClick={onGenerate} disabled={generating}>Generate or update Intent</Button>
        {generationError && <p role="alert" className={styles.message}>Could not update intent. Try again.</p>}
        {intentEvents.length > 0 && <LiveLogStream log={intentEvents.map((event) => ({ t: event.t, k: event.kind as LogLine['k'], m: event.msg }))} running={generating} height={120} />}
        {intentEvents.length === 0 && intent?.model_call && <div className={styles.sources}>
          <h3>Intent model call</h3>
          <p className={styles.message}>{intent.model_call.model} · estimated {intent.model_call.estimated_tokens} tokens</p>
          <p className={styles.message}>Prompt blocks: {intent.model_call.blocks.join(', ')}</p>
          <p className={styles.message}>Source IDs: {intent.model_call.source_ids.join(', ') || 'None'}</p>
        </div>}
        {generating && !pending && <p role="status" className={styles.message}>Updating intent…</p>}
        {pending ? (
          <p role="status" className={styles.message}>Preparing intent…</p>
        ) : intentError ? (
          <p role="alert" className={styles.message}>Could not load intent. Refresh to try again.</p>
        ) : !intent ? (
          <p role="status" className={styles.message}>Loading intent…</p>
        ) : status === "not_generated" ? (
          <p className={styles.message}>Generate intent to see the intended scope.</p>
        ) : status === "unavailable" ? (
          <div><p className={styles.status}>Intent unavailable</p><p className={styles.message}>{intent.reason ?? "Intent could not be prepared for this review."}</p><Sources sources={intent.sources} /></div>
        ) : (
          <>
            {status === "incomplete" && <p className={styles.status}>Incomplete sources</p>}
            {intent.reason && <p className={styles.message}>{intent.reason}</p>}
            {(intent.summary ?? intent.intent) && <p className={styles.motivation}>{intent.summary ?? intent.intent}</p>}
            {intent.confidence && <p className={styles.confidence}>{intent.confidence} confidence</p>}
            <div className={styles.scopeGrid}>
              <Scope title="In scope" items={intent.in_scope} />
              <Scope title="Out of scope" items={intent.out_of_scope} />
            </div>
            <Sources sources={intent.sources} />
            {intent.risk_areas.length > 0 && (
              <div className={styles.risks}>
                <SectionLabel icon="AlertTriangle">Risk areas</SectionLabel>
                <ul>{intent.risk_areas.map((risk, index) => <li key={index}>{risk}</li>)}</ul>
              </div>
            )}
          </>
        )}
      </section>
      {prBody && (
        <section>
          <SectionLabel icon="MessageSquare">Description</SectionLabel>
          <div style={s.descriptionBox}>{prBody}</div>
        </section>
      )}
    </>
  );
}

function Sources({ sources }: { sources: PullIntent['sources'] }) {
  if (!sources.length) return null;
  return <div className={styles.sources}>
    <h3>Sources</h3>
    <ul>{sources.map((source) => {
      const url = source.status === "used" || source.status === "read" ? safeSourceUrl(source.url) : undefined;
      return <li key={source.id}>
        {url ? <a href={url} target="_blank" rel="noopener noreferrer">{source.label}</a> : source.label}
        {source.status !== "used" && <span> · {source.status}</span>}
        {source.reason && <span> · {source.reason}</span>}
      </li>;
    })}</ul>
  </div>;
}

function Scope({ title, items }: { title: string; items: string[] }) {
  return <div><h3>{title}</h3>{items.length ? <ul>{items.map((item, index) => <li key={index}>{item}</li>)}</ul> : <p className={styles.message}>Not specified</p>}</div>;
}
