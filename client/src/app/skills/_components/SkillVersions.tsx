import { useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Badge, Button, ErrorState, Skeleton } from "@devdigest/ui";
import type { Skill } from "@devdigest/shared";
import { useSkillVersions } from "@/lib/hooks/skills";
import { VersionDiff } from "./VersionDiff";
import styles from "./skills.module.css";

export function SkillVersions({
  skill,
  disabled,
  restoreError,
  restored,
  onRestore,
}: {
  skill: Skill;
  disabled: boolean;
  restoreError?: string;
  restored: boolean;
  onRestore: (version: number) => void;
}) {
  const t = useTranslations("skills");
  const format = useFormatter();
  const versions = useSkillVersions(skill.id);
  const [compareVersion, setCompareVersion] = useState<number>();
  const compared = versions.data?.find((version) => version.version === compareVersion);

  if (versions.isPending)
    return (
      <div className={styles.content} role="status" aria-label={t("loading")}>
        <Skeleton height={100} />
      </div>
    );
  if (versions.isError) {
    return (
      <ErrorState
        title={t("version.loadError")}
        body={versions.error.message}
        onRetry={() => versions.refetch()}
      />
    );
  }

  return (
    <div className={styles.content}>
      {versions.data.length === 0 && <p className={styles.muted}>{t("version.empty")}</p>}
      {restoreError && (
        <p className={styles.error} role="alert">
          {restoreError}
        </p>
      )}
      {restored && (
        <p className={styles.muted} role="status">
          {t("version.restored")}
        </p>
      )}
      <ul className={styles.versionList}>
        {versions.data.map((version) => (
          <li key={version.version} className={styles.versionRow}>
            <div className={styles.versionInfo}>
              <strong className="mono">{t("version.label", { version: version.version })}</strong>
              <time className={styles.muted} dateTime={version.created_at}>
                {format.dateTime(new Date(version.created_at), {
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
              </time>
            </div>
            {version.version === skill.version ? (
              <Badge bg="var(--ok-bg)" icon="Check">
                {t("version.current")}
              </Badge>
            ) : (
              <div className={styles.versionActions}>
                <Button
                  type="button"
                  size="sm"
                  aria-label={t("version.compareLabel", { version: version.version })}
                  aria-pressed={compareVersion === version.version}
                  onClick={() =>
                    setCompareVersion(
                      compareVersion === version.version ? undefined : version.version,
                    )
                  }
                >
                  {t("version.diff")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  aria-label={t("version.restoreLabel", { version: version.version })}
                  disabled={disabled}
                  onClick={() => {
                    setCompareVersion(undefined);
                    onRestore(version.version);
                  }}
                >
                  {t("version.restore")}
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {compared && <VersionDiff previous={compared} current={skill} />}
    </div>
  );
}
