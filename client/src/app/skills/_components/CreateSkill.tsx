import { useRef, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { Button, Markdown } from "@devdigest/ui";
import { useCreateSkill, type SkillFields as Fields } from "@/lib/hooks/skills";
import { readSkillFile } from "@/lib/skill-import";
import { SkillFields } from "./SkillFields";
import styles from "./skills.module.css";

const blank: Fields = { name: "", type: "custom", description: "", body: "" };

export function CreateSkill({
  source,
  onCreated,
  onCancel,
}: {
  source: "manual" | "imported_file";
  onCreated: (id: string) => void;
  onCancel: () => void;
}) {
  const t = useTranslations("skills");
  const imported = source === "imported_file";
  const [draft, setDraft] = useState<Fields | null>(imported ? null : blank);
  const [readError, setReadError] = useState<string>();
  const [reading, setReading] = useState(false);
  const loadSequence = useRef(0);
  const create = useCreateSkill();

  async function loadFile(file: File) {
    const sequence = ++loadSequence.current;
    setReadError(undefined);
    setReading(true);
    setDraft(null);
    try {
      const fields = await readSkillFile(file);
      if (sequence === loadSequence.current) setDraft(fields);
    } catch (error) {
      if (sequence === loadSequence.current)
        setReadError(error instanceof Error ? error.message : t("import.readError"));
    } finally {
      if (sequence === loadSequence.current) setReading(false);
    }
  }

  const canSave = !!(draft?.name.trim() && draft.description.trim() && draft.body.trim());

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || !canSave || create.isPending) return;
    create.mutate({ ...draft, source }, { onSuccess: (skill) => onCreated(skill.id) });
  }

  return (
    <div className={styles.panel}>
      <header className={styles.panelHeading}>
        <h2>{t(imported ? "import.title" : "create.title")}</h2>
      </header>
      <form className={styles.form} onSubmit={submit}>
        {imported && (
          <div className={styles.fileArea}>
            <label>
              {t("import.fileLabel")}
              <input
                type="file"
                accept=".md,.zip"
                disabled={create.isPending}
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  if (file) void loadFile(file);
                }}
              />
            </label>
            <p className={styles.muted}>{t("import.help")}</p>
            {reading && <p role="status">{t("import.reading")}</p>}
            {readError && (
              <p className={styles.error} role="alert">
                {readError}
              </p>
            )}
          </div>
        )}
        {draft && (
          <>
            <SkillFields
              value={draft}
              onChange={(patch) => setDraft((current) => current && { ...current, ...patch })}
              disabled={create.isPending}
            />
            {imported && (
              <section className={styles.markdown}>
                <h3>{t("import.preview")}</h3>
                <Markdown>{draft.body}</Markdown>
              </section>
            )}
          </>
        )}
        {create.isError && (
          <p className={styles.error} role="alert">
            {create.error.message}
          </p>
        )}
        <div className={styles.actions}>
          <Button type="button" onClick={onCancel} disabled={create.isPending}>
            {t("actions.cancel")}
          </Button>
          <Button
            kind="primary"
            type="submit"
            disabled={!canSave || reading}
            loading={create.isPending}
          >
            {t(imported ? "import.confirm" : "create.submit")}
          </Button>
        </div>
      </form>
    </div>
  );
}
