/* Export to CI wizard: Target → Preview → Configure → Install (AC-3). The wizard owns the step and
   the user's choices; each step is its own component. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { ExportWizardSteps, Modal } from "@devdigest/ui";
import { useActiveRepo } from "@/lib/repo-context";
import { ConfigureStep } from "./ConfigureStep";
import { DiscardEditsNotice } from "./DiscardEditsNotice";
import { GenerationStatus } from "./GenerationStatus";
import { PreviewStep } from "./PreviewStep";
import { useExportDraft } from "./useExportDraft";
import { canContinue, type InstallStepProps, type WizardStep } from "./helpers";
import { WIZARD_STEPS } from "./constants";
import { TargetStep } from "./TargetStep";
import { WizardFooter } from "./WizardFooter";
import { s } from "./styles";

export interface ExportWizardProps {
  /** The agent that is exported. */
  agentId: string;
  agentName: string;
  /** Repository chosen first instead of the active one ("Update CI config"). */
  initialRepoId?: string;
  onClose: () => void;
}

/** Stands in for the Install step until it is built; it receives the props that step needs. */
function InstallPlaceholder({ repo, triggers, postAs, workflow, preview }: InstallStepProps) {
  const t = useTranslations("ci.exportWizard");
  return (
    <p
      data-testid="install-step"
      data-repo={repo.full_name}
      data-triggers={triggers.join(",")}
      data-post-as={postAs}
      data-workflow={workflow}
      data-runner-available={String(preview.runner.available)}
    >
      {t("installPlaceholder")}
    </p>
  );
}

export function ExportWizard({ agentId, agentName, initialRepoId, onClose }: ExportWizardProps) {
  const t = useTranslations("ci.exportWizard");
  const { repos, reposLoaded, activeRepo } = useActiveRepo();
  const draft = useExportDraft({ agentId, repos, initialRepoId, activeRepoId: activeRepo?.id });
  const { choices } = draft;
  const repo = repos.find((candidate) => candidate.id === choices.repoId);
  const [stepIndex, setStepIndex] = React.useState(0);
  const step: WizardStep = WIZARD_STEPS[stepIndex]!;
  const labels = WIZARD_STEPS.map((id) => t(`steps.${id}`));
  const showContinue = step !== "install";
  const continueEnabled = canContinue(step, {
    repoId: choices.repoId,
    triggers: choices.triggers,
    hasPreview: draft.preview !== null && !draft.error,
    generating: draft.generating,
  });

  function goBack() {
    setStepIndex((i) => i - 1);
  }

  function goNext() {
    if (step === "target") draft.start();
    setStepIndex((i) => i + 1);
  }

  return (
    <Modal
      width={720}
      title={t("title")}
      subtitle={t("subtitle", { agentName })}
      onClose={onClose}
      footer={
        <WizardFooter
          showBack={stepIndex > 0}
          showContinue={showContinue}
          continueEnabled={continueEnabled}
          onBack={goBack}
          onContinue={goNext}
        />
      }
    >
      <div style={s.stepsBar}>
        <ExportWizardSteps step={stepIndex} labels={labels} />
      </div>
      <div style={s.body}>
        {draft.hasPendingChange && (
          <DiscardEditsNotice onDiscard={draft.confirmDiscard} onKeep={draft.keepEdits} />
        )}
        {step !== "target" && (
          <GenerationStatus
            generating={draft.generating}
            error={draft.error}
            onRetry={draft.retry}
          />
        )}
        {step === "target" && (
          <TargetStep
            repos={repos}
            reposLoaded={reposLoaded}
            repoId={choices.repoId}
            onRepoChange={(repoId) => draft.changeChoices({ repoId })}
          />
        )}
        {step === "configure" && (
          <ConfigureStep
            choices={choices}
            checkName={draft.preview?.check_name ?? ""}
            onChange={draft.changeChoices}
          />
        )}
        {step === "install" && repo && draft.preview && (
          <InstallPlaceholder
            agentId={agentId}
            agentName={agentName}
            repo={repo}
            triggers={choices.triggers}
            postAs={choices.postAs}
            workflow={draft.workflow}
            preview={draft.preview}
            onBack={goBack}
            onClose={onClose}
          />
        )}
        {step === "preview" && draft.preview && (
          <PreviewStep
            preview={draft.preview}
            workflow={draft.workflow}
            onWorkflowChange={draft.setWorkflow}
          />
        )}
      </div>
    </Modal>
  );
}
