"use client";

import React from "react";
import { useTranslations } from "next-intl";
import type { EvalExpectation } from "@devdigest/shared/contracts/eval";
import { CaseDiffView } from "./CaseDiffView";
import { diffNotice, type DiffRow, type DiffStatus } from "./helpers";
import { s } from "./styles";

/** The Diff input with its message (AC-8, AC-11) and, once the diff parses, the diff view that
    highlights the selected expectation (AC-16). */
export function DiffInput({
  value,
  status,
  rows,
  diffUnavailable,
  selected,
  onChange,
}: {
  value: string;
  status: DiffStatus;
  rows: readonly DiffRow[];
  diffUnavailable: boolean;
  selected: EvalExpectation | null;
  onChange: (value: string) => void;
}) {
  const t = useTranslations("eval.caseEditor");
  const id = React.useId();
  const notice = diffNotice(status, diffUnavailable);
  const noticeStyle = notice === "diffEmpty" ? s.hint : s.error;
  return (
    <div style={s.field}>
      <label htmlFor={id} style={s.label}>
        {t("diffLabel")}
      </label>
      <textarea
        id={id}
        rows={10}
        spellCheck={false}
        value={value}
        placeholder={t("diffPlaceholder")}
        onChange={(event) => onChange(event.target.value)}
        style={s.code}
      />
      {notice && <p style={noticeStyle}>{t(notice)}</p>}
      {status === "ok" && <CaseDiffView rows={rows} selected={selected} />}
    </div>
  );
}
