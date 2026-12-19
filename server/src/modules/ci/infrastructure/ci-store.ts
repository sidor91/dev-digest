import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../../../db/client.js';
import { agentRuns, agents, ciInstallations, ciRuns, pullRequests } from '../../../db/schema.js';
import { ARTIFACT_MISSING_REASON } from '../domain/constants.js';
import type {
  CiRunDraft,
  CiRunView,
  CiStore,
  InstallationDraft,
  InstallationFilter,
  InstallationView,
  ReplacedInstallation,
  RunFilter,
  StoredRunState,
  UpsertRunResult,
} from '../application/ports.js';

type Executor = Pick<Db, 'select' | 'selectDistinctOn'>;

/** One shape of every installation read: the agent's name and the derived state come with the row. */
async function selectInstallations(db: Executor, where: SQL | undefined): Promise<InstallationView[]> {
  const rows = await db
    .select({
      installation: ciInstallations,
      agentName: agents.name,
      // AC-52: `active` needs a collected run that is a review. A run still
      // `running` and a run that ended with no artifact (the install pull
      // request's own run, or one that was cancelled) are not, so the
      // installation stays `pending` until the first real review is collected.
      // `is not distinct from` keeps rows whose reason is NULL: an accepted
      // artifact has no reason, and `not (… = x)` would be NULL for it.
      active: sql<boolean>`exists (
        select 1 from ${ciRuns}
        where ${ciRuns.ciInstallationId} = ${ciInstallations.id}
          and ${ciRuns.status} <> 'running'
          and not (${ciRuns.status} = 'error' and ${ciRuns.errorReason} is not distinct from ${ARTIFACT_MISSING_REASON})
      )`,
    })
    .from(ciInstallations)
    .innerJoin(agents, eq(agents.id, ciInstallations.agentId))
    .where(where)
    .orderBy(desc(ciInstallations.installedAt), ciInstallations.id);
  if (rows.length === 0) return [];

  const last = await db
    .selectDistinctOn([ciRuns.ciInstallationId], {
      installationId: ciRuns.ciInstallationId,
      verdict: ciRuns.status,
      ranAt: ciRuns.ranAt,
      githubUrl: ciRuns.githubUrl,
    })
    .from(ciRuns)
    .where(
      inArray(
        ciRuns.ciInstallationId,
        rows.map((row) => row.installation.id),
      ),
    )
    .orderBy(ciRuns.ciInstallationId, desc(ciRuns.ranAt), desc(ciRuns.updatedAt));
  const lastByInstallation = new Map(last.map((run) => [run.installationId, run]));

  return rows.map(({ installation, agentName, active }) => {
    const run = lastByInstallation.get(installation.id);
    return {
      id: installation.id,
      agentId: installation.agentId,
      agentName,
      repoId: installation.repoId,
      repoFullName: installation.repo,
      targetType: installation.targetType,
      state: active ? 'active' : 'pending',
      configVersion: installation.configVersion,
      ciFailOn: installation.ciFailOn,
      postAs: installation.postAs,
      triggers: installation.triggers as InstallationView['triggers'],
      prUrl: installation.prUrl,
      filesDigest: installation.filesDigest,
      installedAt: installation.installedAt.toISOString(),
      lastRun: run
        ? { verdict: run.verdict, ranAt: run.ranAt.toISOString(), githubUrl: run.githubUrl }
        : null,
    };
  });
}

export class DrizzleCiStore implements CiStore {
  constructor(private readonly db: Db) {}

  async replaceInstallation(
    draft: InstallationDraft,
  ): Promise<{ installation: InstallationView; replaced: ReplacedInstallation | null }> {
    return this.db.transaction(async (tx) => {
      // Two installs into one repository serialize here; without the lock the
      // second insert would wait on the unique index and then fail.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`ci-installation:${draft.repoId}`}, 0))`);

      const [previous] = await tx
        .select({ id: ciInstallations.id, agentId: ciInstallations.agentId, agentName: agents.name })
        .from(ciInstallations)
        .innerJoin(agents, eq(agents.id, ciInstallations.agentId))
        .where(and(eq(ciInstallations.workspaceId, draft.workspaceId), eq(ciInstallations.repoId, draft.repoId)));
      if (previous) await tx.delete(ciInstallations).where(eq(ciInstallations.id, previous.id));

      const [row] = await tx
        .insert(ciInstallations)
        .values({
          workspaceId: draft.workspaceId,
          agentId: draft.agentId,
          repoId: draft.repoId,
          repo: draft.repoFullName,
          targetType: draft.targetType,
          configVersion: draft.configVersion,
          ciFailOn: draft.ciFailOn,
          postAs: draft.postAs,
          triggers: draft.triggers,
          prUrl: draft.prUrl,
          filesDigest: draft.filesDigest,
        })
        .returning({ id: ciInstallations.id });
      const [installation] = await selectInstallations(tx, eq(ciInstallations.id, row!.id));
      return {
        installation: installation!,
        replaced: previous ? { agentId: previous.agentId, agentName: previous.agentName } : null,
      };
    });
  }

  async listInstallations(workspaceId: string, filter: InstallationFilter = {}): Promise<InstallationView[]> {
    const conditions = [eq(ciInstallations.workspaceId, workspaceId)];
    if (filter.agentId) conditions.push(eq(ciInstallations.agentId, filter.agentId));
    if (filter.repoId) conditions.push(eq(ciInstallations.repoId, filter.repoId));
    return selectInstallations(this.db, and(...conditions));
  }
  async upsertRun(draft: CiRunDraft): Promise<UpsertRunResult> {
    const githubRunId = toGithubRunId(draft.githubRunId);
    const values = {
      workspaceId: draft.workspaceId,
      ciInstallationId: draft.installationId,
      repoId: draft.repoId,
      repoFullName: draft.repoFullName,
      agentId: draft.agentId,
      agentName: draft.agentName,
      githubRunId,
      runAttempt: draft.runAttempt,
      commitSha: draft.commitSha,
      prNumber: draft.prNumber,
      prUrl: draft.prUrl,
      githubUrl: draft.githubUrl,
      ranAt: new Date(draft.ranAt),
      status: draft.verdict,
      errorReason: draft.errorReason,
      critical: draft.critical,
      warning: draft.warning,
      suggestion: draft.suggestion,
      findingsCount: draft.findingsCount,
      costUsd: draft.costUsd,
      durationS: draft.durationS,
    };
    return this.db.transaction(async (tx) => {
      // One statement, so two collections of the same run end in one row. The
      // second one waits on the unique index, then updates the committed row.
      // A newer attempt wins over an older one, and a late `running` read never
      // replaces a verdict of the same attempt.
      const [row] = await tx
        .insert(ciRuns)
        .values(values)
        .onConflictDoUpdate({
          target: [ciRuns.workspaceId, ciRuns.githubRunId],
          set: { ...withoutKey(values, 'workspaceId', 'githubRunId'), updatedAt: sql`now()` },
          setWhere: sql`${ciRuns.runAttempt} < excluded.run_attempt
            or (${ciRuns.runAttempt} = excluded.run_attempt
                and (${ciRuns.status} = 'running' or excluded.status <> 'running'))`,
        })
        .returning({ id: ciRuns.id, agentRunId: ciRuns.agentRunId });
      if (!row) {
        const [existing] = await tx
          .select({ id: ciRuns.id, agentRunId: ciRuns.agentRunId })
          .from(ciRuns)
          .where(and(eq(ciRuns.workspaceId, draft.workspaceId), eq(ciRuns.githubRunId, githubRunId)));
        return { id: existing!.id, written: false, agentRunId: existing!.agentRunId };
      }

      // The agent_runs row exists exactly while the artifact is accepted (AC-43).
      let agentRunId = row.agentRunId;
      if (!draft.artifactAccepted) {
        if (agentRunId) await tx.delete(agentRuns).where(eq(agentRuns.id, agentRunId));
        return { id: row.id, written: true, agentRunId: null };
      }
      const agentRun = {
        workspaceId: draft.workspaceId,
        agentId: draft.agentId,
        prId: null,
        ranAt: values.ranAt,
        durationMs: draft.durationS === null ? null : Math.round(draft.durationS * 1000),
        costUsd: draft.costUsd,
        status: draft.verdict,
        source: 'ci' as const,
        findingsCount: draft.findingsCount,
      };
      if (agentRunId) {
        await tx.update(agentRuns).set(agentRun).where(eq(agentRuns.id, agentRunId));
      } else {
        const [created] = await tx.insert(agentRuns).values(agentRun).returning({ id: agentRuns.id });
        agentRunId = created!.id;
        await tx.update(ciRuns).set({ agentRunId }).where(eq(ciRuns.id, row.id));
      }
      return { id: row.id, written: true, agentRunId };
    });
  }

  async deleteRun(workspaceId: string, githubRunId: string): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .delete(ciRuns)
        .where(and(eq(ciRuns.workspaceId, workspaceId), eq(ciRuns.githubRunId, toGithubRunId(githubRunId))))
        .returning({ agentRunId: ciRuns.agentRunId });
      if (row?.agentRunId) await tx.delete(agentRuns).where(eq(agentRuns.id, row.agentRunId));
      return row !== undefined;
    });
  }

  async runState(workspaceId: string, githubRunId: string): Promise<StoredRunState | null> {
    const [row] = await this.db
      .select({ verdict: ciRuns.status, runAttempt: ciRuns.runAttempt })
      .from(ciRuns)
      .where(and(eq(ciRuns.workspaceId, workspaceId), eq(ciRuns.githubRunId, toGithubRunId(githubRunId))));
    return row ?? null;
  }

  async listRuns(workspaceId: string, filter: RunFilter = {}): Promise<CiRunView[]> {
    const conditions = [eq(ciRuns.workspaceId, workspaceId)];
    if (filter.agentId) conditions.push(eq(ciRuns.agentId, filter.agentId));
    const query = this.db
      .select({ run: ciRuns, prTitle: pullRequests.title })
      .from(ciRuns)
      .leftJoin(
        pullRequests,
        and(eq(pullRequests.repoId, ciRuns.repoId), eq(pullRequests.number, ciRuns.prNumber)),
      )
      .where(and(...conditions))
      .orderBy(desc(ciRuns.ranAt), desc(ciRuns.updatedAt), desc(ciRuns.id));
    const rows = await (filter.limit === undefined ? query : query.limit(filter.limit));
    return rows.map(({ run, prTitle }) => ({
      id: run.id,
      installationId: run.ciInstallationId,
      repoId: run.repoId,
      repoFullName: run.repoFullName,
      prNumber: run.prNumber,
      prTitle,
      prUrl: run.prUrl,
      commitSha: run.commitSha,
      agentId: run.agentId,
      agentName: run.agentName,
      verdict: run.status,
      errorReason: run.errorReason,
      critical: run.critical,
      warning: run.warning,
      suggestion: run.suggestion,
      findingsCount: run.findingsCount,
      costUsd: run.costUsd,
      durationS: run.durationS,
      githubUrl: run.githubUrl,
      githubRunId: String(run.githubRunId),
      ranAt: run.ranAt.toISOString(),
    }));
  }
}

/** GitHub run IDs are about 11 digits; the column is a bigint read as a JS number, so refuse what would round. */
function toGithubRunId(id: string): number {
  const value = Number(id);
  if (!/^\d+$/.test(id) || !Number.isSafeInteger(value)) throw new Error(`Invalid GitHub run ID: ${id}`);
  return value;
}

function withoutKey<T extends object, K extends keyof T>(value: T, ...keys: K[]): Omit<T, K> {
  const copy = { ...value };
  for (const key of keys) delete copy[key];
  return copy;
}
