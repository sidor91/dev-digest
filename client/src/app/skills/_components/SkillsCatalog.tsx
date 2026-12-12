"use client";

import { useId, useState } from "react";
import { useTranslations } from "next-intl";
import {
  Button,
  Dropdown,
  EmptyState,
  ErrorState,
  Icon,
  Skeleton,
  TextInput,
  Toggle,
} from "@devdigest/ui";
import type { Skill, SkillSummary } from "@devdigest/shared";
import { useSkills, useSkillSummaries, useUpdateSkill } from "@/lib/hooks/skills";
import { CreateSkill } from "./CreateSkill";
import { SkillEditor } from "./SkillEditor";
import { skillTypeColors, SkillTypeBadge, useSkillRates } from "./skillPresentation";
import styles from "./skills.module.css";

function SkillCard({
  skill,
  active,
  summary,
  onSelect,
  onToggle,
  busy,
}: {
  skill: Skill;
  active: boolean;
  summary?: SkillSummary;
  onSelect: () => void;
  onToggle: (enabled: boolean) => void;
  busy: boolean;
}) {
  const t = useTranslations("skills");
  const percentage = useSkillRates();
  const labelId = useId();
  const pullRate = percentage(summary?.runs_30d ?? 0, summary?.workspace_runs_30d ?? 0);
  const acceptRate = percentage(summary?.accepted_30d ?? 0, summary?.decided_30d ?? 0);
  return (
    <li className={styles.card} data-active={active}>
      <button
        type="button"
        aria-pressed={active}
        aria-labelledby={labelId}
        aria-describedby={`${labelId}-description ${labelId}-meta ${labelId}-summary`}
        className={styles.select}
        onClick={onSelect}
      >
        <span className={styles.cardHeading}>
          <span className={styles.skillIcon} style={{ color: skillTypeColors[skill.type] }}>
            <Icon.Sparkles size={14} aria-hidden />
          </span>
          <span id={labelId} className={styles.skillName}>
            {skill.name}
          </span>
        </span>
        <span id={`${labelId}-description`} className={styles.cardDescription}>
          {skill.description}
        </span>
        <span className={styles.cardMeta} id={`${labelId}-meta`}>
          <SkillTypeBadge type={skill.type} />
          <span>{t(`source.${skill.source}`)}</span>
        </span>
        <span className={styles.cardSummary} id={`${labelId}-summary`}>
          <span>
            {summary ? t("page.agents", { count: summary.used_by }) : t("page.agentsUnavailable")}
          </span>
          <span>{t("page.pullRate", { rate: pullRate })}</span>
          <span>{t("page.acceptRate", { rate: acceptRate })}</span>
        </span>
      </button>
      <Toggle
        label={t("page.toggle", { name: skill.name })}
        on={skill.enabled}
        onChange={onToggle}
        disabled={busy}
      />
    </li>
  );
}

export function SkillsCatalog({
  selectedId,
  onSelect,
}: {
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const t = useTranslations("skills");
  const [filter, setFilter] = useState("");
  const [createMode, setCreateMode] = useState<"manual" | "imported_file">();
  const skills = useSkills();
  const toggle = useUpdateSkill();
  const catalog = skills.data ?? [];
  const summaries = useSkillSummaries(catalog.length > 0);
  const byId = new Map(summaries.data?.map((summary) => [summary.id, summary]));
  const selected = catalog.find((skill) => skill.id === selectedId);
  const editorOpen = !!(createMode || selected);
  const query = filter.trim().toLowerCase();
  const matches = catalog.filter((skill) =>
    [skill.name, skill.description, skill.type].some((text) => text.toLowerCase().includes(query)),
  );

  return (
    <div className={editorOpen ? styles.layout : styles.catalog}>
      <section className={editorOpen ? styles.sidebar : undefined} aria-label={t("page.heading")}>
        <div className={styles.heading}>
          <h1>{t("page.heading")}</h1>
          <div className={styles.search}>
            <TextInput
              type="search"
              aria-label={t("page.search")}
              placeholder={t("page.search")}
              value={filter}
              onChange={setFilter}
              suffix={<Icon.Search size={15} aria-hidden />}
            />
          </div>
          <Dropdown
            align="right"
            trigger={
              <Button kind="primary" size="sm" icon="Plus">
                {t("page.addSkill")}
              </Button>
            }
            items={[
              { label: t("page.create"), icon: "Edit", onClick: () => setCreateMode("manual") },
              {
                label: t("page.import"),
                icon: "Upload",
                onClick: () => setCreateMode("imported_file"),
              },
            ]}
          />
        </div>
        {skills.isPending && (
          <div className={styles.loading} role="status" aria-label={t("loading")}>
            <Skeleton height={80} />
          </div>
        )}
        {skills.isError && !skills.data && (
          <ErrorState
            title={t("page.loadError")}
            body={skills.error.message}
            onRetry={() => skills.refetch()}
          />
        )}
        {toggle.isError && (
          <p className={styles.error} role="alert">
            {toggle.error.message}
          </p>
        )}
        {skills.isSuccess && catalog.length > 0 && matches.length === 0 && (
          <p className={styles.muted}>{t("page.noMatch")}</p>
        )}
        {skills.isSuccess && catalog.length === 0 && !createMode && (
          <EmptyState icon="Sparkles" title={t("page.empty")} />
        )}
        <ul className={styles.list}>
          {matches.map((skill) => (
            <SkillCard
              key={skill.id}
              skill={skill}
              active={!createMode && skill.id === selected?.id}
              summary={byId.get(skill.id)}
              onSelect={() => {
                setCreateMode(undefined);
                onSelect(skill.id);
              }}
              onToggle={(enabled) => toggle.mutate({ id: skill.id, patch: { enabled } })}
              busy={toggle.isPending}
            />
          ))}
        </ul>
      </section>
      {editorOpen && (
        <section className={styles.main} aria-label={t("page.editor")}>
          {createMode ? (
            <CreateSkill
              key={createMode}
              source={createMode}
              onCancel={() => setCreateMode(undefined)}
              onCreated={(id) => {
                setCreateMode(undefined);
                onSelect(id);
              }}
            />
          ) : (
            selected && <SkillEditor key={selected.id} skill={selected} />
          )}
        </section>
      )}
    </div>
  );
}
