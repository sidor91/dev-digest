"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import type { EvalComparison, EvalRun } from "@devdigest/shared/contracts/eval";
import {
  caseChangeView,
  promptDiff,
  skillChangeView,
  versionLabel,
  type CaseChangeView,
  type PromptLine,
  type SkillChangeView,
} from "./helpers";
import { s } from "./styles";

const MARKER: Record<PromptLine["kind"], string> = { added: "+", removed: "−", same: " " };

/** EP AC-49: a line diff of the two runs' system prompts. Prompt text renders as plain text. */
export function PromptDiff({ older, newer }: { older: EvalRun; newer: EvalRun }) {
  const t = useTranslations("eval.runs.compare.prompt");
  const before = older.config.system_prompt;
  const after = newer.config.system_prompt;
  const lines = useMemo(() => promptDiff(before, after), [before, after]);

  return (
    <section style={s.section}>
      <h4 style={s.sectionLabel}>{t("heading")}</h4>
      {before === after ? (
        <p style={s.muted}>{t("same")}</p>
      ) : (
        <>
          <div style={s.legend}>
            <span>{t("older", { version: versionLabel(older) })}</span>
            <span>{t("newer", { version: versionLabel(newer) })}</span>
          </div>
          <ol aria-label={t("heading")} style={s.prompt}>
            {lines.map((line, index) => (
              <PromptDiffLine key={index} line={line} />
            ))}
          </ol>
        </>
      )}
    </section>
  );
}

function PromptDiffLine({ line }: { line: PromptLine }) {
  const t = useTranslations("eval.runs.compare.prompt");
  const style = s.promptText(line.kind);
  return (
    <li style={s.promptLine}>
      <span aria-hidden="true" style={s.promptMarker}>
        {MARKER[line.kind]}
      </span>
      {line.kind === "added" && (
        <ins style={style}>
          <span style={s.srOnly}>{t("added")}: </span>
          <span>{line.text}</span>
        </ins>
      )}
      {line.kind === "removed" && (
        <del style={style}>
          <span style={s.srOnly}>{t("removed")}: </span>
          <span>{line.text}</span>
        </del>
      )}
      {line.kind === "same" && <span style={style}>{line.text}</span>}
    </li>
  );
}

/** EP AC-49: the skills whose id, version or position differ between the runs. */
export function SkillChanges({ changes }: { changes: EvalComparison["skills_changed"] }) {
  const t = useTranslations("eval.runs.compare.skills");

  function describe(view: SkillChangeView): string {
    if (view.kind !== "changed") return t(view.kind, { name: view.name, version: view.version });
    const parts = [
      view.version && t("version", view.version),
      view.position && t("position", view.position),
    ].filter(Boolean);
    return `${view.name}: ${parts.join(", ")}`;
  }

  return (
    <section style={s.section}>
      <h4 style={s.sectionLabel}>{t("heading")}</h4>
      {changes.length === 0 ? (
        <p style={s.muted}>{t("none")}</p>
      ) : (
        <ul aria-label={t("heading")} style={s.list}>
          {changes.map((change) => (
            <li key={change.id}>{describe(skillChangeView(change))}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** EP AC-50: every case whose passed trials differ, as passed trials of trials per run. */
export function CaseChanges({ changes }: { changes: EvalComparison["case_changes"] }) {
  const t = useTranslations("eval.runs.compare.cases");

  function tallies(view: CaseChangeView): string {
    if (view.kind === "both") return `${view.older} → ${view.newer}`;
    const note = view.kind === "only_older" ? t("onlyOlder") : t("onlyNewer");
    return `${view.tally} · ${note}`;
  }

  return (
    <section style={s.section}>
      <h4 style={s.sectionLabel}>{t("heading")}</h4>
      {changes.length === 0 ? (
        <p style={s.muted}>{t("none")}</p>
      ) : (
        <ul aria-label={t("heading")} style={{ ...s.list, listStyle: "none", paddingLeft: 0 }}>
          {changes.map((change) => {
            const view = caseChangeView(change);
            return (
              <li key={change.case_id} style={s.caseItem}>
                <span title={view.name} style={s.caseName}>
                  {view.name}
                </span>
                <span style={s.caseTally}>{tallies(view)}</span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
