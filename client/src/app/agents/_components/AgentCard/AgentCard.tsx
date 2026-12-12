"use client";

import { useId } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Icon, Badge, Toggle } from "@devdigest/ui";
import type { AgentListItem } from "@devdigest/shared";
import { useDeleteAgent } from "../../../../lib/hooks/agents";
import { modelColor } from "./helpers";
import { s } from "./styles";

export function AgentCard({
  ag,
  active,
  onClick,
  onToggle,
}: {
  ag: AgentListItem;
  active?: boolean;
  onClick?: () => void;
  onToggle?: (enabled: boolean) => void;
}) {
  const t = useTranslations("agents");
  const format = useFormatter();
  const del = useDeleteAgent();
  const nameId = useId();
  const color = modelColor(ag.model);
  const stats = ag.stats_7d;

  return (
    <article style={s.card(!!active, ag.enabled)}>
      {onClick && (
        <button
          type="button"
          aria-labelledby={nameId}
          aria-current={active ? true : undefined}
          onClick={onClick}
          style={s.open}
        />
      )}
      <div style={s.headerRow}>
        <div style={s.iconBox}>
          <Icon.Cpu size={15} aria-hidden />
        </div>
        <span id={nameId} title={ag.name} style={s.name}>
          {ag.name}
        </span>
        {onToggle && (
          <div style={s.control}>
            <Toggle
              label={t("card.toggle", { name: ag.name })}
              on={ag.enabled}
              onChange={onToggle}
              size={14}
            />
          </div>
        )}
        <button
          type="button"
          onClick={() => {
            if (window.confirm(t("card.deleteConfirm", { name: ag.name }))) del.mutate(ag.id);
          }}
          disabled={del.isPending}
          title={t("card.delete")}
          aria-label={t("card.delete")}
          style={{
            ...s.control,
            background: "none",
            border: "none",
            cursor: del.isPending ? "not-allowed" : "pointer",
            color: "var(--text-muted)",
            display: "inline-flex",
            padding: 4,
          }}
        >
          <Icon.Trash
            size={14}
            aria-hidden
            style={del.isPending ? { animation: "ddspin 1s linear infinite" } : undefined}
          />
        </button>
      </div>
      <div style={s.description}>{ag.description || t("card.noDescription")}</div>
      <div style={s.metaRow}>
        <span className="mono" style={s.modelChip(color)}>
          {ag.model}
        </span>
        {ag.enabled_skill_count != null && (
          <Badge color="var(--text-secondary)" icon="Sparkles">
            {t("card.skillCount", { count: ag.enabled_skill_count })}
          </Badge>
        )}
      </div>
      {stats && (
        <div role="group" aria-label={t("card.stats")} title={t("card.stats")} style={s.stats}>
          <span className="tnum">{t("card.runs", { count: stats.runs })}</span>
          {stats.accept_rate !== null && (
            <span
              className="tnum"
              style={{ color: stats.accept_rate >= 0.6 ? "var(--ok)" : "var(--warn)" }}
            >
              {t("card.acceptance", {
                rate: format.number(stats.accept_rate, { style: "percent" }),
              })}
            </span>
          )}
          {stats.avg_cost_usd !== null && (
            <span className="mono tnum">
              {t("card.avgCost", {
                cost: format.number(stats.avg_cost_usd, {
                  style: "currency",
                  currency: "USD",
                  maximumFractionDigits: 4,
                }),
              })}
            </span>
          )}
        </div>
      )}
    </article>
  );
}
