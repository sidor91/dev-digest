/* AgentPicker — the PR page "Run Review" control. Opens a picker of the workspace's agents and
   launches the checked ones as one multi-run (spec SPEC-2026-12-17-multi-agent-review, AC-29 to
   AC-34). Replaces the old one-or-all RunReviewDropdown. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Button } from "@devdigest/ui";
import { useLaunch } from "@/components/multi-agent/useLaunch";
import { AgentPickerPanel } from "./AgentPickerPanel";
import { s } from "./styles";

export function AgentPicker({
  prId,
  warnMerged = false,
}: {
  prId: string;
  /** The pull request is merged or closed: dim the trigger and warn, but still allow (AC-32). */
  warnMerged?: boolean;
}) {
  const t = useTranslations("prReview.runReview");
  const [open, setOpen] = React.useState(false);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const triggerRef = React.useRef<HTMLSpanElement>(null);
  const headingId = React.useId();
  // Held here, not in the panel: closing the picker unmounts the panel, and a reopened panel must
  // still see a launch whose results page is loading, or a second click starts a second paid run.
  const launcher = useLaunch();

  // Close on a click outside the picker, like the shared Dropdown.
  React.useEffect(() => {
    if (!open) return;
    const closeOutside = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", closeOutside);
    return () => document.removeEventListener("mousedown", closeOutside);
  }, [open]);

  function closeOnEscape(event: React.KeyboardEvent) {
    if (event.key !== "Escape") return;
    setOpen(false);
    triggerRef.current?.querySelector("button")?.focus();
  }

  return (
    <div ref={rootRef} style={s.root} onKeyDown={closeOnEscape}>
      <span
        ref={triggerRef}
        title={warnMerged ? t("mergedTooltip") : undefined}
        style={warnMerged ? s.mergedTrigger : undefined}
      >
        <Button
          type="button"
          kind="primary"
          size="sm"
          icon="Sparkles"
          iconRight="ChevronDown"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen((wasOpen) => !wasOpen)}
        >
          {t("runReview")}
        </Button>
      </span>
      {open && (
        <div role="dialog" aria-labelledby={headingId} style={s.panel}>
          <AgentPickerPanel
            prId={prId}
            warnMerged={warnMerged}
            headingId={headingId}
            launcher={launcher}
          />
        </div>
      )}
    </div>
  );
}
