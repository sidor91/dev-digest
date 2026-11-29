import type { IntentLaunch, IntentLaunchInput, RefreshPullDetail } from './intent-launch.js';
import type { ModelCall } from '../domain/intent.js';

type PullIdentity = { number: number; repo: IntentLaunchInput['repo'] };
type CapturedPull = Pick<IntentLaunchInput, 'number' | 'pull' | 'diff' | 'diffBaseSha' | 'commits'>;

interface GenerateIntentPorts {
  findPull(workspaceId: string, prId: string): Promise<
    | ({ status: 'ready' } & PullIdentity)
    | { status: 'not_found'; entity: 'pull' | 'repo' }
  >;
  begin(workspaceId: string, prId: string): Promise<number | undefined>;
  capture(workspaceId: string, prId: string, repo: PullIdentity['repo']): Promise<CapturedPull | undefined>;
  refresh: RefreshPullDetail;
  prepare: IntentLaunch['prepare'];
}

export type GenerateIntent = (
  workspaceId: string,
  prId: string,
  onModelCall?: (call: ModelCall) => void,
) => Promise<{ status: 'completed' } | { status: 'not_found'; entity: 'pull' | 'repo' }>;

class PullNotFound extends Error {}

export function createGenerateIntent(ports: GenerateIntentPorts): GenerateIntent {
  return async (workspaceId, prId, onModelCall) => {
    const identity = await ports.findPull(workspaceId, prId);
    if (identity.status === 'not_found') return identity;
    const attempt = await ports.begin(workspaceId, prId);
    if (attempt === undefined) return { status: 'not_found', entity: 'pull' };

    const capture = async () => {
      const revision = await ports.capture(workspaceId, prId, identity.repo);
      if (!revision) throw new PullNotFound();
      return revision;
    };
    try {
      let captured: CapturedPull;
      try {
        captured = await capture();
      } catch (error) {
        try {
          await ports.refresh({ workspaceId, prId, number: identity.number, repo: identity.repo });
        } catch {
          throw error;
        }
        captured = await capture();
      }
      const result = await ports.prepare({ workspaceId, prId, attempt, repo: identity.repo, ...captured, onModelCall });
      if (result.trace.error === 'persistence') throw new Error('Could not save Intent');
      return { status: 'completed' };
    } catch (error) {
      if (error instanceof PullNotFound) return { status: 'not_found', entity: 'pull' };
      throw error;
    }
  };
}
