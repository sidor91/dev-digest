import { Badge } from "@devdigest/ui";
import type { SkillType } from "@devdigest/shared";
import { useFormatter, useTranslations } from "next-intl";

export const skillTypeColors = {
  rubric: "var(--accent-text)",
  convention: "var(--ok)",
  security: "var(--crit)",
  custom: "var(--text-secondary)",
} satisfies Record<SkillType, string>;

export function SkillTypeBadge({ type }: { type: SkillType }) {
  const t = useTranslations("skills.type");
  return (
    <Badge dot color={skillTypeColors[type]} style={{ color: "var(--text-secondary)" }}>
      {t(type)}
    </Badge>
  );
}

export function useSkillRates() {
  const format = useFormatter();
  const t = useTranslations("skills");
  return (count: number, total: number) =>
    total > 0
      ? format.number(count / total, { style: "percent", maximumFractionDigits: 1 })
      : t("stats.noRate");
}
