import { diffLines, type Change } from "diff";
import { Fragment, useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import type { SkillVersion } from "@devdigest/shared";
import styles from "./skills.module.css";

interface Comparison {
  before: string;
  after: string;
  changes?: Change[];
}

function useComparison(before: string, after: string) {
  // Large replacements can spend seconds finding an edit script.
  const background =
    before !== after &&
    Math.max(before.split("\n", 401).length, after.split("\n", 401).length) > 400;
  const [result, setResult] = useState<Comparison>();
  const immediate = useMemo(
    () => (background ? undefined : diffLines(before, after)),
    [background, before, after],
  );

  useEffect(() => {
    if (!background) return;
    let worker: Worker | undefined;
    try {
      worker = new Worker(new URL("./version-diff.worker.ts", import.meta.url));
      worker.onmessage = ({ data }: MessageEvent<Change[]>) =>
        setResult({ before, after, changes: data });
      worker.onerror = () => setResult({ before, after });
      worker.postMessage({ before, after });
    } catch {
      setResult({ before, after });
    }
    return () => worker?.terminate();
  }, [background, before, after]);

  const current = result?.before === before && result.after === after ? result : undefined;
  return { changes: immediate ?? current?.changes, loading: background && !current };
}

export function VersionDiff({
  previous,
  current,
}: {
  previous: SkillVersion;
  current: Pick<SkillVersion, "body" | "version">;
}) {
  const t = useTranslations("skills");
  const identical = previous.body === current.body;
  const { changes, loading } = useComparison(previous.body, current.body);

  return (
    <section aria-label={t("version.diff")} className={styles.diff}>
      {identical && <p className={styles.muted}>{t("version.identical")}</p>}
      {loading && (
        <p className={styles.muted} role="status">
          {t("version.comparing")}
        </p>
      )}
      {!loading && !changes && (
        <p className={styles.error} role="alert">
          {t("version.compareError")}
        </p>
      )}
      <div className={styles.diffColumns}>
        <div>
          <h3>{t("version.previousHeading", { version: previous.version })}</h3>
          <pre>
            {changes?.map((part, index) =>
              part.added ? null : part.removed ? (
                <del key={index} className={styles.removed}>
                  {part.value}
                </del>
              ) : (
                <Fragment key={index}>{part.value}</Fragment>
              ),
            ) ?? previous.body}
          </pre>
        </div>
        <div>
          <h3>{t("version.currentHeading", { version: current.version })}</h3>
          <pre>
            {changes?.map((part, index) =>
              part.removed ? null : part.added ? (
                <ins key={index} className={styles.added}>
                  {part.value}
                </ins>
              ) : (
                <Fragment key={index}>{part.value}</Fragment>
              ),
            ) ?? current.body}
          </pre>
        </div>
      </div>
    </section>
  );
}
