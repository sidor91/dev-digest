import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { Badge, Donut, ErrorState, Skeleton } from "@devdigest/ui";
import type { Skill } from "@devdigest/shared";
import { useSkillStats } from "@/lib/hooks/skills";
import { useSkillRates } from "./skillPresentation";
import styles from "./skills.module.css";

const categoryColors = [
  "var(--crit)",
  "var(--warn)",
  "var(--accent)",
  "var(--info)",
  "var(--ok)",
  "var(--sugg)",
];

export function SkillStatsPanel({ skill }: { skill: Skill }) {
  const t = useTranslations("skills");
  const format = useFormatter();
  const stats = useSkillStats(skill.id);
  const percentage = useSkillRates();

  if (stats.isPending)
    return (
      <div className={styles.content} role="status" aria-label={t("loading")}>
        <Skeleton height={100} />
      </div>
    );
  if (stats.isError) {
    return (
      <ErrorState
        title={t("stats.loadError")}
        body={stats.error.message}
        onRetry={() => stats.refetch()}
      />
    );
  }

  const data = stats.data;

  return (
    <div className={styles.content}>
      <h3>{t("stats.window")}</h3>
      <dl className={styles.statsGrid}>
        <div>
          <dt>{t("stats.usedBy")}</dt>
          <dd>{format.number(data.used_by)}</dd>
        </div>
        <div>
          <dt>{t("stats.usage")}</dt>
          <dd>
            {percentage(data.runs_30d, data.workspace_runs_30d)}
            <small>
              {t("stats.usageNote", { used: data.runs_30d, total: data.workspace_runs_30d })}
            </small>
          </dd>
        </div>
        <div>
          <dt>{t("stats.acceptance")}</dt>
          <dd>
            {percentage(data.accepted_30d, data.decided_30d)}
            <small>
              {t("stats.acceptanceNote", {
                accepted: data.accepted_30d,
                decided: data.decided_30d,
              })}
            </small>
          </dd>
        </div>
        <div>
          <dt>{t("stats.findingCount")}</dt>
          <dd>{format.number(data.findings_30d)}</dd>
        </div>
      </dl>
      {data.runs_30d === 0 && <p className={styles.muted}>{t("stats.noRuns")}</p>}
      <div className={styles.statsDetails}>
        <section>
          <h3>{t("stats.agents")}</h3>
          {data.agents.length ? (
            <ul className={styles.statsList}>
              {data.agents.map((agent) => (
                <li key={agent.id}>
                  <Link href={`/agents/${agent.id}?tab=skills`}>{agent.name}</Link>
                  <Badge icon={skill.enabled && agent.enabled ? "Check" : undefined}>
                    {t(
                      agent.enabled
                        ? skill.enabled
                          ? "stats.enabled"
                          : "detail.paused"
                        : "stats.disabled",
                    )}
                  </Badge>
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.muted}>{t("stats.noAgents")}</p>
          )}
        </section>
        <section>
          <h3>{t("stats.categories")}</h3>
          {data.categories.length ? (
            <Donut
              size={120}
              segments={data.categories.map(({ category, count }, index) => ({
                label: category,
                value: count,
                color: categoryColors[index % categoryColors.length] ?? "var(--accent)",
              }))}
              formatValue={(value) => format.number(value)}
            />
          ) : (
            <p className={styles.muted}>{t("stats.noCategories")}</p>
          )}
        </section>
      </div>
    </div>
  );
}
