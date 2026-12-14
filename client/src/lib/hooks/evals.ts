/* hooks/evals.ts — React Query hooks for eval cases, runs, comparison and dashboards
   (SPEC-2026-12-13-eval-pipeline, EP API).
   Every response is validated with the zod-only contract module: Next.js webpack cannot
   resolve the `.js` re-exports of the vendored `@devdigest/shared` index. */
"use client";

import {
  hashKey,
  useMutation,
  useQuery,
  useQueryClient,
  type Query,
  type QueryClient,
} from "@tanstack/react-query";
import { z } from "zod";
import {
  EvalAgentDashboard,
  EvalCase,
  EvalCaseDraft,
  EvalCaseListItem,
  EvalCaseResult,
  type EvalCaseInput,
  EvalComparison,
  EvalDashboardOverview,
  EvalRun,
  EvalRunAllResponse,
  EvalRunDetail,
  EvalRunEstimate,
} from "@devdigest/shared/contracts/eval";
import { Agent } from "@devdigest/shared/contracts/knowledge";
import { api, ApiError } from "../api";
import { contextAttachmentKeys, projectContextLists } from "./project-context";
import { skillStatsKey } from "./skills";

/** How often a view with a queued or running run is read again (EP AC-35). */
export const EVAL_RUN_POLL_MS = 2000;

/** A history or dashboard period, in days (EP AC-61); the server's default is 30. */
export type EvalPeriodDays = 7 | 30 | 90;
export const DEFAULT_EVAL_PERIOD_DAYS: EvalPeriodDays = 30;

/** Query identities of the eval views. Every key starts with "eval", so `evalKeys.all` matches them all. */
export const evalKeys = {
  all: ["eval"] as const,
  cases: (agentId: string | null | undefined) => ["eval", "cases", agentId] as const,
  case: (caseId: string | null | undefined) => ["eval", "case", caseId] as const,
  drafts: ["eval", "draft"] as const,
  draft: (findingId: string | null | undefined) => ["eval", "draft", findingId] as const,
  allRuns: ["eval", "runs"] as const,
  agentRuns: (agentId: string | null | undefined) => ["eval", "runs", agentId] as const,
  runs: (agentId: string | null | undefined, days: EvalPeriodDays) =>
    ["eval", "runs", agentId, days] as const,
  runDetails: ["eval", "run"] as const,
  run: (runId: string | null | undefined) => ["eval", "run", runId] as const,
  comparisons: ["eval", "compare"] as const,
  comparison: (baseId: string | null | undefined, headId: string | null | undefined) =>
    ["eval", "compare", baseId, headId] as const,
  overviews: ["eval", "dashboard"] as const,
  overview: (days: EvalPeriodDays) => ["eval", "dashboard", days] as const,
  allAgentDashboards: ["eval", "agent-dashboard"] as const,
  agentDashboards: (agentId: string | null | undefined) =>
    ["eval", "agent-dashboard", agentId] as const,
  agentDashboard: (agentId: string | null | undefined, days: EvalPeriodDays) =>
    ["eval", "agent-dashboard", agentId, days] as const,
  estimates: ["eval", "estimate"] as const,
  agentEstimates: (agentId: string | null | undefined) =>
    ["eval", "estimate", "agent", agentId] as const,
  allEstimates: ["eval", "estimate", "all"] as const,
  estimate: (agentId: string | null | undefined, trials: number) =>
    ["eval", "estimate", "agent", agentId, trials] as const,
  allEstimate: (trials: number) => ["eval", "estimate", "all", trials] as const,
};

const enc = encodeURIComponent;

/** The error codes the eval routes answer with (EP API), as `ApiError.code`. */
const EVAL_ERROR_CODES = [
  "name_taken",
  "validation_error",
  "finding_undecided",
  "agent_missing",
  "run_active",
  "no_cases",
  "already_current",
  "skill_missing",
  "different_agents",
] as const;

/** Why an eval request failed, as the UI names it: a code of `EVAL_ERROR_CODES`, `rate_limited`
    (429), `not_found` (404), or `unknown` for anything else, including an unreachable engine. */
export const EVAL_FAILURE_CODES = [
  ...EVAL_ERROR_CODES,
  "rate_limited",
  "not_found",
  "unknown",
] as const;
export type EvalFailureCode = (typeof EVAL_FAILURE_CODES)[number];

/** Map a failed eval request to its failure code. The status decides 429 and 404, because the
    rate limiter answers with the generic `internal_error` code. Per-row 422 reasons and the
    missing skills of a 409 stay in `ApiError.details`. */
export function evalFailureCode(error: unknown): EvalFailureCode {
  if (!(error instanceof ApiError)) return "unknown";
  if (error.status === 429) return "rate_limited";
  if (error.status === 404) return "not_found";
  return EVAL_ERROR_CODES.find((code) => code === error.code) ?? "unknown";
}

/** True for a run that has not finished yet: `queued` or `running`. */
export function isRunActive(run: Pick<EvalRun, "status">): boolean {
  return run.status === "queued" || run.status === "running";
}

/** GET a route and validate the body against its contract; a mismatch fails the query. */
async function read<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, path: string): Promise<T> {
  return schema.parse(await api.get<unknown>(path));
}

/** The runs a view shows; null stands for "no run" (an agent without a latest run). */
type RunsOf<T> = (data: T) => readonly (EvalRun | null)[];

/** True for a shown run that is queued or running; null is "no run". */
function isShownRunActive(run: EvalRun | null): run is EvalRun {
  return run !== null && isRunActive(run);
}

/** Agents with a run that was active in `before` and has finished in `after`. A run seen only
    after it finished is not reported: nothing was waiting for it. */
export function agentsWithFinishedRuns(
  before: readonly (EvalRun | null)[],
  after: readonly (EvalRun | null)[],
): string[] {
  const activeBefore = new Set(before.filter(isShownRunActive).map((run) => run.id));
  const finished = after.filter(
    (run): run is EvalRun => run !== null && activeBefore.has(run.id) && !isRunActive(run),
  );
  return [...new Set(finished.map((run) => run.agent_id))];
}

/** Marks stale the views of `agentId` built from finished runs: the case results (EP AC-57), the
    estimates (EP AC-22), the history and dashboards, and the overview. `except` is the query that
    saw the finish; it already holds the new data and must not be re-read by its own refresh. */
function refreshAfterRunFinished(qc: QueryClient, agentId: string, except: string) {
  const others = { predicate: (query: Query) => query.queryHash !== except };
  for (const queryKey of [
    evalKeys.cases(agentId),
    evalKeys.agentEstimates(agentId),
    evalKeys.allEstimates,
    evalKeys.agentRuns(agentId),
    evalKeys.agentDashboards(agentId),
    evalKeys.overviews,
  ]) {
    void qc.invalidateQueries({ queryKey, ...others });
  }
}

/** A read of a view that shows runs. While one of them is queued or running it is read every
    `EVAL_RUN_POLL_MS` (EP AC-35); when a read shows that one finished, the views built from
    finished runs are refreshed. */
function useRunsView<T>(options: {
  queryKey: readonly unknown[];
  read: () => Promise<T>;
  runsOf: RunsOf<T>;
  enabled?: boolean;
}) {
  const qc = useQueryClient();
  const { queryKey, runsOf } = options;
  return useQuery({
    queryKey,
    queryFn: async () => {
      const previous = qc.getQueryData<T>(queryKey);
      const next = await options.read();
      if (previous !== undefined) {
        const finished = agentsWithFinishedRuns(runsOf(previous), runsOf(next));
        for (const agentId of finished) refreshAfterRunFinished(qc, agentId, hashKey(queryKey));
      }
      return next;
    },
    enabled: options.enabled,
    refetchInterval: (query) => {
      const data = query.state.data;
      const active = data !== undefined && runsOf(data).some(isShownRunActive);
      return active ? EVAL_RUN_POLL_MS : false;
    },
  });
}

/** The agent's eval cases, each with its result in the latest finished run (EP AC-57). */
export function useEvalCases(agentId: string | null | undefined) {
  return useQuery({
    queryKey: evalKeys.cases(agentId),
    queryFn: () => read(z.array(EvalCaseListItem), `/agents/${enc(agentId!)}/eval-cases`),
    enabled: !!agentId,
  });
}

/** One saved eval case, for the case editor. */
export function useEvalCase(caseId: string | null | undefined) {
  return useQuery({
    queryKey: evalKeys.case(caseId),
    queryFn: () => read(EvalCase, `/eval-cases/${enc(caseId!)}`),
    enabled: !!caseId,
  });
}

/** Editor content drafted from a finding; nothing is saved (EP AC-2..AC-9). A 409 names why
    no draft exists (`finding_undecided`, `agent_missing`); read it with `evalFailureCode`. */
export function useEvalCaseDraft(findingId: string | null | undefined) {
  return useQuery({
    queryKey: evalKeys.draft(findingId),
    queryFn: () => read(EvalCaseDraft, `/findings/${enc(findingId!)}/eval-case-draft`),
    enabled: !!findingId,
  });
}

/** The agent's runs that started in the period, newest first (EP AC-46). */
export function useEvalRuns(
  agentId: string | null | undefined,
  days: EvalPeriodDays = DEFAULT_EVAL_PERIOD_DAYS,
) {
  return useRunsView({
    queryKey: evalKeys.runs(agentId, days),
    read: () => read(z.array(EvalRun), `/agents/${enc(agentId!)}/eval-runs?days=${days}`),
    runsOf: (runs) => runs,
    enabled: !!agentId,
  });
}

/** One run with its case-trial results. */
export function useEvalRun(runId: string | null | undefined) {
  return useRunsView({
    queryKey: evalKeys.run(runId),
    read: () => read(EvalRunDetail, `/eval-runs/${enc(runId!)}`),
    runsOf: (run) => [run],
    enabled: !!runId,
  });
}

/** Two runs of one agent side by side (EP AC-48..AC-56); waits until both are chosen. */
export function useEvalComparison(
  baseId: string | null | undefined,
  headId: string | null | undefined,
) {
  return useQuery({
    queryKey: evalKeys.comparison(baseId, headId),
    queryFn: () =>
      read(EvalComparison, `/eval-runs/compare?base=${enc(baseId!)}&head=${enc(headId!)}`),
    enabled: !!baseId && !!headId,
  });
}

/** The Eval Dashboard: every agent with a case or a run, and the recent runs (EP AC-59). */
export function useEvalDashboard(days: EvalPeriodDays = DEFAULT_EVAL_PERIOD_DAYS) {
  return useRunsView({
    queryKey: evalKeys.overview(days),
    read: () => read(EvalDashboardOverview, `/eval-dashboard?days=${days}`),
    // An agent's latest run may be active too (EP AC-59 shows its status).
    runsOf: (data) => [...data.recent_runs, ...data.agents.map((agent) => agent.latest)],
  });
}

/** One agent's dashboard: latest results, banner, trend and runs (EP AC-61..AC-67). */
export function useAgentEvalDashboard(
  agentId: string | null | undefined,
  days: EvalPeriodDays = DEFAULT_EVAL_PERIOD_DAYS,
) {
  return useRunsView({
    queryKey: evalKeys.agentDashboard(agentId, days),
    read: () => read(EvalAgentDashboard, `/agents/${enc(agentId!)}/eval-dashboard?days=${days}`),
    runsOf: (data) => data.runs,
    enabled: !!agentId,
  });
}

/** What a run of the agent would make and cost, for the confirmation (EP AC-22).
    A null `estimated_cost_usd` is shown as "Estimate unavailable". */
export function useEvalRunEstimate(agentId: string | null | undefined, trials: number) {
  return useQuery({
    queryKey: evalKeys.estimate(agentId, trials),
    queryFn: () =>
      read(EvalRunEstimate, `/agents/${enc(agentId!)}/eval-runs/estimate?trials=${trials}`),
    enabled: !!agentId,
  });
}

/** The same over the agents "Run all agents" would start (EP AC-22). */
export function useEvalRunAllEstimate(trials: number) {
  return useQuery({
    queryKey: evalKeys.allEstimate(trials),
    queryFn: () => read(EvalRunEstimate, `/eval-runs/all/estimate?trials=${trials}`),
  });
}

// ---- Case mutations ----

/** The case editor shows these refusals of a save or trial on its fields and rows (EP AC-12..AC-15),
    so the global mutation toast (`createAppQueryClient`) skips them. */
const CASE_FORM_ERRORS = { inlineErrorCodes: ["name_taken", "validation_error"] };

/** Marks stale every view that shows a case of the agent: its case list, the drafts' existing
    cases (EP AC-9), the estimates (case count, EP AC-22), the overview (agents with a case,
    EP AC-59), run details (`case_deleted`) and comparisons (current case names). */
function refreshCaseViews(qc: QueryClient, agentId: string) {
  for (const queryKey of [
    evalKeys.cases(agentId),
    evalKeys.drafts,
    evalKeys.agentEstimates(agentId),
    evalKeys.allEstimates,
    evalKeys.overviews,
    evalKeys.runDetails,
    evalKeys.comparisons,
  ]) {
    // Not awaited or returned: TanStack Query would hold `mutateAsync` until every re-read answers.
    void qc.invalidateQueries({ queryKey });
  }
}

/** Save new editor content as a case of the agent (EP AC-5). A 409 `name_taken` or a 422
    `validation_error` with per-row `details` rejects the call and changes nothing. */
export function useCreateEvalCase(agentId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: EvalCaseInput) =>
      EvalCase.parse(await api.post<unknown>(`/agents/${enc(agentId)}/eval-cases`, input)),
    meta: CASE_FORM_ERRORS,
    onSuccess: (saved) => {
      qc.setQueryData(evalKeys.case(saved.id), saved);
      refreshCaseViews(qc, agentId);
    },
  });
}

/** Replace a saved case with the editor content; errors as in `useCreateEvalCase`. */
export function useUpdateEvalCase() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, input }: { id: string; input: EvalCaseInput }) =>
      EvalCase.parse(await api.put<unknown>(`/eval-cases/${enc(id)}`, input)),
    meta: CASE_FORM_ERRORS,
    onSuccess: (saved) => {
      qc.setQueryData(evalKeys.case(saved.id), saved);
      refreshCaseViews(qc, saved.agent_id);
    },
  });
}

/** Delete a case of the agent (EP AC-19). */
export function useDeleteEvalCase(agentId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (caseId: string) => api.del<{ ok: true }>(`/eval-cases/${enc(caseId)}`),
    onSuccess: (_answer, caseId) => {
      qc.removeQueries({ queryKey: evalKeys.case(caseId), exact: true });
      refreshCaseViews(qc, agentId);
    },
  });
}

// ---- Trial runs (EP AC-20, AC-21) ----
// A trial stores nothing in runs, history, trends or comparison, so it refreshes no view.

/** Run the unsaved editor content once with the agent's current configuration (EP AC-20).
    Invalid content answers the same 422 as a save. */
export function useTrialEvalCaseContent(agentId: string) {
  return useMutation({
    mutationFn: async (input: EvalCaseInput) =>
      EvalCaseResult.parse(
        await api.post<unknown>(`/agents/${enc(agentId)}/eval-cases/trial`, input),
      ),
    meta: CASE_FORM_ERRORS,
  });
}

/** Run a saved case once with its agent's current configuration (EP AC-21). */
export function useTrialSavedEvalCase() {
  return useMutation({
    mutationFn: async (caseId: string) =>
      EvalCaseResult.parse(await api.post<unknown>(`/eval-cases/${enc(caseId)}/trial`)),
  });
}

// ---- Starting runs (EP AC-22, AC-23, AC-29, AC-60) ----

/** Marks stale the views that list runs of the agent, so they show the new run and poll it. */
function refreshRunViews(qc: QueryClient, agentId: string) {
  for (const queryKey of [
    evalKeys.agentRuns(agentId),
    evalKeys.agentDashboards(agentId),
    evalKeys.overviews,
  ]) {
    void qc.invalidateQueries({ queryKey });
  }
}

/** Queue a run of the agent with 1..5 trials; answers the queued run (EP AC-23). A 409
    `run_active` means a run is already active: the run views are refreshed so the page shows it
    (EP AC-29). A 422 `no_cases` and a 429 change nothing. */
export function useStartEvalRun(agentId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (trials: number) =>
      EvalRun.parse(await api.post<unknown>(`/agents/${enc(agentId)}/eval-runs`, { trials })),
    onSuccess: () => refreshRunViews(qc, agentId),
    onError: (error) => {
      if (evalFailureCode(error) === "run_active") refreshRunViews(qc, agentId);
    },
  });
}

/** "Run all agents": one run per enabled agent with cases and no active run, and the skipped
    agents with their reasons (EP AC-60). */
export function useRunAllEvals() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (trials: number) =>
      EvalRunAllResponse.parse(await api.post<unknown>("/eval-runs/all", { trials })),
    onSuccess: () => {
      for (const queryKey of [evalKeys.allRuns, evalKeys.allAgentDashboards, evalKeys.overviews]) {
        void qc.invalidateQueries({ queryKey });
      }
    },
  });
}

// ---- Promote (EP AC-53..AC-56) ----

/** Make a compared run's configuration the agent's current one; answers the updated agent
    (EP AC-53). The agent editor's keys follow `agents.ts` (`useAgent`, `useAgents`,
    `useAgentSkills`), and the skill and context keys follow `useSaveAgentSkills`, because Promote
    replaces the agent's fields and skill links in one step. A 409 `already_current` or
    `skill_missing` (with `details.missing_skills`) changes nothing; the comparisons are re-read
    so their Promote buttons show the current state. */
export function usePromoteEvalRun() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (runId: string) =>
      Agent.parse(await api.post<unknown>(`/eval-runs/${enc(runId)}/promote`)),
    // The Promote confirmation shows these refusals itself (EP AC-56).
    meta: { inlineErrorCodes: ["already_current", "skill_missing"] },
    onSuccess: (agent) => {
      qc.setQueryData(["agent", agent.id], agent);
      for (const queryKey of [
        ["agents"],
        ["agent-skills", agent.id],
        skillStatsKey,
        contextAttachmentKeys.agent(agent.id),
        evalKeys.comparisons,
      ]) {
        void qc.invalidateQueries({ queryKey });
      }
      void qc.invalidateQueries(projectContextLists);
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) {
        void qc.invalidateQueries({ queryKey: evalKeys.comparisons });
      }
    },
  });
}
