/**
 * The safety rules a submitted workflow must keep before either install path
 * (AC-27). Works on the parsed document; the YAML codec in infrastructure
 * reports unparsable text as `valid_yaml`. Every broken rule is reported once,
 * in the order of `WORKFLOW_RULES`, with the offending places in its message.
 */

export type WorkflowRule =
  | 'valid_yaml'
  | 'no_pull_request_target'
  | 'permissions'
  | 'pinned_actions'
  | 'no_expressions_in_run';

export interface WorkflowViolation {
  rule: WorkflowRule;
  message: string;
}

/** Same values and order as the contract `CiWorkflowRule` (pinned by `server/test/ci-workflow-rules.test.ts`). */
export const WORKFLOW_RULES: readonly WorkflowRule[] = [
  'valid_yaml',
  'no_pull_request_target',
  'permissions',
  'pinned_actions',
  'no_expressions_in_run',
];

const RULE_TEXT: Record<WorkflowRule, string> = {
  valid_yaml: 'The workflow must be valid YAML with a mapping at the top level.',
  no_pull_request_target: 'The workflow must not use the pull_request_target trigger.',
  permissions:
    'Permissions must be exactly contents: read and pull-requests: write at workflow level, with no job-level permissions.',
  pinned_actions: 'Every external action must be pinned to a full 40-character commit SHA.',
  no_expressions_in_run: 'No run script may contain a ${{ }} expression; pass values through env instead.',
};

const PINNED = /^[^@\s]+@[0-9a-f]{40}$/;
const MAX_DETAIL = 120;

type Mapping = Record<string, unknown>;

function isRecord(value: unknown): value is Mapping {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** User text quoted in a message, shortened so a hostile file cannot make the answer huge. */
function quote(text: string): string {
  const short = text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL)}…` : text;
  return JSON.stringify(short);
}

function usesPullRequestTarget(on: unknown): boolean {
  if (on === 'pull_request_target') return true;
  if (Array.isArray(on)) return on.includes('pull_request_target');
  return isRecord(on) && Object.hasOwn(on, 'pull_request_target');
}

function permissionsProblems(doc: Mapping, jobs: [string, Mapping][]): string[] {
  const problems: string[] = [];
  const top = doc.permissions;
  const exact =
    isRecord(top) &&
    Object.keys(top).length === 2 &&
    top.contents === 'read' &&
    top['pull-requests'] === 'write';
  if (!exact) problems.push('workflow-level permissions differ');
  for (const [name, job] of jobs) {
    if (Object.hasOwn(job, 'permissions')) problems.push(`job ${quote(name)} sets its own permissions`);
  }
  return problems;
}

function steps(job: Mapping): [number, Mapping][] {
  if (!Array.isArray(job.steps)) return [];
  return job.steps.flatMap((step, i): [number, Mapping][] => (isRecord(step) ? [[i, step]] : []));
}

function stepLabel(jobName: string, index: number, step: Mapping): string {
  const name = typeof step.name === 'string' ? ` ${quote(step.name)}` : '';
  return `step ${index + 1}${name} of job ${quote(jobName)}`;
}

function isPinned(uses: unknown): boolean {
  return typeof uses === 'string' && (uses.startsWith('./') || PINNED.test(uses));
}

function unpinnedUses(jobs: [string, Mapping][]): string[] {
  const found: string[] = [];
  const describe = (uses: unknown, where: string) =>
    `${typeof uses === 'string' ? quote(uses) : 'a value that is not text'} in ${where}`;
  for (const [name, job] of jobs) {
    if (Object.hasOwn(job, 'uses') && !isPinned(job.uses)) found.push(describe(job.uses, `job ${quote(name)}`));
    for (const [i, step] of steps(job)) {
      if (Object.hasOwn(step, 'uses') && !isPinned(step.uses)) found.push(describe(step.uses, stepLabel(name, i, step)));
    }
  }
  return found;
}

function runsWithExpressions(jobs: [string, Mapping][]): string[] {
  const found: string[] = [];
  for (const [name, job] of jobs) {
    for (const [i, step] of steps(job)) {
      if (typeof step.run === 'string' && step.run.includes('${{')) found.push(stepLabel(name, i, step));
    }
  }
  return found;
}

function violation(rule: WorkflowRule, details: string[] = []): WorkflowViolation {
  const suffix = details.length > 0 ? ` Found: ${details.join('; ')}.` : '';
  return { rule, message: `${RULE_TEXT[rule]}${suffix}` };
}

export function checkWorkflowRules(parsed: unknown): WorkflowViolation[] {
  if (!isRecord(parsed)) return [violation('valid_yaml')];

  const jobs = isRecord(parsed.jobs)
    ? Object.entries(parsed.jobs).flatMap(([name, job]): [string, Mapping][] => (isRecord(job) ? [[name, job]] : []))
    : [];
  // A YAML 1.1 reader turns the key `on` into `true`; check both spellings.
  const triggers = [parsed.on, parsed.true];

  const found: WorkflowViolation[] = [];
  if (triggers.some(usesPullRequestTarget)) found.push(violation('no_pull_request_target'));
  const permissions = permissionsProblems(parsed, jobs);
  if (permissions.length > 0) found.push(violation('permissions', permissions));
  const unpinned = unpinnedUses(jobs);
  if (unpinned.length > 0) found.push(violation('pinned_actions', unpinned));
  const expressions = runsWithExpressions(jobs);
  if (expressions.length > 0) found.push(violation('no_expressions_in_run', expressions));
  return found;
}
