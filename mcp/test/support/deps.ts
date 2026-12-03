import type { AgentDirectory } from '../../src/application/ports.js';
import type { ServerDeps } from '../../src/server.js';

/**
 * Deps for a test that drives only the agents port. The other ports are left
 * out on purpose, so a tool that reaches for one in such a test fails.
 */
export const agentsOnly = (agents: AgentDirectory): ServerDeps => ({ agents }) as ServerDeps;
