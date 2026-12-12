import { and, asc, desc, eq, inArray, or, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.js';
import { parseContextAttachments } from '../../../db/rows.js';
import * as t from '../../../db/schema.js';
import type { RunCostSource, RunSummary, RunTrace } from '@devdigest/shared';
import type { RunSkill, RunSkillSnapshot } from '../application/run-skill.js';
import type { EnqueueReview, QueuedReviewRun } from '../application/intent-launch.js';
import { combineAttachments, type RunContextAttachment, type SkillContextAttachments } from '../domain/project-context.js';

// ---- in-flight / history --------------------------------------------------

/** In-flight runs for a PR (status='running') — the server-side source of
 *  truth for "which agents are running now". Joined with the agent name. */
export async function activeRunsForPull(
  db: Db,
  workspaceId: string,
  prId: string,
): Promise<{ run_id: string; agent_id: string | null; agent_name: string | null; ran_at: string | null }[]> {
  const rows = await db
    .select({
      id: t.agentRuns.id,
      agentId: t.agentRuns.agentId,
      ranAt: t.agentRuns.ranAt,
      agentName: t.agents.name,
    })
    .from(t.agentRuns)
    .leftJoin(t.agents, eq(t.agents.id, t.agentRuns.agentId))
    .where(
      and(
        eq(t.agentRuns.workspaceId, workspaceId),
        eq(t.agentRuns.prId, prId),
        eq(t.agentRuns.status, 'running'),
      ),
    );
  return rows.map((r) => ({
    run_id: r.id,
    agent_id: r.agentId,
    agent_name: r.agentName ?? null,
    ran_at: r.ranAt ? r.ranAt.toISOString() : null,
  }));
}

/** All runs for a PR (any status), newest first — the PR run history. */
export async function listRunsForPull(
  db: Db,
  workspaceId: string,
  prId: string,
): Promise<RunSummary[]> {
  const rows = await db
    .select({ run: t.agentRuns, agentName: t.agents.name })
    .from(t.agentRuns)
    .leftJoin(t.agents, eq(t.agents.id, t.agentRuns.agentId))
    .where(and(eq(t.agentRuns.workspaceId, workspaceId), eq(t.agentRuns.prId, prId)))
    .orderBy(desc(t.agentRuns.ranAt));
  return rows.map(({ run, agentName }) => ({
    run_id: run.id,
    agent_id: run.agentId,
    agent_name: agentName ?? null,
    provider: run.provider,
    model: run.model,
    status: run.status,
    error: run.error,
    duration_ms: run.durationMs,
    tokens_in: run.tokensIn,
    tokens_out: run.tokensOut,
    cost_usd: run.costUsd,
    cost_source: run.costSource,
    findings_count: run.findingsCount,
    grounding: run.grounding,
    ran_at: run.ranAt ? run.ranAt.toISOString() : null,
    score: run.score,
    blockers: run.blockers,
  }));
}

/**
 * Retain the run's contribution to PR spend while removing its record, trace,
 * review and findings. The locked row serializes the snapshot with completion
 * and with concurrent deletes.
 */
export async function deleteAgentRun(
  db: Db,
  workspaceId: string,
  runId: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const scope = and(eq(t.agentRuns.id, runId), eq(t.agentRuns.workspaceId, workspaceId));
    const [run] = await tx
      .select({
        prId: t.agentRuns.prId,
        status: t.agentRuns.status,
        costUsd: t.agentRuns.costUsd,
        costSource: t.agentRuns.costSource,
      })
      .from(t.agentRuns)
      .where(scope)
      .for('update');
    if (!run || run.status === 'running') return false;

    if (run.prId) {
      await tx.insert(t.deletedRunCosts).values({
        runId,
        workspaceId,
        prId: run.prId,
        costUsd: run.costUsd,
        costSource: run.costSource,
      });
    }
    // Reviews lack a run FK. Deleting the review cascades to its findings.
    await tx.delete(t.reviews)
      .where(and(eq(t.reviews.runId, runId), eq(t.reviews.workspaceId, workspaceId)));
    await tx.delete(t.agentRuns).where(scope);
    return true;
  });
}

/** Mark a still-running run as cancelled (no-op if it already finished). */
export async function cancelRunIfRunning(db: Db, runId: string): Promise<boolean> {
  const rows = await db
    .update(t.agentRuns)
    .set({ status: 'cancelled' })
    .where(and(eq(t.agentRuns.id, runId), eq(t.agentRuns.status, 'running')))
    .returning({ id: t.agentRuns.id });
  return rows.length > 0;
}

/** On boot: any run still 'running' is orphaned (its process died / restarted),
 *  so mark it failed. Prevents permanently stuck "running" runs in the UI. */
export async function reapStaleRunningRuns(db: Db): Promise<number> {
  const rows = await db
    .update(t.agentRuns)
    .set({ status: 'failed' })
    .where(eq(t.agentRuns.status, 'running'))
    .returning({ id: t.agentRuns.id });
  return rows.length;
}

// ---- observability: agent_runs + run_traces -------------------------------

interface RunLaunchSnapshot {
  skills: RunSkillSnapshot[];
  contextAttachments: RunContextAttachment[];
}

/**
 * Read every selected agent's effective skills and project context documents.
 * Skills with an empty body send no Skills text but still contribute their
 * attachments, because an enabled link to an enabled skill is what counts.
 */
async function snapshotRunInputs(
  db: Pick<Db, 'select'>,
  workspaceId: string,
  agentIds: string[],
  prRepoId: string,
): Promise<Map<string, RunLaunchSnapshot>> {
  const byAgent = new Map<string, RunLaunchSnapshot>();
  if (agentIds.length === 0) return byAgent;

  const agents = await db.select({ id: t.agents.id, contextAttachments: t.agents.contextAttachments })
    .from(t.agents)
    .where(and(inArray(t.agents.id, agentIds), eq(t.agents.workspaceId, workspaceId)));
  const rows = await db.select({
    agentId: t.agentSkills.agentId,
    skill: { id: t.skills.id, name: t.skills.name, version: t.skills.version, body: t.skills.body },
    contextAttachments: t.skills.contextAttachments,
  }).from(t.agentSkills)
    .innerJoin(t.skills, eq(t.skills.id, t.agentSkills.skillId))
    .innerJoin(t.agents, eq(t.agents.id, t.agentSkills.agentId))
    .where(and(
      inArray(t.agentSkills.agentId, agentIds),
      eq(t.agents.workspaceId, workspaceId),
      eq(t.skills.workspaceId, workspaceId),
      eq(t.agentSkills.enabled, true),
      eq(t.skills.enabled, true),
    ))
    .orderBy(asc(t.agentSkills.agentId), asc(t.agentSkills.order), asc(t.skills.id));

  const skillAttachments = new Map<string, SkillContextAttachments[]>();
  for (const { agentId, skill, contextAttachments } of rows) {
    const attached = skillAttachments.get(agentId) ?? [];
    attached.push({ skill_id: skill.id, skill_name: skill.name, attachments: parseContextAttachments(contextAttachments) });
    skillAttachments.set(agentId, attached);
    if (!skill.body.trim()) continue;
    const skills = byAgent.get(agentId)?.skills;
    if (skills) skills.push(skill);
    else byAgent.set(agentId, { skills: [skill], contextAttachments: [] });
  }
  for (const { id, contextAttachments } of agents) {
    const snapshot = byAgent.get(id) ?? { skills: [], contextAttachments: [] };
    snapshot.contextAttachments = combineAttachments(
      { direct: parseContextAttachments(contextAttachments), skills: skillAttachments.get(id) ?? [] },
      prRepoId,
    );
    byAgent.set(id, snapshot);
  }
  return byAgent;
}

/** Create an agent_runs row in `running` state; returns its id (= the runId). */
async function createAgentRun(
  db: Pick<Db, 'insert'>,
  values: {
    workspaceId: string;
    agentId: string | null;
    prId: string;
    provider: string | null;
    model: string | null;
    skillsUsed: RunSkill[];
  },
): Promise<string> {
  const [row] = await db
    .insert(t.agentRuns)
    .values({
      workspaceId: values.workspaceId,
      agentId: values.agentId,
      prId: values.prId,
      provider: values.provider,
      model: values.model,
      skillsUsed: values.skillsUsed,
      status: 'running',
      source: 'local',
    })
    .returning({ id: t.agentRuns.id });
  return row!.id;
}

export function createReviewQueue(db: Db): EnqueueReview {
  return (workspaceId, prId, targets) => db.transaction(async (tx) => {
    const [pull] = await tx.select({ attempt: t.pullRequests.intentAttempt, repoId: t.pullRequests.repoId })
      .from(t.pullRequests)
      .where(and(eq(t.pullRequests.workspaceId, workspaceId), eq(t.pullRequests.id, prId)))
      .for('update');
    if (!pull) return undefined;

    const snapshots = await snapshotRunInputs(tx, workspaceId, targets.map(({ id }) => id), pull.repoId);
    const queued: QueuedReviewRun[] = [];
    for (const { id: agentId, provider, model } of targets) {
      const { skills, contextAttachments } = snapshots.get(agentId) ?? { skills: [], contextAttachments: [] };
      const skillsUsed = skills.map(({ id, name, version }) => ({ id, name, version }));
      const runId = await createAgentRun(tx, { workspaceId, agentId, prId, provider, model, skillsUsed });
      queued.push({ runId, skills, skillsUsed, contextAttachments });
    }
    return { attempt: pull.attempt, queued };
  });
}

export interface RunCompletion {
  status: 'done' | 'failed' | 'cancelled';
  durationMs: number;
  tokensIn: number;
  tokensOut: number;
  costUsd?: number | null;
  costSource?: RunCostSource | null;
  findingsCount: number;
  grounding: string;
  score?: number | null;
  blockers?: number | null;
  error?: string | null;
}

/** Claim finalization before writing dependent artifacts in the same transaction. */
export async function completeAgentRun(
  db: Pick<Db, 'update'>,
  runId: string,
  values: RunCompletion,
): Promise<boolean> {
  const running = eq(t.agentRuns.status, 'running');
  const eligible = values.status === 'cancelled'
    ? or(running, eq(t.agentRuns.status, 'cancelled'))
    : running;
  const rows = await db
    .update(t.agentRuns)
    .set({
      status: values.status,
      durationMs: values.durationMs,
      tokensIn: values.tokensIn,
      tokensOut: values.tokensOut,
      costUsd: values.costUsd ?? null,
      costSource: values.costSource ?? null,
      findingsCount: values.findingsCount,
      grounding: values.grounding,
      score: values.score ?? null,
      blockers: values.blockers ?? null,
      error: values.error ?? null,
    })
    .where(and(eq(t.agentRuns.id, runId), eligible))
    .returning({ id: t.agentRuns.id });
  return rows.length > 0;
}

/** Persist the WHOLE run log as ONE document. PK = runId → agent_runs. */
export async function saveRunTrace(db: Pick<Db, 'insert'>, runId: string, trace: RunTrace): Promise<void> {
  await db
    .insert(t.runTraces)
    .values({ runId, trace })
    .onConflictDoUpdate({ target: t.runTraces.runId, set: { trace } });
}

export async function getRunTrace(db: Db, workspaceId: string, runId: string): Promise<RunTrace | undefined> {
  const [row] = await db
    .select({ trace: t.runTraces.trace, costUsd: t.agentRuns.costUsd, costSource: t.agentRuns.costSource })
    .from(t.runTraces)
    .innerJoin(t.agentRuns, eq(t.runTraces.runId, t.agentRuns.id))
    .where(and(eq(t.runTraces.runId, runId), eq(t.agentRuns.workspaceId, workspaceId)));
  if (!row) return undefined;
  const trace = row.trace as RunTrace;
  return { ...trace, stats: { ...trace.stats, cost_usd: row.costUsd, cost_source: row.costSource } };
}
