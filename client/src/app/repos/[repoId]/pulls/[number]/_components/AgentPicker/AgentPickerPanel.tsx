/* The open agent picker: the agents to check and the multi-run launch (AC-29 to AC-32, AC-34). */
"use client";

import React from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Button, Icon } from "@devdigest/ui";
import { useAgents } from "@/lib/hooks/agents";
import {
  MAX_AGENTS_PER_RUN,
  checkedInListOrder,
  defaultSelection,
  exceedsAgentLimit,
  toggleAgent,
} from "@/components/multi-agent/agent-selection";
import type { useLaunch } from "@/components/multi-agent/useLaunch";
import { AgentOption } from "./AgentOption";
import { s } from "./styles";

const AGENTS_HREF = "/agents";

function NoAgents() {
  const t = useTranslations("prReview.runReview");
  return (
    <div style={s.empty}>
      <span>{t("noAgents")}</span>
      <Link href={AGENTS_HREF}>{t("createAgent")}</Link>
    </div>
  );
}

function MergedWarning() {
  const t = useTranslations("prReview.runReview");
  return (
    <div style={s.warning}>
      <Icon.AlertTriangle size={13} style={{ color: "var(--warn)", flexShrink: 0 }} />
      {t("mergedWarning")}
    </div>
  );
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function AgentPickerPanel({
  prId,
  warnMerged,
  headingId,
  launcher,
}: {
  prId: string;
  warnMerged: boolean;
  headingId: string;
  /** Owned by `AgentPicker`, so the launch state survives closing and reopening the panel. */
  launcher: ReturnType<typeof useLaunch>;
}) {
  const t = useTranslations("prReview.runReview");
  const { data: agents } = useAgents();
  const { launch, pending, error } = launcher;
  // Null until the user changes the selection, so the default follows the loaded agents.
  const [edited, setEdited] = React.useState<Set<string> | null>(null);

  const list = agents ?? [];
  const noAgents = agents?.length === 0;
  const checked = edited ?? defaultSelection(list);
  const agentIds = checkedInListOrder(list, checked);
  const overLimit = exceedsAgentLimit(agentIds.length);

  return (
    <>
      <div style={s.header}>
        <span id={headingId} style={s.heading}>
          {t("pickAgents")}
        </span>
        {!noAgents && (
          <button type="button" style={s.clear} onClick={() => setEdited(new Set())}>
            {t("clear")}
          </button>
        )}
      </div>
      {warnMerged && <MergedWarning />}
      {noAgents && <NoAgents />}
      {!noAgents && (
        <ul style={s.list}>
          {list.map((agent) => (
            <AgentOption
              key={agent.id}
              agent={agent}
              checked={checked.has(agent.id)}
              onToggle={(id) => setEdited(toggleAgent(checked, id))}
            />
          ))}
        </ul>
      )}
      {!noAgents && (
        <div style={s.runRow}>
          <div style={s.divider} />
          <Button
            type="button"
            kind="primary"
            size="sm"
            icon="Users"
            full
            disabled={agentIds.length === 0 || overLimit}
            loading={pending}
            onClick={() => void launch(prId, agentIds)}
          >
            {t("runMulti", { count: agentIds.length })}
          </Button>
          {overLimit && (
            <div style={s.limitNote}>{t("tooManyAgents", { max: MAX_AGENTS_PER_RUN })}</div>
          )}
        </div>
      )}
      {error && (
        <div role="alert" style={s.error}>
          {t("launchFailed", { message: errorText(error) })}
        </div>
      )}
      <div style={s.divider} />
      <Link href={AGENTS_HREF} style={s.link}>
        <Icon.Settings size={14} style={{ color: "var(--text-muted)", flexShrink: 0 }} />
        {t("configureAgents")}
      </Link>
    </>
  );
}
