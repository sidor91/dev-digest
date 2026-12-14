"use client";

import React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Tabs, Toggle } from "@devdigest/ui";
import type {
  EvalCaseDraftWarning,
  EvalCaseListItem,
  EvalCaseResult,
} from "@devdigest/shared/contracts/eval";
import {
  useCreateEvalCase,
  useTrialEvalCaseContent,
  useUpdateEvalCase,
} from "../../../../../../lib/hooks/evals";
import { DiffInput } from "./DiffInput";
import { ExpectationList } from "./ExpectationList";
import { PrMetaFields } from "./PrMetaFields";
import { TrialResult } from "./TrialResult";
import { EditorFooter } from "./EditorFooter";
import {
  caseInputOf,
  caseIssuesFromError,
  editorBlockers,
  expectationsJson,
  type CaseContent,
} from "./helpers";
import { useCaseDraft } from "./useCaseDraft";
import { s } from "./styles";

const enc = encodeURIComponent;
const NO_ROW_REASONS: ReadonlyMap<number, never[]> = new Map();

export interface CaseEditorProps {
  /** The agent the case belongs to; for a draft, the agent that produced the finding (AC-5). */
  agentId: string;
  /** Set for a saved case: Save replaces it (AC-18). */
  caseId?: string;
  initial: CaseContent;
  /** The draft's warnings; `diff_unavailable` asks for a pasted diff (AC-8). */
  draftWarnings?: readonly EvalCaseDraftWarning[];
  /** Cases already made from the draft's finding (AC-9). */
  existingCases?: readonly { id: string; name: string }[];
  /** A saved case's result in the latest stored run. */
  storedResult?: EvalCaseListItem["latest_result"];
}

/**
 * The eval case editor (EP AC-10..AC-20). It edits a local draft and stores nothing until Save
 * (AC-4); Cancel and a successful Save return to the agent's Evals tab. Run case runs the current
 * content once without storing it (AC-20). User and PR text is rendered as plain text.
 */
export function CaseEditor({
  agentId,
  caseId,
  initial,
  draftWarnings = [],
  existingCases = [],
  storedResult,
}: CaseEditorProps) {
  const t = useTranslations("eval.caseEditor");
  const router = useRouter();
  const create = useCreateEvalCase(agentId);
  const update = useUpdateEvalCase();
  const trial = useTrialEvalCaseContent(agentId);
  const draft = useCaseDraft(initial);
  const { form, issues, change } = draft;
  // `isPending` reaches the buttons a tick late; this stops a double click from sending twice.
  const sending = React.useRef(false);

  const saving = create.isPending || update.isPending;
  const busy = saving || trial.isPending;
  const blockers = editorBlockers({
    name: form.name,
    diff: draft.status,
    warnings: draft.warnings,
    busy,
  });
  const exitHref = `/agents/${enc(agentId)}?tab=evals`;
  const title = caseId ? t("titleEdit", { name: initial.name }) : t("titleNew");

  function showRejection(error: unknown) {
    draft.setIssues(caseIssuesFromError(error));
  }

  function handleSave() {
    if (!blockers.canSave || sending.current) return;
    sending.current = true;
    const input = caseInputOf(form);
    const callbacks = {
      onSuccess: () => router.push(exitHref),
      onError: showRejection,
      onSettled: () => {
        sending.current = false;
      },
    };
    if (caseId) update.mutate({ id: caseId, input }, callbacks);
    else create.mutate(input, callbacks);
  }

  function handleRun() {
    if (!blockers.canRun || sending.current) return;
    sending.current = true;
    trial.mutate(caseInputOf(form), {
      onError: showRejection,
      onSettled: () => {
        sending.current = false;
      },
    });
  }

  return (
    <div style={s.page}>
      <header style={s.header}>
        <h2 style={s.title} title={title}>
          {title}
        </h2>
        <p style={s.subtitle}>{t("subtitle")}</p>
      </header>

      {existingCases.length > 0 && <ExistingCases agentId={agentId} cases={existingCases} />}

      <div style={s.columns}>
        <div style={s.column}>
          <NameField
            value={form.name}
            taken={issues?.nameTaken ?? false}
            onChange={(name) => change({ name })}
          />
          <InputTabs value={draft.tab} onChange={draft.setTab} />
          {draft.tab === "diff" ? (
            <DiffInput
              value={form.input_diff}
              status={draft.status}
              rows={draft.diff.rows}
              diffUnavailable={draftWarnings.includes("diff_unavailable")}
              selected={draft.selectedRow}
              onChange={(input_diff) => change({ input_diff })}
            />
          ) : (
            <PrMetaFields
              title={form.pr_title}
              description={form.pr_description}
              onChange={change}
            />
          )}
        </div>

        <div style={s.column}>
          <ExpectationList
            rows={form.expectations}
            files={draft.files}
            warnings={draft.warnings}
            reasons={issues?.rows ?? NO_ROW_REASONS}
            selected={draft.selected}
            onChange={draft.changeRow}
            onAdd={draft.addRow}
            onRemove={draft.removeRow}
            onSelect={draft.selectRow}
          />
          <div style={s.switchRow}>
            <Toggle
              on={form.expect_no_findings}
              label={t("expectNoFindings")}
              onChange={(expect_no_findings) => change({ expect_no_findings })}
            />
            <span>{t("expectNoFindings")}</span>
            <span style={s.hint}>{t("expectNoFindingsHint")}</span>
          </div>
          <NotesField value={form.notes} onChange={(notes) => change({ notes })} />
          <div style={s.field}>
            <span style={s.label}>{t("jsonLabel")}</span>
            <pre aria-label={t("jsonLabel")} style={s.json}>
              {expectationsJson(form)}
            </pre>
          </div>
          <LastRun trial={trial.data} storedResult={storedResult} />
        </div>
      </div>

      <EditorFooter
        reasons={issues?.form ?? []}
        canRun={blockers.canRun}
        canSave={blockers.canSave}
        running={trial.isPending}
        saving={saving}
        onCancel={() => router.push(exitHref)}
        onRun={handleRun}
        onSave={handleSave}
      />
    </div>
  );
}

function InputTabs({ value, onChange }: { value: string; onChange: (tab: string) => void }) {
  const t = useTranslations("eval.caseEditor");
  return (
    <div style={s.field}>
      <span style={s.label}>{t("inputLabel")}</span>
      <Tabs
        tabs={[
          { key: "diff", label: t("tabs.diff") },
          { key: "prMeta", label: t("tabs.prMeta") },
        ]}
        value={value}
        onChange={onChange}
        pad="0"
      />
    </div>
  );
}

/** The latest trial run of this session (AC-20), or else the saved case's result in the latest
    stored run. */
function LastRun({
  trial,
  storedResult,
}: {
  trial: EvalCaseResult | undefined;
  storedResult: EvalCaseListItem["latest_result"] | undefined;
}) {
  const t = useTranslations("eval.caseEditor");
  if (trial) return <TrialResult result={trial} />;
  if (!storedResult) return null;
  return <p style={s.hint}>{`${t("stored.label")}: ${t(`stored.${storedResult}`)}`}</p>;
}

function NameField({
  value,
  taken,
  onChange,
}: {
  value: string;
  taken: boolean;
  onChange: (value: string) => void;
}) {
  const t = useTranslations("eval.caseEditor");
  const id = React.useId();
  return (
    <div style={s.field}>
      <label htmlFor={id} style={s.label}>
        {t("nameLabel")}
      </label>
      <input
        id={id}
        value={value}
        maxLength={120}
        placeholder={t("namePlaceholder")}
        aria-invalid={taken || undefined}
        onChange={(event) => onChange(event.target.value)}
        style={s.input}
      />
      {taken && <p style={s.error}>{t("nameTaken")}</p>}
    </div>
  );
}

function NotesField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const t = useTranslations("eval.caseEditor");
  const id = React.useId();
  return (
    <div style={s.field}>
      <label htmlFor={id} style={s.label}>
        {t("notesLabel")}
      </label>
      <textarea
        id={id}
        rows={3}
        value={value}
        placeholder={t("notesPlaceholder")}
        onChange={(event) => onChange(event.target.value)}
        style={s.textarea}
      />
    </div>
  );
}

/** AC-9: the cases already made from this finding; saving another one is still allowed. */
function ExistingCases({
  agentId,
  cases,
}: {
  agentId: string;
  cases: readonly { id: string; name: string }[];
}) {
  const t = useTranslations("eval.caseEditor");
  return (
    <div role="note" style={s.note}>
      <span>{t("alreadyExists")}</span>
      <ul style={s.links}>
        {cases.map((item) => (
          <li key={item.id}>
            <Link href={`/agents/${enc(agentId)}/evals/${enc(item.id)}`}>{item.name}</Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
