"use client";

import { useId, useState } from "react";
import { useTranslations } from "next-intl";
import { Icon } from "@devdigest/ui";
import type {
  BlastCaller,
  BlastDegradedReason,
  BlastRadius,
  ChangedSymbol,
  DownstreamImpact,
} from "@devdigest/shared";
import { useBlastResync, usePullBlast } from "@/lib/hooks";
import { githubBlobUrl } from "@/lib/github-urls";
import { blastCounts, type BlastCounts } from "./blastCounts";
import styles from "./BlastRadiusCard.module.css";

export interface BlastRadiusCardProps {
  prId: string | null;
  /** Repository the degraded marker's resync action reindexes. */
  repoId: string;
  headSha: string;
  repoFullName: string | null;
}

const STAT_ORDER = [
  "symbols",
  "callers",
  "endpoints",
  "crons",
] as const satisfies readonly (keyof BlastCounts)[];

function BlastStats({ counts }: { counts: BlastCounts }) {
  const t = useTranslations("blast");
  return (
    <ul className={styles.stats} aria-label={t("stat.label")}>
      {STAT_ORDER.map((key) => (
        <li key={key} className={styles.stat}>
          <strong className={styles.statCount}>{counts[key]}</strong>{" "}
          <span>{t(`stat.${key}`, { count: counts[key] })}</span>
        </li>
      ))}
    </ul>
  );
}

/** Kinds that read naturally with a call suffix; classes and types show the bare name. */
const CALLABLE_KINDS = new Set(["function", "method"]);

function CallerItem({
  caller,
  repoFullName,
  linkSha,
}: {
  caller: BlastCaller;
  repoFullName: string | null;
  linkSha: string;
}) {
  const location = `${caller.file}:${caller.line}`;
  return (
    <li className={styles.caller}>
      {repoFullName ? (
        <a
          className={styles.callerLink}
          href={githubBlobUrl(repoFullName, linkSha, caller.file, caller.line)}
          target="_blank"
          rel="noopener noreferrer"
        >
          {location}
        </a>
      ) : (
        <span className={styles.callerLink}>{location}</span>
      )}{" "}
      <code className={styles.callerName}>{caller.name}</code>
    </li>
  );
}

/** Endpoints and crons render as separate chip lists; `data-kind` drives their colour. */
function ChipList({
  kind,
  label,
  values,
}: {
  kind: "endpoint" | "cron";
  label: string;
  values: string[];
}) {
  if (values.length === 0) return null;
  return (
    <ul className={styles.chips} aria-label={label}>
      {values.map((value, index) => (
        <li key={`${value}-${index}`} className={styles.chip} data-kind={kind}>
          {value}
        </li>
      ))}
    </ul>
  );
}

interface BlastRowProps {
  impact: DownstreamImpact;
  callable: boolean;
  repoFullName: string | null;
  linkSha: string;
}

function BlastRow({ impact, callable, repoFullName, linkSha }: BlastRowProps) {
  const t = useTranslations("blast");
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  return (
    <li className={styles.row}>
      <button
        type="button"
        className={styles.rowToggle}
        aria-expanded={open}
        aria-controls={open ? bodyId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon.ChevronRight
          size={13}
          className={open ? `${styles.chevron} ${styles.chevronOpen}` : styles.chevron}
          aria-hidden="true"
        />
        <code className={styles.rowSymbol}>{callable ? `${impact.symbol}()` : impact.symbol}</code>
        <span className={styles.rowCount}>
          {t("callerCount", { count: impact.callers.length })}
        </span>
      </button>
      {open && (
        <div id={bodyId} className={styles.rowBody}>
          <ul className={styles.callers}>
            {impact.callers.map((caller, index) => (
              <CallerItem
                key={`${caller.file}:${caller.line}-${index}`}
                caller={caller}
                repoFullName={repoFullName}
                linkSha={linkSha}
              />
            ))}
          </ul>
          <ChipList
            kind="endpoint"
            label={t("endpointsLabel")}
            values={impact.endpoints_affected}
          />
          <ChipList kind="cron" label={t("cronsLabel")} values={impact.crons_affected} />
        </div>
      )}
    </li>
  );
}

interface DegradedMarkerProps {
  reason: BlastDegradedReason | undefined;
  repoId: string;
  /** PR whose blast radius is refetched once the resync's reindex lands. */
  prId: string | null;
}

/** Says the map may be missing callers, and why; a degraded map without a reason reads as `no_data`.
    The resync button queues a reindex of the repository and stays busy while the card polls the index state.
    When the index state advances, the card refetches the map; a healthy map drops the marker,
    a still-degraded one keeps it with the button usable again.
    When the index state does not advance in time, polling stops, the button is usable again
    and the marker says the reindex has not finished; a new click clears that message. */
function DegradedMarker({ reason, repoId, prId }: DegradedMarkerProps) {
  const t = useTranslations("blast");
  const resync = useBlastResync(repoId, prId);
  const label = t("degraded.label");
  return (
    <div role="note" aria-label={label} className={styles.degraded}>
      <strong className={styles.degradedLabel}>{label}</strong>
      <p className={styles.degradedReason}>{t(`degraded.reason.${reason ?? "no_data"}`)}</p>
      {resync.timedOut && <p className={styles.degradedReason}>{t("resyncTimeout")}</p>}
      <button
        type="button"
        className={styles.resync}
        disabled={resync.isWorking}
        onClick={resync.start}
      >
        {resync.isWorking ? t("resyncing") : t("resync")}
      </button>
    </div>
  );
}

function isCallable(changedSymbols: ChangedSymbol[], symbol: string): boolean {
  const match = changedSymbols.find((changed) => changed.name === symbol);
  return match != null && CALLABLE_KINDS.has(match.kind);
}

interface BlastBodyProps {
  blast: BlastRadius;
  prId: string | null;
  repoId: string;
  headSha: string;
  repoFullName: string | null;
}

function BlastBody({ blast, prId, repoId, headSha, repoFullName }: BlastBodyProps) {
  const t = useTranslations("blast");
  // Caller lines refer to the indexed commit; fall back to the PR head when the server did not say.
  const linkSha = blast.link_sha ?? headSha;
  const hasDownstream = blast.downstream.length > 0;
  const isDegraded = blast.degraded === true;
  // An empty map is trustworthy only when the index was complete; a degraded map shows the marker instead.
  const showNoCallers = !hasDownstream && !isDegraded;
  return (
    <>
      <BlastStats counts={blastCounts(blast)} />
      {isDegraded && <DegradedMarker reason={blast.reason} repoId={repoId} prId={prId} />}
      {showNoCallers && (
        <p className={styles.message}>
          {t("noDownstream", { count: blast.changed_symbols.length })}
        </p>
      )}
      {hasDownstream && (
        <ul className={styles.rows}>
          {blast.downstream.map((impact, index) => (
            <BlastRow
              key={`${impact.symbol}-${index}`}
              impact={impact}
              callable={isCallable(blast.changed_symbols, impact.symbol)}
              repoFullName={repoFullName}
              linkSha={linkSha}
            />
          ))}
        </ul>
      )}
      <p className={styles.note}>{t("directOnly")}</p>
    </>
  );
}

export function BlastRadiusCard({ prId, repoId, headSha, repoFullName }: BlastRadiusCardProps) {
  const t = useTranslations("blast");
  const blast = usePullBlast(prId);
  return (
    <section className={styles.card} aria-label={t("title")}>
      <h2 className={styles.title}>{t("title")}</h2>
      {blast.isPending ? (
        <p role="status" className={styles.message}>
          {t("loading")}
        </p>
      ) : blast.isError ? (
        <p role="alert" className={styles.message}>
          {t("error")}
        </p>
      ) : (
        <BlastBody
          blast={blast.data}
          prId={prId}
          repoId={repoId}
          headSha={headSha}
          repoFullName={repoFullName}
        />
      )}
    </section>
  );
}
