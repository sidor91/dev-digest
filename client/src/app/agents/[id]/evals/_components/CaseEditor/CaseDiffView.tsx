"use client";

import React from "react";
import { useTranslations } from "next-intl";
import type { EvalExpectation } from "@devdigest/shared/contracts/eval";
import { isLineHighlighted, type DiffRow } from "./helpers";
import { s } from "./styles";

const MARKER: Record<DiffRow["kind"], string> = {
  add: "+",
  del: "-",
  ctx: " ",
  hunk: "",
  meta: "",
};

/** The pasted diff with new-side line numbers; the selected expectation's file and lines are
    highlighted (AC-16). Diff text is shown as plain text (EP Untrusted inputs). */
export function CaseDiffView({
  rows,
  selected,
}: {
  rows: readonly DiffRow[];
  selected: EvalExpectation | null;
}) {
  const t = useTranslations("eval.caseEditor");
  const list = React.useRef<HTMLOListElement>(null);

  // Bring the first highlighted line into view when the selection changes.
  React.useEffect(() => {
    const first = list.current?.querySelector('[aria-current="true"]');
    first?.scrollIntoView?.({ block: "nearest" });
  }, [selected]);

  return (
    <ol ref={list} aria-label={t("diffView")} style={s.diffView}>
      {rows.map((row, index) => {
        const highlighted = isLineHighlighted(row, selected);
        return (
          <li
            key={index}
            aria-current={highlighted ? "true" : undefined}
            style={s.diffLine(row.kind, highlighted)}
          >
            <span style={s.lineNo}>{row.newLine ?? ""}</span>
            <span>
              {MARKER[row.kind]}
              {row.text}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
