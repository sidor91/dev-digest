/* SpecsRead — the Configuration card's "Specs read" value. Traces with
   per-document records list included documents with their tokens and skipped
   ones with their status; older traces keep the plain path list. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import type { RunTrace } from "@devdigest/shared";
import { s } from "../../styles";

export function SpecsRead({ trace }: { trace: RunTrace }) {
  const t = useTranslations("runs");
  const items = trace.project_context
    ? trace.project_context.documents.map((doc) =>
        doc.status === "read"
          ? t("trace.config.specTokens", { path: doc.path, count: doc.tokens ?? 0 })
          : t("trace.config.specSkipped", { path: doc.path, status: doc.status }),
      )
    : trace.specs_read;
  return (
    <div style={s.specsWrap}>
      {items.length === 0 ? (
        <span style={s.specsNone}>{t("trace.config.none")}</span>
      ) : (
        items.map((item, i) => (
          <span key={i} className="mono" style={s.spec}>
            {item}
          </span>
        ))
      )}
    </div>
  );
}
