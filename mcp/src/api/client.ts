import { Agent, request } from 'node:http';
import type { ZodType } from 'zod';
import { Failure, type FailureKind } from '../application/failures.js';
import type {
  AgentDirectory,
  AgentRecord,
  BlastRadiusReader,
  BlastRadiusRecord,
  ConventionDirectory,
  ConventionRecord,
  PullDirectory,
  PullRecord,
  PullSnapshot,
  RepoRecord,
  RepositoryDirectory,
  ReviewHistory,
  ReviewRecord,
  ReviewStarter,
  RunRecord,
  RunStatus,
} from '../application/ports.js';
import {
  agentListSchema,
  blastRadiusSchema,
  conventionListSchema,
  idSchema,
  pullDetailSchema,
  pullListSchema,
  repoListSchema,
  reviewListSchema,
  runListSchema,
  startedReviewSchema,
} from './schemas.js';

const READ_TIMEOUT_MS = 10_000;
// These two reads make the API synchronise with GitHub before it answers.
const PULL_LIST_TIMEOUT_MS = 60_000;
const PULL_TIMEOUT_MS = 30_000;
const START_REVIEW_TIMEOUT_MS = 15_000;
const MAX_BODY_BYTES = 16 * 1024 * 1024;
const DEFAULT_RETRY_AFTER_SECONDS = 60;

// This server's own connections, without keep-alive or proxy settings. fetch and the shared
// agent of node:http follow process-wide settings, so a proxy from the environment would see
// the requests to the loopback API.
const agent = new Agent();

// Codes that mean no connection was made, so the request cannot have arrived.
const NOT_CONNECTED_CODES: ReadonlySet<unknown> = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EADDRNOTAVAIL',
]);

/**
 * Adapter for the DevDigest HTTP API. Its public surface is named operations
 * only, so a caller cannot choose a method or a path.
 */
export class DevDigestApi
  implements
    AgentDirectory,
    RepositoryDirectory,
    PullDirectory,
    ReviewHistory,
    ConventionDirectory,
    BlastRadiusReader,
    ReviewStarter
{
  readonly #apiUrl: string;

  constructor(apiUrl: string) {
    this.#apiUrl = apiUrl;
  }

  async listAgents(signal: AbortSignal): Promise<readonly AgentRecord[]> {
    // A route without an id answers 404 only when the API is not the expected one.
    const agents = await this.#get('/agents', agentListSchema, signal, READ_TIMEOUT_MS, 'incompatible');
    return agents.map(({ id, name, description, model, enabled, stats_7d }) => ({
      id,
      name,
      description,
      model,
      enabled,
      avgCostUsd: stats_7d.avg_cost_usd,
    }));
  }

  async listRepos(signal: AbortSignal): Promise<readonly RepoRecord[]> {
    // The schema keeps exactly the record's fields.
    return this.#get('/repos', repoListSchema, signal, READ_TIMEOUT_MS, 'incompatible');
  }

  async listPulls(repoId: string, signal: AbortSignal): Promise<readonly PullRecord[]> {
    const path = `/repos/${checkedId(repoId)}/pulls`;
    return this.#get(path, pullListSchema, signal, PULL_LIST_TIMEOUT_MS, 'repo_not_found');
  }

  async getPull(pullId: string, signal: AbortSignal): Promise<PullSnapshot> {
    const path = `/pulls/${checkedId(pullId)}`;
    const pull = await this.#get(path, pullDetailSchema, signal, PULL_TIMEOUT_MS, 'pull_not_found');
    return {
      id: pull.id,
      number: pull.number,
      headSha: pull.head_sha,
      commits: pull.commits.map(({ sha, committed_at }) => ({ sha, authoredAt: committed_at ?? null })),
    };
  }

  async listRuns(pullId: string, signal: AbortSignal): Promise<readonly RunRecord[]> {
    const path = `/pulls/${checkedId(pullId)}/runs`;
    const runs = await this.#get(path, runListSchema, signal, READ_TIMEOUT_MS, 'pull_not_found');
    return runs.map((run) => ({
      runId: run.run_id,
      agentId: run.agent_id,
      agentName: run.agent_name,
      status: runStatus(run.status),
      startedAt: run.ran_at,
      score: run.score,
      blockers: run.blockers,
    }));
  }

  async listReviews(pullId: string, signal: AbortSignal): Promise<readonly ReviewRecord[]> {
    const path = `/pulls/${checkedId(pullId)}/reviews`;
    const reviews = await this.#get(path, reviewListSchema, signal, READ_TIMEOUT_MS, 'pull_not_found');
    return reviews.map((review) => ({
      runId: review.run_id,
      agentId: review.agent_id,
      agentName: review.agent_name,
      kind: review.kind,
      verdict: review.verdict,
      summary: review.summary,
      score: review.score,
      createdAt: review.created_at,
      findings: review.findings.map((finding) => ({
        severity: finding.severity,
        category: finding.category,
        file: finding.file,
        startLine: finding.start_line,
        endLine: finding.end_line,
        title: finding.title,
        rationale: finding.rationale,
        suggestion: finding.suggestion,
        confidence: finding.confidence,
        dismissed: finding.dismissed_at !== null,
      })),
    }));
  }

  async listConventions(repoId: string, signal: AbortSignal): Promise<readonly ConventionRecord[]> {
    const path = `/repos/${checkedId(repoId)}/conventions`;
    const conventions = await this.#get(path, conventionListSchema, signal, READ_TIMEOUT_MS, 'repo_not_found');
    return conventions.map((convention) => ({
      rule: convention.rule,
      status: convention.status,
      evidencePath: convention.evidence_path,
      evidenceStartLine: convention.evidence_start_line,
      evidenceEndLine: convention.evidence_end_line,
    }));
  }

  async getBlastRadius(pullId: string, signal: AbortSignal): Promise<BlastRadiusRecord> {
    const path = `/pulls/${checkedId(pullId)}/blast`;
    // The schema keeps exactly the record's fields, and leaves out the optional ones the API left out.
    return this.#get(path, blastRadiusSchema, signal, READ_TIMEOUT_MS, 'pull_not_found');
  }

  /** The one write. It starts a paid run. */
  async startReview(pullId: string, agentId: string): Promise<{ readonly runId: string }> {
    const url = `${this.#apiUrl}/pulls/${checkedId(pullId)}/review`;
    return postReview(url, JSON.stringify({ agentId: checkedId(agentId) }));
  }

  async #get<T>(
    path: string,
    schema: ZodType<T>,
    signal: AbortSignal,
    timeoutMs: number,
    notFound: FailureKind,
  ): Promise<T> {
    const text = await readText(`${this.#apiUrl}${path}`, signal, timeoutMs, notFound);
    const parsed = schema.safeParse(parseJson(text));
    if (!parsed.success) throw new Failure('incompatible');
    return parsed.data;
  }
}

/** Nothing but an id may become part of a request, so it cannot change the route or the body. */
function checkedId(id: string): string {
  if (!idSchema.safeParse(id).success) throw new Failure('internal');
  return id;
}

/** A status this server does not know must not be read as any particular outcome. */
function runStatus(status: string | null): RunStatus {
  switch (status) {
    // AC-75: a run that waits for a free slot is active, like a running one. Reading it as
    // `running` keeps every use case from starting the same agent again (a second paid run)
    // and makes it report the run as still running.
    case 'queued':
      return 'running';
    case 'running':
    case 'done':
    case 'failed':
    case 'cancelled':
      return status;
    default:
      return 'unknown';
  }
}

// Failures are created without a cause: connection, JSON and Zod errors can quote
// the response, and API text must not reach an error or a log.

/**
 * `timeoutMs` is the budget of this one request, from sending it to the end of
 * its body. `notFound` is what a 404 means on the requested route.
 */
async function readText(url: string, caller: AbortSignal, timeoutMs: number, notFound: FailureKind): Promise<string> {
  try {
    const answer = await exchange(url, [caller, AbortSignal.timeout(timeoutMs)]);
    if (isSuccess(answer.status)) return answer.body;
    throw statusFailure(answer, notFound);
  } catch (error) {
    // The exchange rejects with whatever reason a signal carries. Callers get one
    // shape, and their abort wins over a spent budget.
    if (caller.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
    throw error instanceof Failure ? error : networkFailure(error);
  }
}

/**
 * Sends the request that starts a review, once. Unless it is certain that no run
 * was started, every failure is `start_unknown`. It takes no caller signal,
 * because the id of a started run must not be lost.
 */
async function postReview(url: string, json: string): Promise<{ readonly runId: string }> {
  let answer: Answer;
  try {
    answer = await exchange(url, [AbortSignal.timeout(START_REVIEW_TIMEOUT_MS)], Buffer.from(json));
  } catch (error) {
    const failure = networkFailure(error);
    throw failure.kind === 'unavailable' ? failure : new Failure('start_unknown');
  }

  if (!isSuccess(answer.status)) throw startStatusFailure(answer);

  try {
    const parsed = startedReviewSchema.safeParse(parseJson(answer.body));
    if (parsed.success) return { runId: parsed.data.runs[0].run_id };
  } catch {
    // The API accepted the request, so an unreadable answer leaves the run unknown.
  }
  throw new Failure('start_unknown');
}

/** What is used of an answer. Only a 2xx answer has its body read. */
interface Answer {
  readonly status: number;
  readonly retryAfter: string | undefined;
  readonly body: string;
}

/**
 * One request on its own connection: a GET, or a POST of `json`. It is sent once,
 * and a redirect is an ordinary answer. Each of `signals` can end it, up to the end
 * of the body. The connection is destroyed as soon as the outcome is known.
 *
 * The signals are not combined with AbortSignal.any: on Node 22.14 a timeout inside
 * a combined signal can be garbage-collected and then never fires.
 *
 * Rejects with an `incompatible` Failure for a 2xx body that this server refuses,
 * and otherwise with what ended the connection or with the reason of the signal.
 */
function exchange(url: string, signals: readonly AbortSignal[], json?: Buffer): Promise<Answer> {
  return new Promise((resolve, reject) => {
    for (const signal of signals) signal.throwIfAborted();
    const outgoing = request(url, {
      agent,
      method: json === undefined ? 'GET' : 'POST',
      headers: {
        // No compression is asked for, and none is decoded.
        'accept-encoding': 'identity',
        ...(json && { 'content-type': 'application/json', 'content-length': json.length }),
      },
    });

    // Every end of the exchange passes here. Only the first one settles the promise.
    const finish = (settle: () => void): void => {
      for (const signal of signals) signal.removeEventListener('abort', onAbort);
      outgoing.destroy();
      settle();
    };
    const fail = (error: unknown): void => finish(() => reject(error));
    const onAbort = (): void => fail(signals.find((signal) => signal.aborted)?.reason);
    for (const signal of signals) signal.addEventListener('abort', onAbort);

    // The 'error' listeners are never removed: an error can follow the end of the
    // exchange, and an unhandled one would stop the process.
    outgoing.on('error', fail);
    // A connection can close with neither a response nor an error, as Node does
    // for a protocol upgrade. After a response, the response reports its own end.
    let responded = false;
    outgoing.on('close', () => {
      if (!responded) fail(new Error('closed without a response'));
    });

    outgoing.on('response', (response) => {
      responded = true;
      response.on('error', fail);
      const status = response.statusCode ?? 0;
      // A 101 that is not a well-formed upgrade arrives here. It answers nothing.
      if (status < 200) return fail(new Error('no final response'));
      const answer = { status, retryAfter: response.headers['retry-after'] };
      if (!isSuccess(status)) {
        // The number alone: any other part of a response can quote API data.
        console.error(`devdigest-mcp: the API answered with HTTP status ${status}`);
        return finish(() => resolve({ ...answer, body: '' }));
      }
      const encoding = response.headers['content-encoding'] ?? 'identity';
      if (encoding.toLowerCase() !== 'identity') return fail(new Failure('incompatible'));

      // The decoder reads UTF-8 and drops a leading byte order mark, also across chunks.
      const decoder = new TextDecoder();
      let body = '';
      let bytes = 0;
      response.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > MAX_BODY_BYTES) return fail(new Failure('incompatible'));
        body += decoder.decode(chunk, { stream: true });
      });
      response.on('end', () => finish(() => resolve({ ...answer, body: body + decoder.decode() })));
      response.on('close', () => fail(new Error('closed before the end of the body')));
    });

    outgoing.end(json);
  });
}

function isSuccess(status: number): boolean {
  return status >= 200 && status < 300;
}

/** Only the statuses with which the API refuses a request before it starts a run. */
function startStatusFailure(answer: Answer): Failure {
  switch (answer.status) {
    case 400:
    case 403:
    case 404:
    case 422:
    case 429:
      return statusFailure(answer, 'pull_not_found');
    default:
      return new Failure('start_unknown');
  }
}

function statusFailure({ status, retryAfter }: Answer, notFound: FailureKind): Failure {
  if (status === 429) return new Failure('rate_limited', { retryAfterSeconds: retryAfterSeconds(retryAfter) });
  if (status === 403) return new Failure('forbidden_host');
  if (status >= 500) return new Failure('server_error');
  if (status === 404) return new Failure(notFound);
  // The API does not redirect, so something else answered.
  if (status >= 300 && status < 400) return new Failure('incompatible');
  return new Failure('internal');
}

/** Only the form in plain seconds is read. An HTTP date gets the default. */
function retryAfterSeconds(header: string | undefined): number {
  const seconds = header !== undefined && /^\d+$/.test(header) ? Number(header) : 0;
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : DEFAULT_RETRY_AFTER_SECONDS;
}

/** `unavailable` only when it is certain that no connection was made. */
function networkFailure(error: unknown): Failure {
  const code = (error as { code?: unknown } | undefined)?.code;
  return new Failure(NOT_CONNECTED_CODES.has(code) ? 'unavailable' : 'no_response');
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Failure('incompatible');
  }
}
