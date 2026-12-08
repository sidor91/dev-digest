/* DiffViewer — basic GitHub-style unified diff viewer. Renders real PrFile.patch
   (unified-diff text from the F1 API) as a list of collapsible FileCards.
   Optional inline comments (Files changed tab): hover a line → "+" → comment,
   posted live to GitHub; existing GitHub review comments render inline. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import type { PrFile } from "@/lib/types";
import { type DiffCommentApi } from "../comments";
import type { DiffTarget } from "../helpers";
import { s } from "../styles";
import { FileCard } from "../FileCard";

export function DiffViewer({
  files,
  commenting,
  findings, renderFinding, findingLabels,
  target,
}: {
  files: PrFile[];
  commenting?: DiffCommentApi;
  findings?: import("@devdigest/shared").FindingRecord[];
  renderFinding?: (finding: import("@devdigest/shared").FindingRecord) => React.ReactNode;
  findingLabels?: { file: string; blocker: string; warning: string; suggestion: string };
  /** A file to open and scroll to, and the line in it; the matching card handles it. */
  target?: DiffTarget | null;
}) {
  const t = useTranslations("shell");
  if (!files || files.length === 0) {
    return <div style={s.empty}>{t("diffViewer.noChangedFiles")}</div>;
  }
  return (
    <div style={s.list}>
      {files.map((f) => (
        <FileCard key={f.path} file={f} commenting={commenting} findings={findings?.filter(x => x.file === f.path)} renderFinding={renderFinding} findingLabels={findingLabels} target={target?.path === f.path ? target : null} />
      ))}
    </div>
  );
}
