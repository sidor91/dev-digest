/* Configure run — the /multi-agent-review page: pick a pull request, pick agents, launch them as
   one multi-run (spec SPEC-2026-12-17-multi-agent-review, AC-36 to AC-41). The agent selection
   rules and the launch are shared with the PR page picker (components/multi-agent), so both
   entries behave alike. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { useActiveRepo } from "@/lib/repo-context";
import { useAgents } from "@/lib/hooks/agents";
import { usePulls } from "@/lib/hooks/core";
import { launchEstimate } from "@/components/multi-agent/estimate";
import {
  checkedInListOrder,
  defaultSelection,
  toggleAgent,
} from "@/components/multi-agent/agent-selection";
import { useLaunch } from "@/components/multi-agent/useLaunch";
import { AgentCards } from "./AgentCards";
import { PullRequestStep } from "./PullRequestStep";
import { RunBar } from "./RunBar";
import { Step } from "./Step";
import { enabledAgentIds, canRun, pickablePulls, pickedPullId } from "./helpers";
import { s } from "./styles";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function ConfigureRun() {
  const t = useTranslations("runs.page.configure");
  const { repoId } = useActiveRepo();
  const pullsQuery = usePulls(repoId);
  const agentsQuery = useAgents();
  const [pickedId, setPickedId] = React.useState<string | null>(null);
  // Null until the user changes the selection, so the default follows the loaded agents.
  const [edited, setEdited] = React.useState<Set<string> | null>(null);

  const pulls = pickablePulls(pullsQuery.data);
  const prId = pickedPullId(pulls, pickedId);
  const agents = agentsQuery.data ?? [];
  const checked = edited ?? defaultSelection(agents);
  const agentIds = checkedInListOrder(agents, checked);
  const runnable = canRun({ prId, agentCount: agentIds.length });
  const estimate = launchEstimate(
    agents.filter((agent) => checked.has(agent.id)).map((agent) => agent.estimate),
  );
  const { launch, pending, error } = useLaunch();

  function runReview() {
    // The run button stays disabled until a pull request is picked.
    if (prId === null) return;
    void launch(prId, agentIds);
  }

  return (
    <div style={s.page}>
      <header>
        <h1 style={s.title}>{t("title")}</h1>
        <p style={s.subtitle}>{t("subtitle")}</p>
      </header>
      <Step number={1} title={t("stepPullRequest")}>
        <PullRequestStep
          repoId={repoId}
          pulls={pulls}
          loaded={pullsQuery.isSuccess}
          value={prId}
          onChange={setPickedId}
        />
      </Step>
      <Step
        number={2}
        title={t("stepAgents")}
        action={
          prId && agents.length > 0 ? (
            <button
              type="button"
              style={s.textButton}
              onClick={() => setEdited(enabledAgentIds(agents))}
            >
              {t("selectAll")}
            </button>
          ) : null
        }
      >
        <AgentCards
          agents={agents}
          loaded={agentsQuery.isSuccess}
          pullPicked={prId !== null}
          checked={checked}
          onToggle={(id) => setEdited(toggleAgent(checked, id))}
        />
      </Step>
      <RunBar
        count={agentIds.length}
        runnable={runnable}
        pending={pending}
        estimate={estimate}
        onRun={runReview}
      />
      {error && (
        <div role="alert" style={s.error}>
          {t("launchFailed", { message: errorText(error) })}
        </div>
      )}
    </div>
  );
}
