import type { ZodType } from 'zod';
import { Failure } from '../application/failures.js';
import type { AgentDirectory, AgentRecord } from '../application/ports.js';
import { agentListSchema } from './schemas.js';

/**
 * Adapter for the DevDigest HTTP API. Its public surface is named operations
 * only, so a caller cannot choose a method or a path.
 */
export class DevDigestApi implements AgentDirectory {
  readonly #apiUrl: string;

  constructor(apiUrl: string) {
    this.#apiUrl = apiUrl;
  }

  async listAgents(signal: AbortSignal): Promise<readonly AgentRecord[]> {
    const agents = await this.#get('/agents', agentListSchema, signal);
    return agents.map(({ id, name, description, model, enabled, stats_7d }) => ({
      id,
      name,
      description,
      model,
      enabled,
      avgCostUsd: stats_7d.avg_cost_usd,
    }));
  }

  async #get<T>(path: string, schema: ZodType<T>, signal: AbortSignal): Promise<T> {
    const text = await readText(`${this.#apiUrl}${path}`, signal);
    const parsed = schema.safeParse(parseJson(text));
    if (!parsed.success) throw new Failure('incompatible');
    return parsed.data;
  }
}

// Failures are created without a cause: fetch, JSON and Zod errors can quote
// the response, and API text must not reach an error or a log.

async function readText(url: string, signal: AbortSignal): Promise<string> {
  try {
    // With 'manual' a redirect arrives as an ordinary 3xx response.
    const response = await fetch(url, { redirect: 'manual', signal });
    if (response.ok) return await response.text();
    await response.body?.cancel();
    throw new Failure(response.status >= 300 && response.status < 400 ? 'incompatible' : 'internal');
  } catch (error) {
    // fetch rejects with whatever reason the signal carries. Callers get one shape.
    if (signal.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
    throw error instanceof Failure ? error : new Failure('unavailable');
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Failure('incompatible');
  }
}
