"use client";

import { useTranslations } from "next-intl";
import type { CiCollectResult } from "@devdigest/shared";
import { s } from "./styles";

/** Repositories whose results could not be collected, each with its reason (AC-45). The reasons
    are plain text from the API. Shared by the CI Runs page and the agent CI tab. */
export function CollectionErrors({ errors }: { errors: CiCollectResult["errors"] }) {
  const t = useTranslations("ci.runs");
  if (errors.length === 0) return null;
  return (
    <div role="alert" style={s.errors}>
      <div style={s.errorsTitle}>{t("collectionErrorsTitle")}</div>
      <ul style={s.errorsList}>
        {errors.map((e) => (
          <li key={`${e.repo}:${e.reason}`}>
            <span style={s.errorRepo}>{e.repo}</span>
            <span style={s.errorReason}>{e.reason}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
