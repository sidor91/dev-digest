import { useState } from "react";
import { useTranslations } from "next-intl";
import { Badge, Button, Markdown, Tabs, Toggle } from "@devdigest/ui";
import type { Skill } from "@devdigest/shared";
import {
  useDeleteSkill,
  useRestoreSkillVersion,
  useUpdateSkill,
  type SkillFields as Fields,
} from "@/lib/hooks/skills";
import { SkillContextTab } from "./SkillContextTab";
import { SkillFields } from "./SkillFields";
import { SkillStatsPanel } from "./SkillStatsPanel";
import { SkillVersions } from "./SkillVersions";
import { SkillTypeBadge } from "./skillPresentation";
import styles from "./skills.module.css";

export function SkillEditor({ skill }: { skill: Skill }) {
  const t = useTranslations("skills");
  const [tab, setTab] = useState("config");
  const [draft, setDraft] = useState<Partial<Fields>>({});
  const update = useUpdateSkill();
  const enabled = useUpdateSkill();
  const remove = useDeleteSkill();
  const restore = useRestoreSkillVersion(skill.id);
  const busy = enabled.isPending || update.isPending || remove.isPending || restore.isPending;
  const value = { ...skill, ...draft };
  const patch: Partial<Fields> = {
    name: draft.name !== skill.name ? draft.name : undefined,
    description: draft.description !== skill.description ? draft.description : undefined,
    type: draft.type !== skill.type ? draft.type : undefined,
    body: draft.body !== skill.body ? draft.body : undefined,
  };
  const changed = Object.values(patch).some((value) => value !== undefined);
  const complete =
    value.name.trim() &&
    value.description.trim() &&
    (patch.body === undefined || patch.body.trim());

  return (
    <div className={styles.panel}>
      <header className={styles.panelHeading}>
        <div>
          <h2>{skill.name}</h2>
          <p className={styles.muted}>{t(`source.${skill.source}`)}</p>
        </div>
        <div className={styles.headerChips}>
          <SkillTypeBadge type={skill.type} />
          {!skill.enabled && (
            <Badge bg="var(--warn-bg)" icon="Slash">
              {t("detail.paused")}
            </Badge>
          )}
          <Badge mono>{t("version.label", { version: skill.version })}</Badge>
        </div>
      </header>
      <div className={styles.tabs}>
        <Tabs
          tabs={["config", "context", "preview", "stats", "versions"].map((key) => ({
            key,
            label: t(`tabs.${key}`),
          }))}
          value={tab}
          onChange={setTab}
          pad="0 12px"
        />
      </div>
      {tab === "config" && (
        <form
          className={styles.form}
          onSubmit={(event) => {
            event.preventDefault();
            if (changed && complete && !busy) {
              update.mutate({ id: skill.id, patch }, { onSuccess: () => setDraft({}) });
            }
          }}
        >
          <div className={styles.configHeading}>
            <h3>{t("detail.configHeading")}</h3>
            <span className={styles.enabledField}>
              <span aria-hidden>{t("fields.enabled")}</span>
              <Toggle
                label={t("fields.enabled")}
                on={skill.enabled}
                disabled={busy}
                onChange={(value) => enabled.mutate({ id: skill.id, patch: { enabled: value } })}
              />
            </span>
          </div>
          <SkillFields
            value={value}
            onChange={(fields) => {
              if (update.isSuccess || update.isError) update.reset();
              setDraft((current) => ({ ...current, ...fields }));
            }}
            disabled={busy}
            unsaved={changed}
          />
          {enabled.isError && (
            <p className={styles.error} role="alert">
              {enabled.error.message}
            </p>
          )}
          {update.isError && (
            <p className={styles.error} role="alert">
              {update.error.message}
            </p>
          )}
          {remove.isError && (
            <p className={styles.error} role="alert">
              {remove.error.message}
            </p>
          )}
          <div className={styles.actions}>
            <Button
              type="button"
              kind="danger"
              icon="Trash"
              loading={remove.isPending}
              disabled={busy}
              onClick={() => {
                if (window.confirm(t("detail.deleteConfirm", { name: skill.name }))) {
                  remove.mutate(skill.id);
                }
              }}
            >
              {t("detail.delete")}
            </Button>
            {changed && (
              <Button
                type="button"
                disabled={busy}
                onClick={() => {
                  update.reset();
                  setDraft({});
                }}
              >
                {t("actions.cancel")}
              </Button>
            )}
            {update.isSuccess && !changed && (
              <p className={styles.muted} role="status">
                {t("actions.saved")}
              </p>
            )}
            <Button
              kind="primary"
              type="submit"
              disabled={!complete || !changed || busy}
              loading={update.isPending}
            >
              {t("actions.save")}
            </Button>
          </div>
        </form>
      )}
      {tab === "context" && <SkillContextTab key={skill.id} skillId={skill.id} />}
      {tab === "preview" && (
        <section className={`${styles.content} ${styles.markdown}`} aria-label={t("tabs.preview")}>
          <Markdown>{value.body}</Markdown>
          {!value.body.trim() && <p className={styles.muted}>{t("detail.emptyPreview")}</p>}
        </section>
      )}
      {tab === "stats" && <SkillStatsPanel skill={skill} />}
      {tab === "versions" && (
        <SkillVersions
          skill={skill}
          disabled={busy}
          restoreError={restore.error?.message}
          restored={restore.isSuccess}
          onRestore={(version) =>
            restore.mutate(version, {
              onSuccess: () => setDraft(({ body: _, ...fields }) => fields),
            })
          }
        />
      )}
    </div>
  );
}
