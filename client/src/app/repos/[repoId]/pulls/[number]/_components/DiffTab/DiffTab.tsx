"use client";

import React from "react";
import { useFormatter, useTranslations } from "next-intl";
import { SectionLabel, Button } from "@devdigest/ui";
import {
  DiffViewer,
  diffTargetKey,
  type DiffCommentApi,
  type DiffTarget,
} from "@/components/diff-viewer";
import {
  usePrComments,
  useCreatePrComment,
  usePullSmartDiff,
  usePrReviews,
  useFindingAction,
} from "@/lib/hooks/reviews";
import { notify } from "@/lib/toast";
import type { PrFile, SmartDiffRole } from "@devdigest/shared";
import { FindingCard } from "@/components/review-run/FindingCard";
import styles from "./DiffTab.module.css";

interface DiffTabProps {
  prId: string | null;
  filesCount: number;
  files: PrFile[];
  canComment?: boolean;
  visibility?: boolean | null;
  onVisibilityChange?: (value: boolean | null) => void;
  /** A file and line to open and scroll to, from the page URL (AC-43 to AC-45). */
  target?: DiffTarget | null;
}
const roles: SmartDiffRole[] = ["core", "tests", "wiring", "docs", "boilerplate"];
export function DiffTab({
  prId,
  filesCount,
  files,
  canComment,
  visibility,
  onVisibilityChange,
  target = null,
}: DiffTabProps) {
  const t = useTranslations("prReview.smartDiff");
  const format = useFormatter();
  const { data: comments } = usePrComments(prId);
  const create = useCreatePrComment(prId);
  const smart = usePullSmartDiff(prId);
  const reviews = usePrReviews(prId);
  const action = useFindingAction();
  const [mode, setMode] = React.useState<"smart" | "original">("smart");
  const [localVisible, setLocalVisible] = React.useState<boolean | null>(null);
  const visible = visibility === undefined ? localVisible : visibility;
  const setVisible = onVisibilityChange ?? setLocalVisible;
  const [expanded, setExpanded] = React.useState<Record<SmartDiffRole, boolean>>({
    core: true,
    tests: true,
    wiring: true,
    docs: false,
    boilerplate: false,
  });
  const findings = reviews.data?.find((r) => r.kind === "review")?.findings ?? [];
  const findingPaths = new Set(findings.map((finding) => finding.file));
  const showComments = visible ?? findings.length > 0;
  const paths = smart.data?.groups.flatMap((g) => g.files.map((f) => f.path)) ?? [];
  const valid =
    paths.length === files.length &&
    new Set(paths).size === paths.length &&
    new Set(files.map((f) => f.path)).size === files.length &&
    files.every((f) => paths.includes(f.path)) &&
    roles.every((role) => smart.data?.groups.filter((g) => g.role === role).length === 1);
  // Expand the Smart Diff group that holds the target file once per target (AC-43); the user may
  // collapse it again. The original order shows every file, so it needs nothing.
  const targetRole =
    valid && target
      ? smart.data?.groups.find((g) => g.files.some((f) => f.path === target.path))?.role
      : undefined;
  const targetKey = target ? diffTargetKey(target) : null;
  const expandedForTarget = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (targetKey == null || !targetRole || expandedForTarget.current === targetKey) return;
    expandedForTarget.current = targetKey;
    setExpanded((current) => (current[targetRole] ? current : { ...current, [targetRole]: true }));
  }, [targetKey, targetRole]);
  // The target whose card already opened and scrolled, with the layout it did so in. A card that
  // remounts for it, after its group was collapsed and re-expanded, must not scroll again; a switch
  // between Smart and Original order remounts every card and is a new layout, so it scrolls again.
  const layout =
    mode === "original" || smart.isError || (smart.data && !valid) ? "original" : "smart";
  const [scrolledTarget, setScrolledTarget] = React.useState<{
    key: string;
    layout: string;
  } | null>(null);
  const markTargetScrolled = React.useCallback(
    (key: string) => setScrolledTarget({ key, layout }),
    [layout],
  );
  const handledTargetKey = scrolledTarget?.layout === layout ? scrolledTarget.key : null;
  const grouped = roles.map((role) => ({
    role,
    files: files.filter((f) =>
      smart.data?.groups.find((g) => g.role === role)?.files.some((x) => x.path === f.path),
    ),
  }));
  const commenting: DiffCommentApi = {
    comments: comments ?? [],
    canComment: !!canComment && !!prId,
    showComments,
    posting: create.isPending,
    onSubmit: async (input) => {
      try {
        const res = await create.mutateAsync(input);
        setVisible(true);
        return res;
      } catch (err) {
        notify.error(err instanceof Error ? err.message : "Couldn't post the comment to GitHub.");
        throw err;
      }
    },
  };
  const renderFinding = (f: (typeof findings)[number]) => (
    <FindingCard
      f={f}
      defaultExpanded
      pending={action.isPending}
      onAction={(kind) =>
        action.mutate(
          { findingId: f.id, action: kind, ...(prId ? { prId } : {}) },
          { onError: (err) => notify.error(err instanceof Error ? err.message : t("actionError")) },
        )
      }
    />
  );
  const viewer = (items: PrFile[]) => (
    <DiffViewer
      files={items}
      commenting={commenting}
      findings={findings}
      renderFinding={renderFinding}
      findingLabels={{
        file: t("fileHasFindings"),
        blocker: t("blocker"),
        warning: t("warning"),
        suggestion: t("suggestion"),
      }}
      target={target}
      handledTargetKey={handledTargetKey}
      onTargetHandled={markTargetScrolled}
    />
  );
  return (
    <section>
      <SectionLabel
        icon="Code"
        right={
          comments?.length || findings.length ? (
            <Button
              kind="ghost"
              size="sm"
              icon={showComments ? "EyeOff" : "Eye"}
              onClick={() => setVisible(!showComments)}
            >
              {showComments ? t("hide") : t("show")} ({(comments?.length ?? 0) + findings.length})
            </Button>
          ) : undefined
        }
      >
        Files changed · {filesCount} files
      </SectionLabel>
      <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
        <Button
          aria-pressed={mode === "smart"}
          kind={mode === "smart" ? "secondary" : "ghost"}
          size="sm"
          onClick={() => setMode("smart")}
        >
          {t("smart")}
        </Button>
        <Button
          aria-pressed={mode === "original"}
          kind={mode === "original" ? "secondary" : "ghost"}
          size="sm"
          onClick={() => setMode("original")}
        >
          {t("original")}
        </Button>
      </div>
      {reviews.isError && (
        <div role="alert">
          {t("findingsError")} <button onClick={() => reviews.refetch()}>{t("retry")}</button>
        </div>
      )}
      {!reviews.isError && reviews.data && !reviews.data.some((r) => r.kind === "review") && (
        <p>{t("hint")}</p>
      )}
      {mode === "smart" && smart.isLoading && <p role="status">{t("loading")}</p>}
      {mode === "smart" && (smart.isError || (smart.data && !valid)) && (
        <div role="alert">
          {t("error")} <button onClick={() => smart.refetch()}>{t("retry")}</button>
        </div>
      )}
      {layout === "original"
        ? viewer(files)
        : smart.data
          ? files.length === 0
            ? viewer(files)
            : grouped.map((group) => {
                const fileCount = group.files.length;
                const filesWithFindings = group.files.filter((file) =>
                  findingPaths.has(file.path),
                ).length;
                const open = expanded[group.role];

                return (
                  <div key={group.role}>
                    <button
                      type="button"
                      className={styles.groupHeader}
                      disabled={fileCount === 0}
                      aria-expanded={fileCount > 0 ? open : undefined}
                      onClick={() =>
                        setExpanded((current) => ({
                          ...current,
                          [group.role]: !current[group.role],
                        }))
                      }
                    >
                      <span>
                        <span aria-hidden="true">
                          {fileCount === 0 ? "　" : open ? "▾ " : "▸ "}
                        </span>
                        {t(group.role)}
                      </span>
                      <span className={styles.groupCounts}>
                        {filesWithFindings > 0 && (
                          <>
                            <span aria-hidden="true" className={styles.findingCount}>
                              <span className={styles.findingDot}>●</span>
                              {format.number(filesWithFindings)}
                            </span>
                            <span className="sr-only">
                              {t("filesWithFindings", { count: filesWithFindings })}
                            </span>
                          </>
                        )}
                        <span>{t("filesCount", { count: fileCount })}</span>
                      </span>
                    </button>
                    {open && fileCount > 0 && viewer(group.files)}
                  </div>
                );
              })
          : null}
    </section>
  );
}
