import type {
  CiFile,
  CiPostAs,
  CiPreview,
  CiPreviewInputBody,
  CiTrigger,
  Repo,
} from "@devdigest/shared";
import { CI_TRIGGER_VALUES, WIZARD_STEPS } from "./constants";

/** The triggers in the canonical order, without duplicates. */
function canonicalTriggers(triggers: readonly CiTrigger[]): CiTrigger[] {
  return CI_TRIGGER_VALUES.filter((value) => triggers.includes(value));
}

/** Add or remove a trigger, keeping the canonical order. */
export function toggleTrigger(current: readonly CiTrigger[], trigger: CiTrigger): CiTrigger[] {
  const next = current.includes(trigger)
    ? current.filter((value) => value !== trigger)
    : [...current, trigger];
  return canonicalTriggers(next);
}

/** What the user chose in the wizard; the workflow is generated from these (AC-20). */
export interface WizardChoices {
  repoId: string | null;
  triggers: CiTrigger[];
  postAs: CiPostAs;
}

/** True when a choice that the workflow is generated from differs. The trigger order is ignored,
    because the generated workflow lists them in the canonical order anyway. */
export function choicesChanged(before: WizardChoices, after: WizardChoices): boolean {
  return (
    before.repoId !== after.repoId ||
    before.postAs !== after.postAs ||
    canonicalTriggers(before.triggers).join() !== canonicalTriggers(after.triggers).join()
  );
}

/** True when the user changed the workflow text after it was generated (AC-20). */
export function workflowEdited(current: string, generated: string): boolean {
  return current !== generated;
}

export type WizardStep = (typeof WIZARD_STEPS)[number];

/** The facts `canContinue` decides from. */
export interface ContinueState {
  repoId: string | null;
  triggers: readonly CiTrigger[];
  /** The preview of the current choices is loaded. */
  hasPreview: boolean;
  /** A preview request is running. */
  generating: boolean;
}

/** Whether Continue is enabled on a step. The Install step has its own button. */
export function canContinue(step: WizardStep, state: ContinueState): boolean {
  if (step === "target") return state.repoId !== null;
  if (step === "install") return false;
  const ready = state.hasPreview && !state.generating;
  return step === "configure" ? ready && state.triggers.length > 0 : ready;
}

/** The preview request for the current choices, or null while no repository is chosen. */
export function toPreviewInput(choices: WizardChoices): CiPreviewInputBody | null {
  if (choices.repoId === null) return null;
  return { repo_id: choices.repoId, triggers: choices.triggers, post_as: choices.postAs };
}

/** The text of the one editable file, the workflow; empty when the files have none. */
export function workflowText(files: readonly CiFile[]): string {
  return files.find((file) => file.editable)?.contents ?? "";
}

export type SizeUnit = "byte" | "kilobyte" | "megabyte";

/** A byte count as an amount and the largest unit that keeps it at or above 1, for the runner
    entry ("12 files · 1.5 MB"). Decimal units, as `Intl` names them. */
export function sizeInUnit(bytes: number): { amount: number; unit: SizeUnit } {
  if (bytes >= 1_000_000) return { amount: bytes / 1_000_000, unit: "megabyte" };
  if (bytes >= 1_000) return { amount: bytes / 1_000, unit: "kilobyte" };
  return { amount: bytes, unit: "byte" };
}

/** The repository the wizard works on: the first candidate (the user's choice, the repository the
    caller names, the active one) that is still among the repositories, else the first
    repository, else null when none was added (AC-5, AC-6). */
export function resolveRepoId(
  repos: readonly { id: string }[],
  candidates: readonly (string | null | undefined)[],
): string | null {
  const found = candidates.find((id) => id != null && repos.some((repo) => repo.id === id));
  return found ?? repos[0]?.id ?? null;
}

/** What the wizard hands to the Install step: everything an export request needs, resolved. The
    Install step turns it into a `CiExportChoices` request and owns what happens next. */
export interface InstallStepProps {
  agentId: string;
  agentName: string;
  repo: Repo;
  triggers: CiTrigger[];
  postAs: CiPostAs;
  /** The workflow text as the user left it, edited or not. */
  workflow: string;
  /** The generated files; `runner.available` and `replaces` decide what Install may do. */
  preview: CiPreview;
  onBack: () => void;
  onClose: () => void;
}
