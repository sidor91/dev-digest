/* FileCard — one collapsible file in the diff: header (path, +/- stat, comment
   count) and, when open, its parsed lines plus any outdated comments. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Icon } from "@devdigest/ui";
import type { PrFile } from "@/lib/types";
import { AUTO_EXPAND_MAX_LINES } from "../constants";
import { diffTargetKey, parsePatch, showsNewLine, type DiffTarget, type Line } from "../helpers";
import {
  buildThreads,
  keysForLine,
  partitionThreads,
  type CommentThread,
  type DiffCommentApi,
} from "../comments";
import { s, chevronFor } from "../styles";
import { CodeLine } from "../CodeLine";
import { OutdatedComments } from "../OutdatedComments";

/** Threads anchored to a given parsed line (RIGHT=new, LEFT=old). */
function threadsForLine(ln: Line, matched: Map<string, CommentThread[]>): CommentThread[] {
  if (matched.size === 0) return [];
  const out: CommentThread[] = [];
  for (const key of keysForLine(ln)) {
    const list = matched.get(key);
    if (list) out.push(...list);
  }
  return out;
}

export function FileCard({
  file,
  commenting,
  findings = [],
  renderFinding,
  findingLabels,
  target,
  handledTargetKey,
  onTargetHandled,
}: {
  file: PrFile;
  commenting?: DiffCommentApi;
  findings?: import("@devdigest/shared").FindingRecord[];
  renderFinding?: (finding: import("@devdigest/shared").FindingRecord) => React.ReactNode;
  findingLabels?: { file: string; blocker: string; warning: string; suggestion: string };
  target?: DiffTarget | null;
  handledTargetKey?: string | null;
  onTargetHandled?: (key: string) => void;
}) {
  const t = useTranslations("shell");
  const tTarget = useTranslations("prReview.diffTarget");
  const [open, setOpen] = React.useState(
    (file.additions ?? 0) + (file.deletions ?? 0) <= AUTO_EXPAND_MAX_LINES,
  );
  const lines = React.useMemo(() => parsePatch(file.patch), [file.patch]);

  // A Files changed target (AC-43, AC-44): open this card once per target, then scroll to the
  // row with the target's new-side line, or to the card when no rendered row has that number.
  // The caller keeps the handled key (`handledTargetKey`), because this card remounts when its
  // group is collapsed and re-expanded: it opens again then, but must not scroll again.
  const cardRef = React.useRef<HTMLDivElement>(null);
  const handledTarget = React.useRef<string | null>(null);
  const targetKey = target ? diffTargetKey(target) : null;
  const targetLine = target?.line;
  const lineNotShown = targetLine != null && !showsNewLine(lines, targetLine);
  React.useEffect(() => {
    if (targetKey == null || handledTarget.current === targetKey) return;
    if (!open) {
      setOpen(true);
      return;
    }
    handledTarget.current = targetKey;
    // The caller already scrolled to this target in this layout: the card only had to open again.
    if (handledTargetKey === targetKey) return;
    onTargetHandled?.(targetKey);
    const row =
      targetLine != null && !lineNotShown
        ? cardRef.current?.querySelector(`[data-new-line="${targetLine}"]`)
        : null;
    if (row) row.scrollIntoView({ block: "center" });
    else cardRef.current?.scrollIntoView({ block: "start" });
  }, [targetKey, targetLine, lineNotShown, open, handledTargetKey, onTargetHandled]);

  // Group this file's comments into threads, then split into ones we can anchor
  // to a rendered line vs. "outdated" (GitHub dropped the line / it's not here).
  const comments = commenting?.comments;
  const { matched, outdated } = React.useMemo(() => {
    if (!comments) return { matched: new Map<string, CommentThread[]>(), outdated: [] };
    const fileThreads = buildThreads(comments.filter((c) => c.path === file.path));
    const renderedKeys = new Set<string>();
    for (const ln of lines) for (const k of keysForLine(ln)) renderedKeys.add(k);
    return partitionThreads(fileThreads, renderedKeys);
  }, [comments, file.path, lines]);

  const renderedKeys = new Set(lines.flatMap(keysForLine));
  const unmatched = findings.filter((f) => !renderedKeys.has(`RIGHT:${f.start_line}`));

  const commentCount = commenting
    ? commenting.comments.filter((c) => c.path === file.path).length
    : 0;

  return (
    <div ref={cardRef} style={s.fileCard}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        style={{ ...s.fileHeader, width: "100%", border: 0, textAlign: "left", cursor: "pointer" }}
      >
        <Icon.ChevronRight size={13} style={chevronFor(open)} />
        <Icon.FileText size={14} style={s.fileIcon} />
        <span className="mono" style={s.filePath}>
          {file.path}
        </span>
        <span className="mono tnum" style={s.fileStat}>
          <span style={s.addText}>+{file.additions}</span>{" "}
          <span style={s.delText}>−{file.deletions}</span>
        </span>
        {findings.length > 0 && (
          <span aria-label={findingLabels?.file} style={{ color: "var(--warn)", marginRight: 8 }}>
            ●
          </span>
        )}
        {commentCount > 0 && (
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              fontSize: 12,
              color: "var(--text-muted)",
            }}
          >
            <Icon.MessageSquare size={12} />
            {commentCount}
          </span>
        )}
      </button>
      {open && (
        <div style={s.fileBody}>
          {lineNotShown && (
            <div role="status" style={s.targetNotice}>
              {tTarget("lineNotShown", { line: targetLine })}
            </div>
          )}
          {lines.length === 0 ? (
            <div style={s.noDiff}>{t("diffViewer.noDiffText")}</div>
          ) : (
            lines.map((ln, i) => (
              <CodeLine
                key={i}
                ln={ln}
                path={file.path}
                threads={threadsForLine(ln, matched)}
                commenting={commenting}
                findings={findings.filter((f) => keysForLine(ln).includes(`RIGHT:${f.start_line}`))}
                renderFinding={renderFinding}
                findingLabels={findingLabels}
              />
            ))
          )}
          {commenting?.showComments &&
            unmatched.map((f) => <React.Fragment key={f.id}>{renderFinding?.(f)}</React.Fragment>)}
          {commenting && commenting.showComments && <OutdatedComments threads={outdated} />}
        </div>
      )}
    </div>
  );
}
