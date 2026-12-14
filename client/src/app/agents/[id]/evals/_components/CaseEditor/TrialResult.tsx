"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Badge } from "@devdigest/ui";
import type { EvalCaseResult } from "@devdigest/shared/contracts/eval";
import { formatDuration, trialCounts } from "@/components/evals/helpers";
import { formatCost, formatLines } from "./helpers";
import { s } from "./styles";

type Outcome = "passed" | "failed" | "errored";

const TONE = { passed: "ok", failed: "fail", errored: "error" } as const;

function outcomeOf(result: EvalCaseResult): Outcome {
  if (result.status === "errored") return "errored";
  return result.pass ? "passed" : "failed";
}

/** A trial run's outcome (AC-20): pass or fail, expected and kept counts, duration and cost, each
    expectation's outcome, and the kept and dropped findings. Nothing here is stored. All finding
    text is plain text (EP Untrusted inputs). */
export function TrialResult({ result }: { result: EvalCaseResult }) {
  const t = useTranslations("eval.caseEditor.trial");
  const outcome = outcomeOf(result);
  const { expected, got } = trialCounts(result);
  const summary = t("summary", {
    expected,
    got,
    duration: formatDuration(result.duration_ms),
    cost: formatCost(result.cost_usd),
  });

  return (
    <section aria-label={t("region")} style={s.result(TONE[outcome])}>
      <div style={s.resultHead}>
        <strong>{t(outcome)}</strong>
        <Badge>{t("label")}</Badge>
        <span>{summary}</span>
      </div>
      {result.error && <p style={s.error}>{result.error}</p>}
      {result.status === "scored" && (
        <>
          <ResultList
            title={t("expectations")}
            empty={t("none")}
            items={result.expectations.map(
              (row) =>
                `${row.kind} · ${row.file} · ${formatLines(row.start_line, row.end_line)} · ${t(`outcomes.${row.outcome}`)}`,
            )}
          />
          <ResultList
            title={t("keptFindings")}
            empty={t("none")}
            items={result.kept_findings.map(
              (finding) =>
                `${finding.severity} · ${finding.title} · ${finding.file} · ${formatLines(finding.start_line, finding.end_line)}`,
            )}
          />
          <ResultList
            title={t("droppedFindings")}
            empty={t("none")}
            items={result.dropped_findings.map(
              ({ finding, reason }) =>
                `${finding.title} · ${finding.file} · ${formatLines(finding.start_line, finding.end_line)} · ${reason}`,
            )}
          />
        </>
      )}
    </section>
  );
}

function ResultList({
  title,
  empty,
  items,
}: {
  title: string;
  empty: string;
  items: readonly string[];
}) {
  return (
    <div>
      <div style={s.sectionTitle}>{title}</div>
      {items.length === 0 ? (
        <p style={s.hint}>{empty}</p>
      ) : (
        <ul style={s.resultList}>
          {items.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
