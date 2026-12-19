"use client";

import { useTranslations } from "next-intl";
import type { EvalDashboardAlert } from "@devdigest/shared/contracts/eval";
import { Icon } from "@devdigest/ui";
import { bannerView } from "./helpers";
import { s } from "./styles";

/** AC-62: a drop banner that names only each dropped metric, its drop in points and the agent
    version; AC-63: the failure reason of a failed latest run, as plain text. */
export function DashboardBanner({ alert }: { alert: EvalDashboardAlert | null }) {
  const t = useTranslations("eval.agentDashboard");
  const view = bannerView(alert);
  if (!view) return null;

  const tone = view.kind === "failed" ? "crit" : "warn";
  const text =
    view.kind === "failed"
      ? t("banner.failed", { reason: view.reason })
      : t("banner.drop", {
          version: view.version,
          drops: view.drops
            .map((drop) =>
              t("banner.dropItem", { metric: t(`metrics.${drop.metric}`), points: drop.points }),
            )
            .join(", "),
        });
  return (
    <div role="alert" style={s.banner(tone)}>
      <Icon.AlertTriangle size={16} style={s.bannerIcon(tone)} aria-hidden />
      <span>{text}</span>
    </div>
  );
}
