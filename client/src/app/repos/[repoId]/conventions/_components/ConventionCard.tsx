"use client";

import { useId, useState, type FormEvent } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Badge, Button, MonoLink, ProgressBar } from "@devdigest/ui";
import type { ConventionCandidate, Repo } from "@devdigest/shared";
import { useUpdateConvention } from "@/lib/hooks/conventions";
import styles from "./conventions.module.css";

const statusColors = {
  pending: {},
  accepted: { color: "var(--conventions-ok-text)", bg: "var(--ok-bg)" },
  rejected: { color: "var(--conventions-error-text)", bg: "var(--crit-bg)" },
};

export function ConventionCard({
  candidate,
  repo,
  repoId,
}: {
  candidate: ConventionCandidate;
  repo: Pick<Repo, "owner" | "name"> | null;
  repoId: string;
}) {
  const t = useTranslations("conventions.card");
  const format = useFormatter();
  const heading = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const update = useUpdateConvention(repoId, candidate.id);
  const {
    rule,
    status,
    confidence,
    evidence_path: path,
    evidence_snippet: snippet,
    evidence_sha: sha,
    evidence_start_line: start,
    evidence_end_line: end,
  } = candidate;
  const lineSpec =
    start == null ? "" : end === null || end === start ? `:${start}` : `:${start}–${end}`;
  const fragment =
    start == null ? "" : end === null || end === start ? `#L${start}` : `#L${start}-L${end}`;
  const url =
    repo && sha && path
      ? `https://github.com/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/blob/${sha}/${path.split("/").map(encodeURIComponent).join("/")}${fragment}`
      : undefined;

  function save(event: FormEvent) {
    event.preventDefault();
    if (draft?.trim()) update.mutate({ rule: draft }, { onSuccess: () => setDraft(null) });
  }

  return (
    <article className={styles.card} aria-labelledby={heading}>
      <div className={styles.cardBody}>
        <div className={styles.cardHeading}>
          <h2 id={heading}>{rule}</h2>
          <span aria-live="polite">
            <Badge {...statusColors[status]}>{t(status)}</Badge>
          </span>
        </div>
        {draft !== null && (
          <form onSubmit={save} className={styles.edit}>
            <label>
              {t("rule")}
              <textarea
                autoFocus
                value={draft}
                maxLength={500}
                required
                rows={2}
                onChange={(event) => setDraft(event.target.value)}
              />
            </label>
            <div className={styles.actions}>
              <Button
                type="submit"
                size="sm"
                kind="primary"
                className={styles.primary}
                disabled={!draft.trim()}
                loading={update.isPending}
              >
                {t("saveEdit")}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={update.isPending}
                onClick={() => {
                  setDraft(null);
                  update.reset();
                }}
              >
                {t("cancel")}
              </Button>
            </div>
          </form>
        )}
        {(path || snippet) && (
          <div className={styles.evidence}>
            {path && (
              <div className={styles.evidenceHeader}>
                {url ? (
                  <MonoLink href={url}>
                    {path}
                    {lineSpec}
                  </MonoLink>
                ) : (
                  <span className="mono">{path}</span>
                )}
              </div>
            )}
            {snippet && <pre className="mono">{snippet}</pre>}
          </div>
        )}
        {confidence != null && (
          <div className={styles.confidence}>
            <span>{t("confidence")}</span>
            <span className={styles.meter} aria-hidden="true">
              <ProgressBar
                value={confidence * 100}
                color={confidence >= 0.85 ? "var(--ok)" : "var(--warn)"}
                height={5}
              />
            </span>
            <span className="mono tnum">{format.number(confidence, { style: "percent" })}</span>
          </div>
        )}
        {update.isError && (
          <p className={styles.error} role="alert">
            {t("saveError")}
          </p>
        )}
      </div>
      {draft === null && (
        <div className={styles.cardActions}>
          {status === "accepted" ? (
            <Button
              type="button"
              size="sm"
              kind="ghost"
              disabled={update.isPending}
              onClick={() => update.mutate({ status: "pending" })}
            >
              {t("undoAccept")}
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              kind="primary"
              className={styles.primary}
              icon="Check"
              disabled={update.isPending}
              onClick={() => update.mutate({ status: "accepted" })}
            >
              {t("accept")}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            kind="ghost"
            icon="Edit"
            disabled={update.isPending}
            onClick={() => {
              update.reset();
              setDraft(rule);
            }}
          >
            {t("edit")}
          </Button>
          {status !== "rejected" && (
            <Button
              type="button"
              size="sm"
              kind="ghost"
              icon="X"
              disabled={update.isPending}
              onClick={() => update.mutate({ status: "rejected" })}
            >
              {t("reject")}
            </Button>
          )}
        </div>
      )}
    </article>
  );
}
