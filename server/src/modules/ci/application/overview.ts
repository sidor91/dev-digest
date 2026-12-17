import type { CiFailOn } from '../domain/constants.js';
import type { CiAgentSource, CiFileCodec, CiRunView, CiStore, InstallationView } from './ports.js';

/** The runner in CI calls OpenRouter only (AC-2); the same rule as the export's in `preview.ts`. */
const CI_PROVIDER = 'openrouter';

/** How many runs the CI tab lists (AC-56). */
export const OVERVIEW_RUN_LIMIT = 10;

export interface CiOverviewInstallation {
  installation: InstallationView;
  /** The manifest or skill files DevDigest would generate now differ from the installed ones (AC-54). */
  outdated: boolean;
}

export interface CiOverviewView {
  eligible: boolean;
  reason: 'provider_not_openrouter' | null;
  ciFailOn: CiFailOn;
  installations: CiOverviewInstallation[];
  runs: CiRunView[];
}

export interface CiOverviewDeps {
  source: CiAgentSource;
  store: CiStore;
  codec: Pick<CiFileCodec, 'generate'>;
}

/**
 * The agent's CI tab from stored data only (AC-52..AC-57): no GitHub call.
 * `null` when the agent is not in the workspace.
 */
export async function agentCiOverview(
  deps: CiOverviewDeps,
  workspaceId: string,
  agentId: string,
): Promise<CiOverviewView | null> {
  const agent = await deps.source.agent(workspaceId, agentId);
  if (!agent) return null;
  const eligible = agent.provider === CI_PROVIDER;
  const [installations, runs, skills] = await Promise.all([
    deps.store.listInstallations(workspaceId, { agentId }),
    deps.store.listRuns(workspaceId, { agentId, limit: OVERVIEW_RUN_LIMIT }),
    deps.source.enabledSkills(workspaceId, agentId),
  ]);
  // The digest covers the manifest and skill files only, so the installation's
  // own triggers and post-as choice give the same digest as at export. When
  // the files cannot be generated now (an invalid manifest such as an empty
  // model, or a configured secret value in the prompt), they differ from the
  // installed ones, and the tab still opens (AC-54).
  const isOutdated = (installation: InstallationView): boolean => {
    try {
      const { digest } = deps.codec.generate({
        agent,
        skills,
        triggers: installation.triggers,
        postAs: installation.postAs,
      });
      return digest !== installation.filesDigest;
    } catch {
      return true;
    }
  };
  return {
    eligible,
    reason: eligible ? null : 'provider_not_openrouter',
    ciFailOn: agent.ciFailOn,
    installations: installations.map((installation) => ({
      installation,
      outdated: isOutdated(installation),
    })),
    runs,
  };
}
