/* Preview step: the files the export would create (AC-8), the workflow editable (AC-10). */
"use client";

import React from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Badge, Icon } from "@devdigest/ui";
import type { CiFile, CiPreview } from "@devdigest/shared";
import { sizeInUnit } from "./helpers";
import { s } from "./styles";

interface PreviewStepProps {
  preview: CiPreview;
  /** The workflow text, which the user may have edited. */
  workflow: string;
  /** The workflow is being regenerated (AC-20); edits would be overwritten by the answer. */
  regenerating: boolean;
  onWorkflowChange: (text: string) => void;
}

const FILES_HEADING_ID = "export-wizard-files";

/** The bundled runner as one read-only entry with its size, or the reason it is missing (AC-8,
    AC-19). */
function RunnerEntry({ runner }: { runner: CiPreview["runner"] }) {
  const t = useTranslations("ci.exportWizard");
  const format = useFormatter();
  const size = sizeInUnit(runner.total_bytes);
  const summary = t("runnerSummary", {
    count: runner.file_count,
    size: format.number(size.amount, { style: "unit", unit: size.unit, maximumFractionDigits: 1 }),
  });
  return (
    <li style={s.fileRow}>
      <Icon.Boxes size={13} style={s.fileIcon} />
      <div>
        <span className="mono">{runner.path}</span>
        <div style={runner.available ? s.runnerSummary : s.runnerMissing}>
          {runner.available ? summary : t("runnerMissing")}
        </div>
      </div>
    </li>
  );
}

interface FileViewerProps {
  file: CiFile;
  /** The workflow text, which the user may have edited. */
  workflow: string;
  /** The workflow is being regenerated: the answer replaces the text, so it takes no edits. */
  regenerating: boolean;
  onWorkflowChange: (text: string) => void;
}

/** One file: the workflow in an editable field, every other file read-only (AC-10). */
function FileViewer({ file, workflow, regenerating, onWorkflowChange }: FileViewerProps) {
  const t = useTranslations("ci.exportWizard");
  return (
    <div style={s.viewer}>
      <div style={s.viewerHead}>
        <span className="mono" style={s.viewerPath}>
          {file.path}
        </span>
        <Badge color="var(--text-muted)" icon={file.editable ? "Edit" : undefined}>
          {file.editable ? t("editable") : t("readOnly")}
        </Badge>
      </div>
      {file.editable ? (
        <textarea
          className="mono"
          aria-label={t("workflowFile")}
          value={workflow}
          spellCheck={false}
          readOnly={regenerating}
          onChange={(e) => onWorkflowChange(e.target.value)}
          style={s.viewerText}
        />
      ) : (
        <pre className="mono" style={s.viewerText}>
          {file.contents}
        </pre>
      )}
    </div>
  );
}

export function PreviewStep({
  preview,
  workflow,
  regenerating,
  onWorkflowChange,
}: PreviewStepProps) {
  const t = useTranslations("ci.exportWizard");
  const [selectedPath, setSelectedPath] = React.useState<string | null>(null);
  const selected =
    preview.files.find((file) => file.path === selectedPath) ??
    preview.files.find((file) => file.editable) ??
    preview.files[0];
  return (
    <>
      <div style={s.previewGrid}>
        <div style={s.fileListPane}>
          <div id={FILES_HEADING_ID} style={s.fileListHeading}>
            {t("filesToCreate")}
          </div>
          <ul aria-labelledby={FILES_HEADING_ID} style={s.fileList}>
            {preview.files.map((file) => (
              <li key={file.path}>
                <button
                  type="button"
                  aria-current={file === selected ? "true" : undefined}
                  onClick={() => setSelectedPath(file.path)}
                  style={s.fileButton(file === selected)}
                >
                  <Icon.FileText size={13} style={s.fileIcon} />
                  <span className="mono">{file.path}</span>
                </button>
              </li>
            ))}
            <RunnerEntry runner={preview.runner} />
          </ul>
        </div>
        {selected && (
          <FileViewer
            file={selected}
            workflow={workflow}
            regenerating={regenerating}
            onWorkflowChange={onWorkflowChange}
          />
        )}
      </div>
      <p style={s.requiredCheck}>
        {t.rich("requiredCheck", {
          name: preview.check_name,
          check: (chunks) => <strong className="mono">{chunks}</strong>,
        })}
      </p>
    </>
  );
}
