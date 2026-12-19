/* PromptBlock — one labelled, collapsible prompt segment with copy + fullscreen
   actions; fullscreen opens PromptModalBody in a Modal. When `children` are
   given, expanding shows them instead of the raw text; copy and fullscreen
   still use `text`. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Button, Icon, Modal } from "@devdigest/ui";
import { s } from "../../styles";
import { PromptModalBody } from "../PromptModalBody";

const miniBtnStyle: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  padding: 4,
  borderRadius: 5,
  border: "1px solid var(--border)",
  background: "var(--bg-elevated)",
  color: "var(--text-muted)",
  cursor: "pointer",
};

export function PromptBlock({
  label,
  text,
  color,
  detail,
  children,
}: {
  label: string;
  text: string;
  color: string;
  detail?: string;
  children?: React.ReactNode;
}) {
  const t = useTranslations("runs");
  const [open, setOpen] = React.useState(false);
  const [full, setFull] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(text || "");
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };
  return (
    <div style={s.promptRow}>
      <div style={s.promptHead}>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          style={s.promptExpand}
        >
          <span aria-hidden="true" style={s.promptDot(color)} />
          <span style={s.promptLabel}>{label}</span>
          {detail && <span style={s.promptDetail}>{detail}</span>}
          <span aria-hidden="true" style={s.promptToggle}>
            {open ? t("trace.collapse") : t("trace.expand")}
          </span>
        </button>
        <button
          type="button"
          title={t("trace.prompt.copy")}
          aria-label={t("trace.prompt.copy")}
          onClick={copy}
          style={miniBtnStyle}
        >
          {copied ? <Icon.Check size={12} /> : <Icon.Copy size={12} />}
        </button>
        <button
          type="button"
          title={t("trace.prompt.fullscreen")}
          aria-label={t("trace.prompt.fullscreen")}
          onClick={() => setFull(true)}
          style={miniBtnStyle}
        >
          <Icon.ExternalLink size={12} />
        </button>
      </div>
      {open && children != null && <div style={s.promptChildren}>{children}</div>}
      {open && children == null && (
        <pre className="mono" style={s.promptPre}>
          {text || "—"}
        </pre>
      )}
      {full && (
        <Modal
          width={1200}
          title={label}
          onClose={() => setFull(false)}
          footer={
            <Button kind="secondary" size="sm" icon={copied ? "Check" : "Copy"} onClick={copy}>
              {copied ? t("drawer.copied") : t("trace.prompt.copy")}
            </Button>
          }
        >
          <PromptModalBody text={text} />
        </Modal>
      )}
    </div>
  );
}
