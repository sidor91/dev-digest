"use client";

import { useTranslations } from "next-intl";
import type { EvalRunAllResponse } from "@devdigest/shared/contracts/eval";
import { Button } from "@devdigest/ui";
import { s } from "./styles";

/** EP AC-60: what "Run all agents" started, and each skipped agent with its reason: disabled, no
    cases, or already running. Agent names are plain text. */
export function RunAllReport({
  result,
  onDismiss,
}: {
  result: EvalRunAllResponse;
  onDismiss: () => void;
}) {
  const t = useTranslations("eval.runAll");
  return (
    <section aria-label={t("reportRegion")} style={s.report}>
      <div style={s.reportHeader}>
        <strong style={{ flex: 1 }}>{t("started", { count: result.started.length })}</strong>
        <Button type="button" size="sm" onClick={onDismiss}>
          {t("dismiss")}
        </Button>
      </div>
      {result.skipped.length > 0 && (
        <>
          <span>{t("skippedHeading")}</span>
          <ul style={s.reportList}>
            {result.skipped.map((agent) => (
              <li key={agent.agent_id}>
                {t("skipped", { name: agent.agent_name, reason: t(`reasons.${agent.reason}`) })}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
