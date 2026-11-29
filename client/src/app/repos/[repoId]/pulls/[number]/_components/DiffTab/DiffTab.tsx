"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { SectionLabel, Button } from "@devdigest/ui";
import { DiffViewer, type DiffCommentApi } from "@/components/diff-viewer";
import { usePrComments, useCreatePrComment, usePullSmartDiff, usePrReviews, useFindingAction } from "@/lib/hooks/reviews";
import { notify } from "@/lib/toast";
import type { PrFile, SmartDiffRole } from "@devdigest/shared";
import { FindingCard } from "../FindingCard";

interface DiffTabProps { prId: string | null; filesCount: number; files: PrFile[]; canComment?: boolean; visibility?: boolean | null; onVisibilityChange?: (value: boolean | null) => void }
const roles: SmartDiffRole[] = ["core", "tests", "wiring", "docs", "boilerplate"];
export function DiffTab({ prId, filesCount, files, canComment, visibility, onVisibilityChange }: DiffTabProps) {
  const t = useTranslations("prReview.smartDiff");
  const { data: comments } = usePrComments(prId);
  const create = useCreatePrComment(prId);
  const smart = usePullSmartDiff(prId);
  const reviews = usePrReviews(prId);
  const action = useFindingAction();
  const [mode, setMode] = React.useState<"smart" | "original">("smart");
  const [localVisible, setLocalVisible] = React.useState<boolean | null>(null);
  const visible = visibility === undefined ? localVisible : visibility;
  const setVisible = onVisibilityChange ?? setLocalVisible;
  const [expanded, setExpanded] = React.useState<Record<SmartDiffRole, boolean>>({ core: true, tests: true, wiring: true, docs: false, boilerplate: false });
  const findings = reviews.data?.find(r => r.kind === "review")?.findings ?? [];
  const showComments = visible ?? findings.length > 0;
  const paths = smart.data?.groups.flatMap(g => g.files.map(f => f.path)) ?? [];
  const valid = paths.length === files.length && new Set(paths).size === paths.length && new Set(files.map(f => f.path)).size === files.length && files.every(f => paths.includes(f.path)) && roles.every(role => smart.data?.groups.filter(g => g.role === role).length === 1);
  const grouped = roles.map(role => ({ role, files: files.filter(f => smart.data?.groups.find(g => g.role === role)?.files.some(x => x.path === f.path)) }));
  const commenting: DiffCommentApi = { comments: comments ?? [], canComment: !!canComment && !!prId, showComments, posting: create.isPending, onSubmit: async input => { try { const res = await create.mutateAsync(input); setVisible(true); return res; } catch (err) { notify.error(err instanceof Error ? err.message : "Couldn't post the comment to GitHub."); throw err; } } };
  const renderFinding = (f: typeof findings[number]) => <FindingCard f={f} defaultExpanded pending={action.isPending} onAction={(kind) => action.mutate({ findingId: f.id, action: kind, ...(prId ? { prId } : {}) }, { onError: err => notify.error(err instanceof Error ? err.message : t("actionError")) })} />;
  const viewer = (items: PrFile[]) => <DiffViewer files={items} commenting={commenting} findings={findings} renderFinding={renderFinding} findingLabels={{ file: t("fileHasFindings"), blocker: t("blocker"), warning: t("warning"), suggestion: t("suggestion") }} />;
  return <section>
    <SectionLabel icon="Code" right={(comments?.length || findings.length) ? <Button kind="ghost" size="sm" icon={showComments ? "EyeOff" : "Eye"} onClick={() => setVisible(!showComments)}>{showComments ? t("hide") : t("show")} ({(comments?.length ?? 0) + findings.length})</Button> : undefined}>Files changed · {filesCount} files</SectionLabel>
    <div style={{ display: "flex", gap: 8, marginBottom: 12 }}><Button aria-pressed={mode === "smart"} kind={mode === "smart" ? "secondary" : "ghost"} size="sm" onClick={() => setMode("smart")}>{t("smart")}</Button><Button aria-pressed={mode === "original"} kind={mode === "original" ? "secondary" : "ghost"} size="sm" onClick={() => setMode("original")}>{t("original")}</Button></div>
    {reviews.isError && <div role="alert">{t("findingsError")} <button onClick={() => reviews.refetch()}>{t("retry")}</button></div>}
    {!reviews.isError && reviews.data && !reviews.data.some(r => r.kind === "review") && <p>{t("hint")}</p>}
    {mode === "smart" && smart.isLoading && <p role="status">{t("loading")}</p>}
    {mode === "smart" && (smart.isError || (smart.data && !valid)) && <div role="alert">{t("error")} <button onClick={() => smart.refetch()}>{t("retry")}</button></div>}
    {mode === "original" || smart.isError || (smart.data && !valid) ? viewer(files) : smart.data && valid ? files.length === 0 ? viewer(files) : grouped.map(g => <div key={g.role}>
      <button type="button" disabled={!g.files.length} aria-expanded={g.files.length ? expanded[g.role] : undefined} onClick={() => setExpanded(v => ({ ...v, [g.role]: !v[g.role] }))} style={{ position: "sticky", top: 0, zIndex: 1, width: "100%", padding: "10px 12px", textAlign: "left", background: "var(--bg-surface)", color: "var(--text-primary)", border: "1px solid var(--border)", cursor: g.files.length ? "pointer" : "default" }}>
        {g.files.length ? expanded[g.role] ? "▾ " : "▸ " : "　"}{t(g.role)} <span style={{ float: "right" }}>{g.files.filter(f => findings.some(x => x.file === f.path)).length > 0 && `${g.files.filter(f => findings.some(x => x.file === f.path)).length} · `}{g.files.length}</span>
      </button>{expanded[g.role] && g.files.length > 0 && viewer(g.files)}
    </div>) : null}
  </section>;
}
