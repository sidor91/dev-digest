"use client";

import { useTranslations } from "next-intl";
import type { EvalRunEstimate } from "@devdigest/shared/contracts/eval";
import { Button, Modal } from "@devdigest/ui";
import { estimateCost } from "./helpers";
import { s } from "./styles";

export interface RunEvalsConfirmProps {
  /** The dialog title; "Run evals?" when omitted. */
  title?: string;
  trials: number;
  /** The server's estimate for `trials`; undefined while it loads or when it failed. */
  estimate: EvalRunEstimate | undefined;
  estimateFailed: boolean;
  /** True while the run request is on its way. */
  starting: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

/** The confirmation before any eval run starts (EP AC-22): the chosen trial count, the number of
    reviews and the estimated cost, "Estimate unavailable", or a total marked "partial". It only
    shows what it is given, so the Evals tab ("Run evals") and the dashboards ("Run eval", "Run all
    agents") pass their own estimate and start request. */
export function RunEvalsConfirm({
  title,
  trials,
  estimate,
  estimateFailed,
  starting,
  onConfirm,
  onClose,
}: RunEvalsConfirmProps) {
  const t = useTranslations("eval.runConfirm");
  const estimating = estimate === undefined && !estimateFailed;

  return (
    <Modal
      width={440}
      title={title ?? t("title")}
      onClose={onClose}
      footer={
        <div style={s.footer}>
          <Button type="button" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button
            type="button"
            kind="primary"
            loading={starting}
            disabled={estimating}
            onClick={onConfirm}
          >
            {t("confirm")}
          </Button>
        </div>
      }
    >
      <dl style={s.facts}>
        <dt style={s.factLabel}>{t("trials")}</dt>
        <dd style={s.factValue}>{trials}</dd>
        <dt style={s.factLabel}>{t("reviews")}</dt>
        <dd style={s.factValue}>{estimate ? estimate.reviews : "—"}</dd>
        <dt style={s.factLabel}>{t("cost")}</dt>
        <dd style={s.factValue}>
          <CostText estimate={estimate} estimating={estimating} />
        </dd>
      </dl>
    </Modal>
  );
}

function CostText({
  estimate,
  estimating,
}: {
  estimate: EvalRunEstimate | undefined;
  estimating: boolean;
}) {
  const t = useTranslations("eval.runConfirm");
  if (estimating) return <>{t("estimating")}</>;
  const cost = estimate ? estimateCost(estimate) : ({ kind: "unavailable" } as const);
  if (cost.kind === "unavailable") return <>{t("unavailable")}</>;
  return <>{cost.partial ? t("partial", { cost: cost.text }) : cost.text}</>;
}
