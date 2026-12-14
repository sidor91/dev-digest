"use client";

import { useTranslations } from "next-intl";
import type { EvalCaseResult } from "@devdigest/shared/contracts/eval";
import { caseOutcome, formatLines } from "./helpers";
import { s } from "./styles";

/** The stored case-trials of a run (EP AC-44): each case's name, with "(deleted)" when the case
    was deleted after the run (Edge cases), its outcome or error (AC-32), each expectation's outcome,
    and the kept and dropped findings. A later trial of a case names its trial number. All case and
    finding text is plain text. */
export function CaseResults({ results }: { results: readonly EvalCaseResult[] }) {
  const t = useTranslations("eval.runs.detail");
  if (results.length === 0) return <p style={s.muted}>{t("noResults")}</p>;

  return (
    <ul aria-label={t("results")} style={s.results}>
      {/* A stored list that never reorders; a deleted case may have no id. */}
      {results.map((result, index) => (
        <CaseResultItem key={index} result={result} />
      ))}
    </ul>
  );
}

function CaseResultItem({ result }: { result: EvalCaseResult }) {
  const t = useTranslations("eval.runs.detail");
  const outcome = caseOutcome(result);
  const name = result.case_deleted
    ? t("deletedName", { name: result.case_name })
    : result.case_name;
  const laterTrial = result.trial > 1;
  const label = laterTrial ? t("trialName", { name, trial: result.trial }) : name;

  return (
    <li aria-label={label} style={s.result}>
      <div style={s.resultHead}>
        <strong style={s.caseName}>{label}</strong>
        <span style={s.outcome(outcome)}>{t(`outcomes.${outcome}`)}</span>
      </div>
      {result.error && <p style={s.error}>{result.error}</p>}
      {outcome !== "errored" && <CaseResultLists result={result} />}
    </li>
  );
}

/** A scored case-trial's expectations with their outcomes, and its kept and dropped findings, as
    plain text. Shared by a stored run's results and the case editor's trial run (AC-20, AC-44). */
export function CaseResultLists({ result }: { result: EvalCaseResult }) {
  const t = useTranslations("eval.runs.detail");
  const expectations = result.expectations.map(
    (row) =>
      `${row.kind} · ${row.file} · ${formatLines(row.start_line, row.end_line)} · ${t(`expectationOutcomes.${row.outcome}`)}`,
  );
  const kept = result.kept_findings.map(
    (finding) =>
      `${finding.severity} · ${finding.title} · ${finding.file} · ${formatLines(finding.start_line, finding.end_line)}`,
  );
  const dropped = result.dropped_findings.map(
    ({ finding, reason }) =>
      `${finding.title} · ${finding.file} · ${formatLines(finding.start_line, finding.end_line)} · ${reason}`,
  );

  return (
    <>
      <ResultList title={t("expectations")} items={expectations} />
      <ResultList title={t("keptFindings")} items={kept} />
      <ResultList title={t("droppedFindings")} items={dropped} />
    </>
  );
}

function ResultList({ title, items }: { title: string; items: readonly string[] }) {
  const t = useTranslations("eval.runs.detail");
  const content =
    items.length === 0 ? (
      <p style={s.muted}>{t("none")}</p>
    ) : (
      <ul style={s.list}>
        {items.map((item, index) => (
          <li key={index}>{item}</li>
        ))}
      </ul>
    );

  return (
    <div>
      <h5 style={s.sectionLabel}>{title}</h5>
      {content}
    </div>
  );
}
