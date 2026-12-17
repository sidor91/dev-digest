/* The wizard's choices and the workflow generated from them. The preview is requested when the
   Preview step first opens and again whenever a choice changes (AC-20); when the user edited the
   workflow, the change waits for their answer before the edits are discarded. */
"use client";

import React from "react";
import type { CiPostAs, CiPreview, CiTrigger, Repo } from "@devdigest/shared";
import { useCiPreview } from "@/lib/hooks";
import { DEFAULT_TRIGGERS, POST_AS_VALUES } from "./constants";
import {
  choicesChanged,
  resolveRepoId,
  toPreviewInput,
  workflowEdited,
  workflowText,
  type WizardChoices,
} from "./helpers";

/** A preview needs at least one trigger; with none, Continue is disabled and nothing is requested. */
const canGenerate = (choices: WizardChoices) => choices.triggers.length > 0;

/** The part of the choices a change names; the rest stays. */
type ChoicePatch = Partial<WizardChoices>;

interface Options {
  agentId: string;
  repos: readonly Repo[];
  /** Repository named by the caller, chosen before the active one. */
  initialRepoId?: string;
  activeRepoId?: string | null;
}

export function useExportDraft({ agentId, repos, initialRepoId, activeRepoId }: Options) {
  const previewRequest = useCiPreview(agentId);
  const [chosenRepoId, setChosenRepoId] = React.useState<string | null>(null);
  const [triggers, setTriggers] = React.useState<CiTrigger[]>([...DEFAULT_TRIGGERS]);
  const [postAs, setPostAs] = React.useState<CiPostAs>(POST_AS_VALUES[0]!);
  const [preview, setPreview] = React.useState<CiPreview | null>(null);
  const [workflow, setWorkflow] = React.useState("");
  const [generating, setGenerating] = React.useState(false);
  const [error, setError] = React.useState<Error | null>(null);
  const [pending, setPending] = React.useState<ChoicePatch | null>(null);
  // Only the newest request may fill the state: a slower, older answer is dropped.
  const newest = React.useRef(0);

  const choices: WizardChoices = {
    repoId: resolveRepoId(repos, [chosenRepoId, initialRepoId, activeRepoId]),
    triggers,
    postAs,
  };
  const baseline = preview ? workflowText(preview.files) : "";
  const edited = preview !== null && workflowEdited(workflow, baseline);

  async function generate(next: WizardChoices) {
    const input = toPreviewInput(next);
    if (!input) return;
    const request = ++newest.current;
    setGenerating(true);
    setError(null);
    try {
      const result = await previewRequest.mutateAsync(input);
      if (request !== newest.current) return;
      setPreview(result);
      setWorkflow(workflowText(result.files));
    } catch (e) {
      if (request === newest.current) setError(e as Error);
    } finally {
      if (request === newest.current) setGenerating(false);
    }
  }

  function apply(patch: ChoicePatch) {
    const next = { ...choices, ...patch };
    if (patch.repoId !== undefined) setChosenRepoId(patch.repoId);
    if (patch.triggers) setTriggers(patch.triggers);
    if (patch.postAs) setPostAs(patch.postAs);
    // Nothing was requested yet while the user is still on Target; the Preview step starts it.
    const requested = preview !== null || error !== null || generating;
    if (requested && canGenerate(next)) void generate(next);
  }

  /** Change a choice. A change regenerates the workflow; when the user edited it, the change
      waits in `pending` until they confirm or keep their edits (AC-20). */
  function changeChoices(patch: ChoicePatch) {
    if (!choicesChanged(choices, { ...choices, ...patch })) return;
    if (edited && canGenerate({ ...choices, ...patch })) setPending(patch);
    else apply(patch);
  }

  function confirmDiscard() {
    if (pending) apply(pending);
    setPending(null);
  }

  return {
    choices,
    preview,
    workflow,
    setWorkflow,
    edited,
    generating,
    error,
    /** Generate the files the first time the Preview step opens. */
    start: () => {
      if (!preview && !generating) void generate(choices);
    },
    retry: () => void generate(choices),
    changeChoices,
    hasPendingChange: pending !== null,
    confirmDiscard,
    keepEdits: () => setPending(null),
  };
}
