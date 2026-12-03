import type { McpServer } from '@modelcontextprotocol/server';
import { DevDigestApi } from './api/client.js';
import type { AgentDirectory, ConventionDirectory, RepositoryDirectory } from './application/ports.js';
import type { Config } from './config.js';
import { createServer } from './server.js';

/**
 * Creates long-lived state once and returns a factory that only builds servers.
 * The stdio transport can call the factory more than once per connection, so
 * anything that must survive between calls is created outside it.
 */
export function createServerFactory(config: Config): () => McpServer {
  const api = new DevDigestApi(config.apiUrl);
  // A tool gets functions only, so it cannot reach the write through its port.
  const agents: AgentDirectory = { listAgents: (signal) => api.listAgents(signal) };
  const repositories: RepositoryDirectory = { listRepos: (signal) => api.listRepos(signal) };
  const conventions: ConventionDirectory = {
    listConventions: (repoId, signal) => api.listConventions(repoId, signal),
  };
  return () => createServer({ agents, repositories, conventions });
}
