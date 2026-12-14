"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Button } from "@devdigest/ui";
import type { EvalExpectation } from "@devdigest/shared/contracts/eval";
import { formatLines } from "@/components/evals/helpers";
import { type CaseIssue, type RowWarning } from "./helpers";
import { s } from "./styles";

const KINDS: readonly EvalExpectation["kind"][] = ["must_find", "must_not_flag"];

type Translate = ReturnType<typeof useTranslations<"eval.caseEditor">>;

/** The text of a server reason: the editor's own text for a known reason, otherwise the server's
    text, shown as plain text. A conflict names the other row and its kind (AC-14). */
function reasonText(t: Translate, issue: CaseIssue, rows: readonly EvalExpectation[]): string {
  if (issue.code === "conflicting_expectations" && issue.conflictsWith !== null) {
    const other = rows[issue.conflictsWith];
    return t("reasons.conflicting_expectations", {
      kind: other?.kind ?? "",
      row: issue.conflictsWith + 1,
    });
  }
  const key = `reasons.${issue.code}`;
  return t.has(key) ? t(key) : issue.message;
}

/** The expectation rows (AC-10): kind, a file of the diff, start and end line, with the row's
    hunk warning (AC-6) and server reasons (AC-13, AC-14). Selecting a row highlights it in the
    diff view (AC-16). */
export function ExpectationList({
  rows,
  files,
  warnings,
  reasons,
  selected,
  onChange,
  onAdd,
  onRemove,
  onSelect,
}: {
  rows: readonly EvalExpectation[];
  files: readonly string[];
  warnings: readonly (RowWarning | null)[];
  reasons: ReadonlyMap<number, CaseIssue[]>;
  selected: number | null;
  onChange: (index: number, patch: Partial<EvalExpectation>) => void;
  onAdd: () => void;
  onRemove: (index: number) => void;
  onSelect: (index: number) => void;
}) {
  const t = useTranslations("eval.caseEditor");
  return (
    <section style={s.field}>
      <span style={s.label}>{t("expectationsHeading")}</span>
      {rows.length === 0 && <p style={s.hint}>{t("noExpectations")}</p>}
      <div style={s.rows}>
        {rows.map((row, index) => (
          <ExpectationRow
            key={index}
            index={index}
            row={row}
            files={files}
            warning={warnings[index] ?? null}
            reasons={(reasons.get(index) ?? []).map((issue) => reasonText(t, issue, rows))}
            selected={selected === index}
            onChange={(patch) => onChange(index, patch)}
            onRemove={() => onRemove(index)}
            onSelect={() => onSelect(index)}
          />
        ))}
      </div>
      <div>
        <Button kind="secondary" size="sm" icon="Plus" type="button" onClick={onAdd}>
          {t("addExpectation")}
        </Button>
      </div>
    </section>
  );
}

/** A line number field; an empty field is a missing number (NaN), which the server rejects. */
function LineInput({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (line: number) => void;
}) {
  return (
    <input
      type="number"
      min={1}
      aria-label={label}
      value={Number.isFinite(value) ? value : ""}
      onChange={(event) => onChange(event.target.valueAsNumber)}
      style={s.input}
    />
  );
}

function ExpectationRow({
  index,
  row,
  files,
  warning,
  reasons,
  selected,
  onChange,
  onRemove,
  onSelect,
}: {
  index: number;
  row: EvalExpectation;
  files: readonly string[];
  warning: RowWarning | null;
  reasons: readonly string[];
  selected: boolean;
  onChange: (patch: Partial<EvalExpectation>) => void;
  onRemove: () => void;
  onSelect: () => void;
}) {
  const t = useTranslations("eval.caseEditor");
  const n = index + 1;
  // A drafted file that is not in the diff stays selectable, marked, until the user picks another.
  const fileOptions = files.includes(row.file) ? files : [...files, row.file];
  const fileLabel = (file: string) => {
    if (files.includes(file)) return file;
    return file === "" ? t("row.noFile") : t("row.fileNotInDiff", { file });
  };
  const display = [row.severity, row.category, row.title].filter(Boolean).join(" · ");

  function handleRemove(event: React.MouseEvent) {
    // The click must not also select the row that is being removed.
    event.stopPropagation();
    onRemove();
  }

  return (
    <div
      role="group"
      aria-label={t("row.group", { row: n })}
      aria-current={selected ? "true" : undefined}
      onClick={onSelect}
      onFocus={onSelect}
      style={s.row(selected)}
    >
      <div style={s.rowControls}>
        <select
          aria-label={t("row.kind", { row: n })}
          value={row.kind}
          onChange={(event) => onChange({ kind: event.target.value as EvalExpectation["kind"] })}
          style={s.input}
        >
          {KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {kind}
            </option>
          ))}
        </select>
        <select
          aria-label={t("row.file", { row: n })}
          value={row.file}
          onChange={(event) => onChange({ file: event.target.value })}
          style={s.input}
        >
          {fileOptions.map((file) => (
            <option key={file} value={file}>
              {fileLabel(file)}
            </option>
          ))}
        </select>
        <LineInput
          label={t("row.start", { row: n })}
          value={row.start_line}
          onChange={(line) => onChange({ start_line: line })}
        />
        <LineInput
          label={t("row.end", { row: n })}
          value={row.end_line}
          onChange={(line) => onChange({ end_line: line })}
        />
        <Button
          kind="ghost"
          size="sm"
          icon="Trash"
          type="button"
          aria-label={t("row.remove", { row: n })}
          onClick={handleRemove}
        />
      </div>
      {display && <span style={s.rowMeta}>{display}</span>}
      {warning && (
        <p style={s.warning}>
          {t(`warnings.${warning.code}`, {
            file: warning.file || t("row.noFile"),
            lines: formatLines(warning.start, warning.end),
          })}
        </p>
      )}
      {reasons.map((reason, i) => (
        <p key={i} style={s.error}>
          {reason}
        </p>
      ))}
    </div>
  );
}
