"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { s } from "./styles";

/** The pull request title and description a case sends to the agent (AC-10). */
export function PrMetaFields({
  title,
  description,
  onChange,
}: {
  title: string;
  description: string;
  onChange: (patch: { pr_title?: string; pr_description?: string }) => void;
}) {
  const t = useTranslations("eval.caseEditor");
  const titleId = React.useId();
  const descriptionId = React.useId();
  return (
    <>
      <div style={s.field}>
        <label htmlFor={titleId} style={s.label}>
          {t("prTitleLabel")}
        </label>
        <input
          id={titleId}
          value={title}
          placeholder={t("prTitlePlaceholder")}
          onChange={(event) => onChange({ pr_title: event.target.value })}
          style={s.input}
        />
      </div>
      <div style={s.field}>
        <label htmlFor={descriptionId} style={s.label}>
          {t("prDescriptionLabel")}
        </label>
        <textarea
          id={descriptionId}
          rows={8}
          value={description}
          placeholder={t("prDescriptionPlaceholder")}
          onChange={(event) => onChange({ pr_description: event.target.value })}
          style={s.textarea}
        />
      </div>
    </>
  );
}
