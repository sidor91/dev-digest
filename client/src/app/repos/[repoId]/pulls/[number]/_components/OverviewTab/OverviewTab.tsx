"use client";

import React from "react";
import { SectionLabel } from "@devdigest/ui";
import type { PullIntent } from "@devdigest/shared";
import { s } from "./styles";
import styles from "./OverviewTab.module.css";

interface OverviewTabProps {
  prBody: string | null | undefined;
  intent?: PullIntent;
  running?: boolean;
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

export function OverviewTab({ prBody, intent, running = false, intentError = false }: OverviewTabProps) {
  const status = intent?.status;
  const pending = running && (!intent || status === "not_generated");
  return (
    <>
      <section className={styles.card} aria-label="PR intent">
        <SectionLabel icon="Target">Intent</SectionLabel>
        {running && !pending && <p role="status" className={styles.message}>Review running. Intent updates here when ready.</p>}
        {pending ? (
          <p role="status" className={styles.message}>Preparing intent for this review…</p>
        ) : intentError ? (
          <p role="alert" className={styles.message}>Could not load intent. Refresh to try again.</p>
        ) : !intent ? (
          <p role="status" className={styles.message}>Loading intent…</p>
        ) : status === "not_generated" ? (
          <p className={styles.message}>Run a review to generate intent.</p>
        ) : status === "unavailable" ? (
          <div><p className={styles.status}>Intent unavailable</p><p className={styles.message}>{intent.reason ?? "Intent could not be prepared for this review."}</p></div>
        ) : (
          <>
            {status === "incomplete" && <p className={styles.status}>Incomplete sources</p>}
            {intent.reason && <p className={styles.message}>{intent.reason}</p>}
            {intent.intent && <p className={styles.motivation}>{intent.intent}</p>}
            {intent.confidence && <p className={styles.confidence}>{intent.confidence} confidence</p>}
            <div className={styles.scopeGrid}>
              <Scope title="In scope" items={intent.in_scope} />
              <Scope title="Out of scope" items={intent.out_of_scope} />
            </div>
            {intent.sources.length > 0 && (
              <div className={styles.sources}>
                <h3>Sources</h3>
                <ul>{intent.sources.map((source) => {
                  const url = source.status === "used" || source.status === "read" ? safeSourceUrl(source.url) : undefined;
                  return <li key={source.id}>
                    {url ? <a href={url} target="_blank" rel="noopener noreferrer">{source.label}</a> : source.label}
                    {source.status !== "used" && <span> · {source.status}</span>}
                    {source.reason && <span> · {source.reason}</span>}
                  </li>;
                })}</ul>
              </div>
            )}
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

function Scope({ title, items }: { title: string; items: string[] }) {
  return <div><h3>{title}</h3>{items.length ? <ul>{items.map((item, index) => <li key={index}>{item}</li>)}</ul> : <p className={styles.message}>Not specified</p>}</div>;
}
