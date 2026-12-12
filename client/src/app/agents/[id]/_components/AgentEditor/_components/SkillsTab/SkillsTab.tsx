import { useState } from "react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { Badge, Button, ErrorState, Icon, Skeleton, TextInput } from "@devdigest/ui";
import { useAgentSkills, useSaveAgentSkills, type AgentSkillSetting } from "@/lib/hooks/agents";
import { useSkills } from "@/lib/hooks/skills";
import styles from "./skills-tab.module.css";

const dragType = "application/x-devdigest-skill";

function MissingSkillLinks({
  count,
  refreshing,
  onRefresh,
}: {
  count: number;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const t = useTranslations("agents.skills");
  return (
    <div className={styles.toolbar}>
      <p role="status" className={styles.hint}>
        {t("missingLinks", { count })}
      </p>
      <Button type="button" size="sm" loading={refreshing} onClick={onRefresh}>
        {t("refresh")}
      </Button>
    </div>
  );
}

export function SkillsTab({ agentId }: { agentId: string }) {
  const t = useTranslations("agents.skills");
  const skillType = useTranslations("skills.type");
  const catalog = useSkills();
  const settings = useAgentSkills(agentId);
  const save = useSaveAgentSkills(agentId);
  const [draft, setDraft] = useState<AgentSkillSetting[]>();
  const [filter, setFilter] = useState("");

  if (settings.isPending || catalog.isPending) {
    return (
      <div role="status" aria-label={t("loading")}>
        <Skeleton height={160} />
      </div>
    );
  }
  if (settings.isError || catalog.isError) {
    return (
      <ErrorState
        title={t("loadError")}
        body={(settings.error ?? catalog.error)?.message}
        onRetry={() => {
          void settings.refetch();
          void catalog.refetch();
        }}
      />
    );
  }

  const byId = new Map(catalog.data.map((skill) => [skill.id, skill]));
  const savedLinks = settings.data;
  const links = draft ?? savedLinks;
  const indexById = new Map(links.map((link, index) => [link.skill_id, index]));
  const linkedSkills = links.flatMap(({ skill_id }) => {
    const skill = byId.get(skill_id);
    return skill ? [skill] : [];
  });
  const orderedSkills = [
    ...linkedSkills,
    ...catalog.data.filter((skill) => !indexById.has(skill.id)),
  ];
  const missingLinks = links.length - linkedSkills.length;
  const positions = new Map(linkedSkills.map(({ id }, position) => [id, position]));
  const query = filter.trim().toLowerCase();
  const visible = orderedSkills.filter((skill) =>
    [skill.name, skill.description, skill.type].some((text) => text.toLowerCase().includes(query)),
  );
  const enabledCount = links.filter(
    (link) => link.enabled && byId.get(link.skill_id)?.enabled,
  ).length;
  const changed =
    links.length !== savedLinks.length ||
    links.some(
      (link, index) =>
        link.skill_id !== savedLinks[index]?.skill_id || link.enabled !== savedLinks[index].enabled,
    );

  function edit(next: AgentSkillSetting[]) {
    if (save.isPending) return;
    if (save.isError || save.isSuccess) save.reset();
    setDraft(next);
  }

  function move(from: number, to: number) {
    const item = links[from];
    if (!item || !links[to] || from === to) return;
    const reordered = links.slice();
    reordered.splice(from, 1);
    reordered.splice(to, 0, item);
    edit(reordered);
  }

  function moveVisible(position: number, target: number) {
    const fromId = linkedSkills[position]?.id;
    const toId = linkedSkills[target]?.id;
    if (!fromId || !toId) return;
    const from = indexById.get(fromId);
    const to = indexById.get(toId);
    if (from !== undefined && to !== undefined) move(from, to);
  }

  return (
    <section className={styles.tab} aria-label={t("title")}>
      <div className={styles.heading}>
        <h2>{t("title")}</h2>
        <Link href="/skills">{t("catalogLink")}</Link>
      </div>
      <p className={styles.hint}>{t("orderHint")}</p>
      <div className={styles.toolbar}>
        <TextInput
          type="search"
          placeholder={t("filterPlaceholder")}
          aria-label={t("filterPlaceholder")}
          value={filter}
          onChange={setFilter}
        />
        <p className={styles.hint}>
          {t("enabledCount", { enabled: enabledCount, total: catalog.data.length })}
        </p>
      </div>
      {missingLinks > 0 && (
        <MissingSkillLinks
          count={missingLinks}
          refreshing={catalog.isFetching || settings.isFetching}
          onRefresh={() => {
            void catalog.refetch();
            void settings.refetch();
          }}
        />
      )}
      <ol className={styles.list}>
        {visible.map((skill) => {
          const index = indexById.get(skill.id);
          const link = index === undefined ? undefined : links[index];
          const position = positions.get(skill.id);

          return (
            <li
              key={skill.id}
              className={styles.row}
              data-linked={!!link}
              onDragOver={(event) => {
                if (
                  !save.isPending &&
                  index !== undefined &&
                  event.dataTransfer.types.includes(dragType)
                ) {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                }
              }}
              onDrop={(event) => {
                if (index === undefined || save.isPending) return;
                const from = indexById.get(event.dataTransfer.getData(dragType));
                if (from === undefined) return;
                event.preventDefault();
                move(from, index);
              }}
            >
              <span
                className={styles.dragHandle}
                data-draggable={!!link && !save.isPending}
                draggable={!!link && !save.isPending}
                aria-hidden="true"
                onDragStart={(event) => {
                  event.dataTransfer.setData(dragType, skill.id);
                  event.dataTransfer.effectAllowed = "move";
                }}
              >
                <Icon.Menu size={15} />
              </span>
              <label className={styles.skillLabel} title={skill.description}>
                <input
                  type="checkbox"
                  checked={link?.enabled ?? false}
                  disabled={save.isPending}
                  aria-label={t("enable", { name: skill.name })}
                  onChange={(event) => {
                    const enabled = event.currentTarget.checked;
                    edit(
                      link
                        ? links.map((entry) =>
                            entry.skill_id === skill.id ? { ...entry, enabled } : entry,
                          )
                        : [...links, { skill_id: skill.id, enabled }],
                    );
                  }}
                />
                <strong>{skill.name}</strong>
              </label>
              {!skill.enabled && (
                <Badge bg="var(--warn-bg)" icon="Slash">
                  {t("paused")}
                </Badge>
              )}
              <Badge mono>{skillType(skill.type)}</Badge>
              {position !== undefined && (
                <details
                  className={styles.rowActions}
                  onBlur={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget))
                      event.currentTarget.open = false;
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Escape" && event.currentTarget.open) {
                      event.currentTarget.open = false;
                      event.currentTarget.querySelector("summary")?.focus();
                    }
                  }}
                >
                  <summary aria-label={t("skillActions", { name: skill.name })}>
                    <span aria-hidden="true">⋯</span>
                  </summary>
                  <div
                    className={styles.actionPanel}
                    onClick={(event) => {
                      const details = event.currentTarget.closest("details");
                      if (details?.open) details.querySelector("summary")?.focus();
                      if (details) details.open = false;
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => moveVisible(position, position - 1)}
                      disabled={save.isPending || position === 0}
                    >
                      {t("moveUp", { name: skill.name })}
                    </button>
                    <button
                      type="button"
                      onClick={() => moveVisible(position, position + 1)}
                      disabled={save.isPending || position === linkedSkills.length - 1}
                    >
                      {t("moveDown", { name: skill.name })}
                    </button>
                    <button
                      type="button"
                      disabled={save.isPending}
                      onClick={(event) => {
                        event.currentTarget.closest("li")?.querySelector("input")?.focus();
                        edit(links.filter((entry) => entry.skill_id !== skill.id));
                      }}
                    >
                      {t("unlink", { name: skill.name })}
                    </button>
                  </div>
                </details>
              )}
            </li>
          );
        })}
      </ol>
      {visible.length === 0 && (
        <p className={styles.hint}>{t(orderedSkills.length ? "noMatch" : "empty")}</p>
      )}
      {save.isError && (
        <p className={styles.error} role="alert">
          {save.error.message}
        </p>
      )}
      <div className={styles.actions}>
        {save.isSuccess && (
          <p className={styles.hint} role="status">
            {t("saved")}
          </p>
        )}
        {changed && (
          <Button
            type="button"
            disabled={save.isPending}
            onClick={() => {
              save.reset();
              setDraft(undefined);
            }}
          >
            {t("reset")}
          </Button>
        )}
        <Button
          type="button"
          kind="primary"
          disabled={!changed}
          loading={save.isPending}
          onClick={() =>
            save.mutate(
              links.map(({ skill_id, enabled }) => ({ skill_id, enabled })),
              {
                onSuccess: () => setDraft(undefined),
              },
            )
          }
        >
          {t("save")}
        </Button>
      </div>
    </section>
  );
}
