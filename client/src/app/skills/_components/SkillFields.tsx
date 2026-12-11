import { useId } from "react";
import { useTranslations } from "next-intl";
import type { SkillType } from "@devdigest/shared";
import type { SkillFields as Fields } from "@/lib/hooks/skills";
import styles from "./skills.module.css";

const types: readonly SkillType[] = ["rubric", "convention", "security", "custom"];

export function SkillFields({
  value,
  onChange,
  disabled,
  unsaved = false,
}: {
  value: Fields;
  onChange: (patch: Partial<Fields>) => void;
  disabled: boolean;
  unsaved?: boolean;
}) {
  const t = useTranslations("skills");
  const id = useId();
  return (
    <fieldset className={styles.fields} disabled={disabled}>
      <div className={styles.identityFields}>
        <label>
          {t("fields.name")}
          <input
            value={value.name}
            maxLength={200}
            onChange={(event) => onChange({ name: event.currentTarget.value })}
            required
          />
        </label>
        <label>
          {t("fields.type")}
          <select
            value={value.type}
            onChange={(event) => {
              const type = types.find((option) => option === event.currentTarget.value);
              if (type) onChange({ type });
            }}
          >
            {types.map((type) => (
              <option key={type} value={type}>
                {t(`type.${type}`)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label>
        {t("fields.description")}
        <textarea
          value={value.description}
          onChange={(event) => onChange({ description: event.currentTarget.value })}
          rows={2}
          maxLength={2000}
          required
          aria-describedby={`${id}-description`}
        />
      </label>
      <p className={styles.hint} id={`${id}-description`}>
        {t("fields.descriptionHint")}
      </p>
      <div className={styles.bodyHeading}>
        <label htmlFor={`${id}-markdown`}>{t("fields.body")}</label>
        {unsaved && <span className={styles.unsaved}>{t("actions.unsaved")}</span>}
        <span className={styles.tokenEstimate} id={`${id}-tokens`}>
          {t("fields.tokenEstimate", { count: Math.ceil(value.body.length / 4) })}
        </span>
      </div>
      <textarea
        id={`${id}-markdown`}
        className="mono"
        value={value.body}
        onChange={(event) => onChange({ body: event.currentTarget.value })}
        rows={12}
        maxLength={65536}
        spellCheck={false}
        aria-describedby={`${id}-body ${id}-tokens`}
      />
      <p className={styles.hint} id={`${id}-body`}>
        {t("fields.bodyHint")}
      </p>
    </fieldset>
  );
}
