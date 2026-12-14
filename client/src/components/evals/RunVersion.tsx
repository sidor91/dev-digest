"use client";

import { useTranslations } from "next-intl";
import type { EvalRun } from "@devdigest/shared/contracts/eval";
import { versionLabel } from "./helpers";

/** A run's agent version; `v7*` carries the explanation of the asterisk on hover (EP AC-47). */
export function RunVersion({
  run,
}: {
  run: Pick<EvalRun, "config" | "skills_changed_since_same_version">;
}) {
  const t = useTranslations("eval.runs");
  const explanation = run.skills_changed_since_same_version
    ? t("skillsChanged", { version: run.config.agent_version })
    : undefined;
  return <span title={explanation}>{versionLabel(run)}</span>;
}
