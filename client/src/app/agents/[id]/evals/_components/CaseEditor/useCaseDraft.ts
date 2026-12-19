"use client";

import React from "react";
import type { EvalExpectation } from "@devdigest/shared/contracts/eval";
import {
  caseFormOf,
  diffCoverage,
  diffFilePaths,
  diffStatus,
  newExpectation,
  parseCaseDiff,
  rowWarning,
  type CaseContent,
  type CaseForm,
  type CaseIssues,
} from "./helpers";

/**
 * The editor's local draft: the form, the selected expectation row, the Input tab, and the
 * server's reasons for the last refused request. Every edit drops those reasons, because they
 * described the content that was sent. Diff-derived values (files, hunk warnings) follow the form.
 */
export function useCaseDraft(initial: CaseContent) {
  const [form, setForm] = React.useState<CaseForm>(() => caseFormOf(initial));
  const [tab, setTab] = React.useState("diff");
  const [selected, setSelected] = React.useState<number | null>(null);
  const [issues, setIssues] = React.useState<CaseIssues | null>(null);

  const diff = React.useMemo(() => parseCaseDiff(form.input_diff), [form.input_diff]);
  const files = React.useMemo(() => diffFilePaths(diff), [diff]);
  const coverage = React.useMemo(() => diffCoverage(diff), [diff]);
  const warnings = form.expectations.map((row) => rowWarning(row, coverage));
  const selectedRow = selected === null ? null : (form.expectations[selected] ?? null);

  function change(patch: Partial<CaseForm>) {
    setForm((current) => ({ ...current, ...patch }));
    setIssues(null);
  }

  function changeRow(index: number, patch: Partial<EvalExpectation>) {
    change({
      expectations: form.expectations.map((row, i) => (i === index ? { ...row, ...patch } : row)),
    });
  }

  function addRow() {
    change({ expectations: [...form.expectations, newExpectation(diff)] });
    setSelected(form.expectations.length);
  }

  function removeRow(index: number) {
    change({ expectations: form.expectations.filter((_, i) => i !== index) });
    setSelected(null);
  }

  /** AC-16: a selected row is highlighted in the diff view, so the Diff tab is shown. */
  function selectRow(index: number) {
    setSelected(index);
    setTab("diff");
  }

  return {
    form,
    tab,
    setTab,
    selected,
    selectedRow,
    issues,
    setIssues,
    diff,
    status: diffStatus(form.input_diff, diff),
    files,
    warnings,
    change,
    changeRow,
    addRow,
    removeRow,
    selectRow,
  };
}
