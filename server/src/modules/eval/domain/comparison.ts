/** A skill as a run copied it, in link order. */
export interface ComparedSkill {
  id: string;
  name: string;
  version: number;
}

/** A case as a run copied it: its saved id and its name at the run's start. */
export interface CaseCopy {
  id: string;
  name: string;
}

/** One stored case-trial: its case's saved id and whether it passed (null when errored). */
export interface CaseTrialPass {
  case_id: string;
  pass: boolean | null;
}

/** The facts of a run a comparison reads. */
export interface ComparedRun {
  id: string;
  started_at: Date;
  trials: number;
  dataset: { fingerprint: string };
  scoring_rule_version: string;
  config: { skills: readonly ComparedSkill[] };
  metrics: {
    recall: number | null;
    precision: number | null;
    grounding_pass_rate: number | null;
    invalid_citations: number;
  };
  cost_usd: number | null;
}

export interface RunDeltas {
  recall: number | null;
  precision: number | null;
  grounding_pass_rate: number | null;
  invalid_citations: number;
  cost_usd: number | null;
}

export interface SkillChange {
  id: string;
  name: string;
  base_version: number | null;
  head_version: number | null;
  /** 1-based position in the run's link order; null when the run did not use the skill. */
  base_position: number | null;
  head_position: number | null;
}

export interface CaseTally {
  passed: number;
  trials: number;
}

export interface CaseChange {
  case_id: string;
  case_name: string;
  /** Null: the case is only in the newer run. */
  base: CaseTally | null;
  /** Null: the case is only in the older run. */
  head: CaseTally | null;
}

/** A run's case copies and stored case-trials, for the case changes of AC-50. */
export interface RunCaseResults {
  trials: number;
  cases: readonly CaseCopy[];
  results: readonly CaseTrialPass[];
}

/** Start order: start time, then id, so runs started in the same millisecond keep one order. */
function startedBefore(a: { id: string; started_at: Date }, b: { id: string; started_at: Date }): boolean {
  const diff = a.started_at.getTime() - b.started_at.getTime();
  return diff !== 0 ? diff < 0 : a.id < b.id;
}

/** AC-49: the older run first (the base), then the newer one (the head). */
export function orderRuns<T extends { id: string; started_at: Date }>(a: T, b: T): [T, T] {
  return startedBefore(b, a) ? [b, a] : [a, b];
}

function difference(base: number | null, head: number | null): number | null {
  return base === null || head === null ? null : head - base;
}

/** AC-49: head minus base; null where either side is null ("—") or the cost is unknown. */
export function runDeltas(base: ComparedRun, head: ComparedRun): RunDeltas {
  return {
    recall: difference(base.metrics.recall, head.metrics.recall),
    precision: difference(base.metrics.precision, head.metrics.precision),
    grounding_pass_rate: difference(base.metrics.grounding_pass_rate, head.metrics.grounding_pass_rate),
    invalid_citations: head.metrics.invalid_citations - base.metrics.invalid_citations,
    cost_usd: difference(base.cost_usd, head.cost_usd),
  };
}

/**
 * AC-49: the skills whose id, version or position differ, in the newer run's
 * order and then the older run's, each named as the newer run copied it.
 */
export function skillChanges(base: readonly ComparedSkill[], head: readonly ComparedSkill[]): SkillChange[] {
  const position = (skills: readonly ComparedSkill[], id: string) => {
    const index = skills.findIndex((skill) => skill.id === id);
    return index < 0 ? null : index + 1;
  };
  const ids = [...new Set([...head, ...base].map((skill) => skill.id))];
  return ids.flatMap((id) => {
    const before = base.find((skill) => skill.id === id);
    const after = head.find((skill) => skill.id === id);
    const change: SkillChange = {
      id,
      name: (after ?? before)!.name,
      base_version: before?.version ?? null,
      head_version: after?.version ?? null,
      base_position: position(base, id),
      head_position: position(head, id),
    };
    const same = change.base_version === change.head_version && change.base_position === change.head_position;
    return same ? [] : [change];
  });
}

function tally(run: RunCaseResults, caseId: string): CaseTally | null {
  if (!run.cases.some((copy) => copy.id === caseId)) return null;
  const passed = run.results.filter((result) => result.case_id === caseId && result.pass === true).length;
  return { passed, trials: run.trials };
}

/**
 * AC-50: every case whose number of passed trials differs between the runs,
 * matched by its saved case id, as passed trials of the run's trials. A case
 * copied by one run only has no tally on the other side. The name is the
 * case's current one (spec, Edge cases: an edited case), or for a deleted
 * case the name the newer run that has it copied. Errored trials are not passed.
 */
export function caseChanges(
  base: RunCaseResults,
  head: RunCaseResults,
  currentNames: ReadonlyMap<string, string>,
): CaseChange[] {
  const copies = [...head.cases, ...base.cases];
  const ids = [...new Set(copies.map((copy) => copy.id))];
  return ids.flatMap((caseId) => {
    const before = tally(base, caseId);
    const after = tally(head, caseId);
    if (before !== null && after !== null && before.passed === after.passed) return [];
    const copied = copies.find((copy) => copy.id === caseId)!.name;
    return [{ case_id: caseId, case_name: currentNames.get(caseId) ?? copied, base: before, head: after }];
  });
}

export type PromoteState = 'available' | 'already_current' | 'skill_missing';

/** The agent fields and skill links a Promote sets (AC-53). */
export interface PromotableConfig {
  provider: string;
  model: string;
  system_prompt: string;
  strategy: string;
}

/** The agent as it is now: its fields and all its skill links in link order. */
export interface CurrentAgentConfig extends PromotableConfig {
  links: readonly { skill_id: string; enabled: boolean }[];
}

/**
 * The Promote button of a run. AC-56: `skill_missing` when a skill the run
 * used no longer exists. AC-54: `already_current` when the provider, model,
 * system prompt and strategy equal the agent's, and its skill links are
 * exactly the run's skills, enabled, in the run's order, since Promote sets
 * them so and removes other links (AC-53). Otherwise `available`.
 */
export function promoteState(
  run: PromotableConfig & { skills: readonly { id: string }[] },
  current: CurrentAgentConfig,
  existingSkillIds: ReadonlySet<string>,
): PromoteState {
  if (run.skills.some((skill) => !existingSkillIds.has(skill.id))) return 'skill_missing';
  const sameFields =
    run.provider === current.provider &&
    run.model === current.model &&
    run.system_prompt === current.system_prompt &&
    run.strategy === current.strategy;
  const sameLinks =
    run.skills.length === current.links.length &&
    current.links.every((link, index) => link.enabled && link.skill_id === run.skills[index]!.id);
  return sameFields && sameLinks ? 'already_current' : 'available';
}
