import type {
  CiFile,
  CiPostAs,
  CiPreview,
  CiPreviewInputBody,
  CiTrigger,
  CiWorkflowViolation,
  Repo,
  RunEvent,
} from "@devdigest/shared";
import type { LogLine } from "@devdigest/ui";
import type { CiExportChoices } from "@/lib/hooks";
import { ApiError } from "@/lib/api";
import { CI_TRIGGER_VALUES, SELECTED_TARGET, WIZARD_STEPS } from "./constants";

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
  /** Closes the wizard once the install is done. */
  onClose: () => void;
}

/** How the files are installed (AC-26). */
export type InstallMethod = "open_pr" | "files";

/** Which install path runs: the user's choice, else opening a PR. Without a GitHub token the PR
    cannot be opened, so the zip is the only path (AC-32); while the token status is unknown the
    default stays, and the server refuses with `github_token_missing` if it is absent. */
export function effectiveInstallMethod(
  chosen: InstallMethod | null,
  hasGithubToken: boolean | undefined,
): InstallMethod {
  if (hasGithubToken === false) return "files";
  return chosen ?? "open_pr";
}

/** The installation another agent has in the repository, which the install would replace. */
export interface ReplacedAgent {
  agent_id: string;
  agent_name: string;
}

/** Why an install was refused or failed, classified for the Install step (AC-7, AC-27, AC-31, AC-34). */
export type InstallFailure =
  | { kind: "workflow_rules"; violations: CiWorkflowViolation[] }
  | { kind: "scope_required" }
  | { kind: "token_missing" }
  | { kind: "replace_not_confirmed"; replaces: ReplacedAgent }
  | { kind: "other"; message: string };

/** The failures the step shows as a notice; a replacement to confirm shows as the replace notice. */
export type ShownFailure = Exclude<InstallFailure, { kind: "replace_not_confirmed" }>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** The violations of a `workflow_rules` answer; an entry without a rule and a message is dropped. */
function toViolations(details: unknown): CiWorkflowViolation[] {
  if (!Array.isArray(details)) return [];
  return details.flatMap((entry: unknown) =>
    isRecord(entry) && typeof entry.rule === "string" && typeof entry.message === "string"
      ? [{ rule: entry.rule, message: entry.message } as CiWorkflowViolation]
      : [],
  );
}

/** The agent a `replace_not_confirmed` answer names, or null when the details do not name one. */
function toReplacedAgent(details: unknown): ReplacedAgent | null {
  if (!isRecord(details)) return null;
  const { agent_id, agent_name } = details;
  return typeof agent_id === "string" && typeof agent_name === "string"
    ? { agent_id, agent_name }
    : null;
}

/** Sort a failed install by the API's error code; anything else keeps its message, which for a
    GitHub failure is GitHub's own (AC-34). */
export function classifyInstallError(error: unknown): InstallFailure {
  if (error instanceof ApiError) {
    if (error.code === "workflow_rules") {
      return { kind: "workflow_rules", violations: toViolations(error.details) };
    }
    if (error.code === "workflow_scope_required") return { kind: "scope_required" };
    if (error.code === "github_token_missing") return { kind: "token_missing" };
    const replaces = error.code === "replace_not_confirmed" ? toReplacedAgent(error.details) : null;
    if (replaces) return { kind: "replace_not_confirmed", replaces };
  }
  return { kind: "other", message: error instanceof Error ? error.message : String(error) };
}

/** Whether the Install button is enabled: a replacement must be confirmed first (AC-7), and an
    install that runs or succeeded cannot start again. */
export function canInstall(state: {
  replaces: ReplacedAgent | null;
  confirmed: boolean;
  busy: boolean;
  done: boolean;
}): boolean {
  if (state.busy || state.done) return false;
  return state.replaces === null || state.confirmed;
}

/** The export request for the wizard's choices and the workflow as the user left it. */
export function toExportChoices(
  props: Pick<InstallStepProps, "repo" | "triggers" | "postAs" | "workflow">,
  confirmReplace: boolean,
): CiExportChoices {
  return {
    repo_id: props.repo.id,
    target: SELECTED_TARGET,
    post_as: props.postAs,
    triggers: props.triggers,
    workflow: props.workflow,
    confirm_replace: confirmReplace,
  };
}

/** The live log lines of the progress events (AC-68). */
export function toLogLines(events: readonly RunEvent[]): LogLine[] {
  return events.map((event) => ({ t: event.t, k: event.kind, m: event.msg }));
}

/** The link only when it points at github.com over https, so a link from the API can never run
    script or leave GitHub. */
export function githubLink(url: string | null): string | null {
  if (url === null) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname === "github.com" ? url : null;
  } catch {
    return null;
  }
}

/** How many files the pull request or zip holds: the generated files and the runner bundle. */
export function installedFileCount(preview: CiPreview): number {
  return preview.files.length + (preview.runner.available ? preview.runner.file_count : 0);
}
