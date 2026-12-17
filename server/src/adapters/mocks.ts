import { createHash } from 'node:crypto';
import type { z } from 'zod';
import type {
  LLMProvider,
  ModelInfo,
  CompletionRequest,
  CompletionResult,
  StructuredRequest,
  StructuredResult,
  Embedder,
  GitHubClient,
  RepoRef,
  PrMeta,
  PrDetail,
  GitHubReviewPayload,
  CreateReviewCommentInput,
  PrReviewComment,
  OpenPrPayload,
  CommitFilesPayload,
  IssueMeta,
  RepositoryInfo,
  WorkflowRunMeta,
  WorkflowRunsQuery,
  RunArtifactMeta,
  GitClient,
  GitFileReadOptions,
  GitTreeFile,
  CloneOptions,
  UnifiedDiff,
  BlameLine,
  GitCommit,
  CodeIndex,
  CodeMatch,
  CodeSymbol,
  CodeReference,
  AuthProvider,
  AuthUser,
  AuthWorkspace,
  SecretsProvider,
  SecretKey,
} from '@devdigest/shared';
import { parseUnifiedDiff } from './git/diff-parser.js';
import { ArtifactTooLargeError } from './github/capped-body.js';

/**
 * Deterministic MOCK adapters for tests/dev — NO real network. Each mirrors the
 * adapter interface. The mock LLM returns a caller-supplied fixture (or a default)
 * for completeStructured, so review/grounding flows can be tested end-to-end.
 */

// ---------- Mock LLM ----------
export interface MockLLMOptions {
  models?: ModelInfo[];
  /** Fixture returned by completeStructured (validated against the schema). */
  structured?: unknown;
  /**
   * Per-schemaName fixtures for multi-call flows (e.g. the conventions 2-step
   * dialogue: 'ConventionFileSelection' then 'ConventionExtraction'). Looked up
   * by req.schemaName; falls back to `structured` when no entry matches.
   */
  structuredBySchema?: Record<string, unknown>;
  completionText?: string;
  embedding?: number[];
}

export class MockLLMProvider implements LLMProvider {
  readonly id: 'openai' | 'anthropic';
  public calls: { method: string; req: unknown }[] = [];

  constructor(
    id: 'openai' | 'anthropic' = 'openai',
    private opts: MockLLMOptions = {},
  ) {
    this.id = id;
  }

  async listModels(): Promise<ModelInfo[]> {
    this.calls.push({ method: 'listModels', req: null });
    return (
      this.opts.models ?? [
        { id: 'gpt-4.1', provider: this.id === 'anthropic' ? 'anthropic' : 'openai' },
      ]
    );
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    this.calls.push({ method: 'complete', req });
    return {
      text: this.opts.completionText ?? 'mock completion',
      model: req.model,
      tokensIn: 100,
      tokensOut: 50,
      costUsd: 0.001,
    };
  }

  async completeStructured<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>> {
    this.calls.push({ method: 'completeStructured', req });
    const fixture = this.opts.structuredBySchema?.[req.schemaName] ?? this.opts.structured ?? {};
    const parsed = (req.schema as z.ZodType<T>).safeParse(fixture);
    if (!parsed.success) {
      throw new Error(`MockLLMProvider fixture failed schema: ${parsed.error.message}`);
    }
    return {
      data: parsed.data,
      model: req.model,
      tokensIn: 100,
      tokensOut: 50,
      costUsd: 0.001,
      raw: JSON.stringify(fixture),
      attempts: 1,
    };
  }

  async embed(texts: string[]): Promise<number[][]> {
    this.calls.push({ method: 'embed', req: texts });
    return texts.map(() => this.opts.embedding ?? new Array(1536).fill(0));
  }
}

// ---------- Mock Embedder ----------
export class MockEmbedder implements Embedder {
  readonly dims = 1536;
  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((_, i) => new Array(1536).fill(0).map((_, j) => (i + j) % 2));
  }
}

// ---------- Mock GitHub ----------
export interface MockGitHubOptions {
  pulls?: PrMeta[];
  detail?: Partial<PrDetail>;
  login?: string;
  /** Existing inline review comments returned by listReviewComments. */
  comments?: PrReviewComment[];
  /** Default branch `getRepository` reports; `main` when omitted. */
  defaultBranch?: string;
  /** Workflow runs per repository, keyed by `owner/name` (case-insensitive), newest first. */
  runs?: Record<string, WorkflowRunMeta[]>;
  /** Artifacts per workflow run id; `downloadArtifact` finds an artifact by id across all runs. */
  artifacts?: Record<number, MockArtifact[]>;
  /**
   * Fail the read methods (`getRepository`, `listWorkflowRuns`, `listRunArtifacts`, `downloadArtifact`)
   * for a repository, keyed by `owner/name` (case-insensitive). The error carries `status` like Octokit's.
   */
  repoErrors?: Record<string, MockGitHubError>;
  /** Make `commitFiles` fail, for example with `MOCK_WORKFLOW_SCOPE_ERROR`. */
  commitFilesError?: MockGitHubError;
  /** Make `openPullRequest` fail. */
  openPullRequestError?: MockGitHubError;
}

/** An error the mock throws; `status` mirrors the HTTP status an Octokit error carries. */
export interface MockGitHubError {
  status: number;
  message?: string;
}

export interface MockArtifact {
  id: number;
  name: string;
  /** Zip bytes returned by `downloadArtifact`. */
  bytes: Uint8Array;
  expired?: boolean;
  /** Size `listRunArtifacts` reports; the byte length of `bytes` when omitted. */
  size_in_bytes?: number;
}

/** What GitHub says when a token without the `workflow` scope writes under `.github/workflows/`. */
export const MOCK_WORKFLOW_SCOPE_ERROR: MockGitHubError = {
  status: 404,
  message:
    'refusing to allow a Personal Access Token to create or update workflow `.github/workflows/devdigest-review.yml` without `workflow` scope',
};

function mockGitHubError({ status, message }: MockGitHubError): Error {
  return Object.assign(new Error(message ?? `Mock GitHub error ${status}`), { status });
}

const repoKey = (repo: RepoRef) => `${repo.owner}/${repo.name}`.toLowerCase();

export class MockGitHubClient implements GitHubClient {
  public posted: { n: number; review: GitHubReviewPayload }[] = [];
  public openedPrs: OpenPrPayload[] = [];
  public committed: CommitFilesPayload[] = [];
  public createdComments: CreateReviewCommentInput[] = [];
  /** Every Actions or commit/PR-writing call, in order, so tests can assert which methods ran. */
  public calls: { method: string; repo: RepoRef }[] = [];

  constructor(private opts: MockGitHubOptions = {}) {}

  /** Record the call, then fail it if `repoErrors` names the repository. */
  private read(method: string, repo: RepoRef): void {
    this.calls.push({ method, repo });
    const error = Object.entries(this.opts.repoErrors ?? {}).find(([key]) => key.toLowerCase() === repoKey(repo));
    if (error) throw mockGitHubError(error[1]);
  }

  async getRepository(repo: RepoRef): Promise<RepositoryInfo> {
    this.read('getRepository', repo);
    return {
      full_name: `${repo.owner}/${repo.name}`,
      default_branch: this.opts.defaultBranch ?? 'main',
      html_url: `https://github.com/${repo.owner}/${repo.name}`,
    };
  }

  async listWorkflowRuns(
    repo: RepoRef,
    _workflowFile: string,
    query: WorkflowRunsQuery,
  ): Promise<WorkflowRunMeta[]> {
    this.read('listWorkflowRuns', repo);
    const runs = Object.entries(this.opts.runs ?? {}).find(([key]) => key.toLowerCase() === repoKey(repo))?.[1] ?? [];
    return runs.filter((r) => r.created_at.slice(0, 10) >= query.createdSince).slice(0, query.perPage);
  }

  async listRunArtifacts(repo: RepoRef, runId: number, name: string): Promise<RunArtifactMeta[]> {
    this.read('listRunArtifacts', repo);
    return (this.opts.artifacts?.[runId] ?? [])
      .filter((a) => a.name === name)
      .map((a) => ({
        id: a.id,
        name: a.name,
        size_in_bytes: a.size_in_bytes ?? a.bytes.byteLength,
        expired: a.expired ?? false,
      }));
  }

  async downloadArtifact(repo: RepoRef, artifactId: number, maxBytes: number): Promise<Uint8Array> {
    this.read('downloadArtifact', repo);
    const artifact = Object.values(this.opts.artifacts ?? {})
      .flat()
      .find((a) => a.id === artifactId);
    if (!artifact) throw mockGitHubError({ status: 404, message: 'Not Found' });
    if (artifact.expired) throw mockGitHubError({ status: 410, message: 'Artifact has expired' });
    if (artifact.bytes.byteLength > maxBytes) throw new ArtifactTooLargeError(maxBytes);
    return artifact.bytes;
  }

  async listPullRequests(_repo: RepoRef): Promise<PrMeta[]> {
    return (
      this.opts.pulls ?? [
        {
          number: 482,
          title: 'Add rate limiting to public API endpoints',
          author: 'marisa.koch',
          branch: 'feat/rate-limit-public',
          base: 'main',
          head_sha: 'a1b2c3d4',
          additions: 247,
          deletions: 38,
          files_count: 9,
          status: 'open',
          opened_at: '2026-06-01T00:00:00Z',
          updated_at: '2026-06-01T03:00:00Z',
        },
      ]
    );
  }

  async getPullRequest(_repo: RepoRef, n: number): Promise<PrDetail> {
    const base: PrDetail = {
      number: n,
      title: 'Add rate limiting to public API endpoints',
      author: 'marisa.koch',
      branch: 'feat/rate-limit-public',
      base: 'main',
      head_sha: 'a1b2c3d4',
      additions: 247,
      deletions: 38,
      files_count: 9,
      status: 'open',
      body: 'Add rate limiting. Closes #471.',
      files: [
        {
          path: 'src/config.ts',
          additions: 4,
          deletions: 0,
          patch: '@@ -10,3 +10,4 @@\n   port: 3000,\n+  stripeKey: "sk_live_xxx",\n   redisUrl: x,',
        },
      ],
      commits: [
        { sha: 'a1b2c3d4', message: 'Add limiter', author: 'marisa.koch', committed_at: null },
      ],
      linked_issue: null,
    };
    return { ...base, ...this.opts.detail };
  }

  async postReview(_repo: RepoRef, n: number, review: GitHubReviewPayload): Promise<{ id: string }> {
    this.posted.push({ n, review });
    return { id: `mock-review-${n}` };
  }

  async listReviewComments(_repo: RepoRef, _n: number): Promise<PrReviewComment[]> {
    return this.opts.comments ?? [];
  }

  async createReviewComment(
    _repo: RepoRef,
    _n: number,
    input: CreateReviewCommentInput,
  ): Promise<PrReviewComment> {
    this.createdComments.push(input);
    return {
      id: this.createdComments.length,
      path: input.path,
      line: input.line,
      original_line: input.line,
      side: input.side ?? 'RIGHT',
      body: input.body,
      user: this.opts.login ?? 'mock-user',
      created_at: '2026-06-01T00:00:00Z',
      html_url: `https://github.com/mock/mock/pull/1#discussion_r${this.createdComments.length}`,
      in_reply_to_id: input.inReplyTo ?? null,
      is_outdated: false,
    };
  }

  async openPullRequest(repo: RepoRef, payload: OpenPrPayload): Promise<{ url: string }> {
    this.calls.push({ method: 'openPullRequest', repo });
    if (this.opts.openPullRequestError) throw mockGitHubError(this.opts.openPullRequestError);
    this.openedPrs.push(payload);
    return { url: 'https://github.com/mock/mock/pull/1' };
  }

  async commitFiles(repo: RepoRef, payload: CommitFilesPayload): Promise<{ branch: string }> {
    this.calls.push({ method: 'commitFiles', repo });
    if (this.opts.commitFilesError) throw mockGitHubError(this.opts.commitFilesError);
    this.committed.push(payload);
    return { branch: payload.branch };
  }

  async findOpenPr(_repo: RepoRef, branch: string): Promise<{ url: string } | null> {
    const pr = this.openedPrs.find((p) => p.head === branch);
    return pr ? { url: 'https://github.com/mock/mock/pull/1' } : null;
  }

  async getIssue(_repo: RepoRef, n: number): Promise<IssueMeta> {
    return { number: n, title: `Issue #${n}`, body: 'mock issue', state: 'open' };
  }

  async currentLogin(): Promise<string> {
    return this.opts.login ?? 'mock-user';
  }
}

// ---------- Mock Git ----------
export interface MockGitOptions {
  diff?: string;
  files?: Record<string, string>;
  /** Name-only diff result (drives the incremental indexer's "changed files since X" path). */
  diffNameOnly?: string[];
  /** Override `currentHead()` so tests can simulate "sha unchanged since last index". */
  head?: string;
  /** Head `currentHead()` returns AFTER `sync()` runs — simulates fetch+reset advancing HEAD. */
  syncedHead?: string;
  /** Paths committed as symlinks or submodules: never listed, reported unreadable on read. */
  nonRegular?: string[];
}

/** Git's blob object ID for `content`, as `git hash-object` computes it. */
function gitBlobId(content: string): string {
  const bytes = Buffer.from(content);
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

export class MockGitClient implements GitClient {
  public cloned: { repo: RepoRef; url: string }[] = [];
  public syncs: { repo: RepoRef; branch: string }[] = [];
  private syncedHead?: string;

  constructor(private opts: MockGitOptions = {}) {}

  clonePathFor(repo: RepoRef): string {
    return `/mock/clones/${repo.owner}/${repo.name}`;
  }
  async clone(repo: RepoRef, url: string, _opts?: CloneOptions): Promise<{ path: string }> {
    this.cloned.push({ repo, url });
    return { path: this.clonePathFor(repo) };
  }
  async fetchPullHead(): Promise<void> {}
  async sync(repo: RepoRef, branch: string): Promise<{ head: string }> {
    this.syncs.push({ repo, branch });
    // After a sync, HEAD advances to syncedHead (or stays at head if unset).
    this.syncedHead = this.opts.syncedHead ?? this.opts.head ?? 'a1b2c3d4';
    return { head: this.syncedHead };
  }
  async currentHead(): Promise<string> {
    return this.syncedHead ?? this.opts.head ?? 'a1b2c3d4';
  }
  async diffNameOnly(): Promise<string[]> {
    return this.opts.diffNameOnly ?? [];
  }
  async resolveCommit(): Promise<string> {
    return 'b'.repeat(40);
  }
  async diff(): Promise<UnifiedDiff> {
    const raw =
      this.opts.diff ??
      'diff --git a/src/config.ts b/src/config.ts\n--- a/src/config.ts\n+++ b/src/config.ts\n@@ -10,3 +10,4 @@\n   port: 3000,\n+  stripeKey: "sk_live_xxx",\n   redisUrl: x,';
    return parseUnifiedDiff(raw);
  }
  async blame(): Promise<BlameLine[]> {
    return [{ line: 1, sha: 'a1b2c3d4', author: 'marisa.koch', date: '2026-06-01', summary: 'init' }];
  }
  async log(): Promise<GitCommit[]> {
    return [{ sha: 'a1b2c3d4', message: 'init', author: 'marisa.koch', date: '2026-06-01' }];
  }
  async readFile(_repo: RepoRef, path: string): Promise<string> {
    return this.opts.files?.[path] ?? '';
  }

  async listFilesAt(): Promise<GitTreeFile[]> {
    return Object.entries(this.opts.files ?? {}).map(([path, content]) => ({
      path,
      blob: gitBlobId(content),
      bytes: Buffer.byteLength(content),
    }));
  }

  async readFilesAt(
    _repo: RepoRef,
    _sha: string,
    paths: string[],
    { limit, maxBytes, accept, onFileOverLimit, onFileUnreadable }: GitFileReadOptions,
  ): Promise<Map<string, string>> {
    const files = paths.flatMap((path) => {
      if (this.opts.nonRegular?.includes(path)) {
        onFileUnreadable?.(path);
        return [];
      }
      const content = this.opts.files?.[path];
      if (content === undefined) return [];
      if (Buffer.byteLength(content) > maxBytes) {
        onFileOverLimit?.(path);
        return [];
      }
      if (!content.trim() || content.includes('\0')) {
        onFileUnreadable?.(path);
        return [];
      }
      if (accept && !accept(path, content)) return [];
      return [[path, content] as const];
    });
    return new Map(files.slice(0, limit));
  }
}

// ---------- Mock CodeIndex ----------
export class MockCodeIndex implements CodeIndex {
  async grep(_repo: RepoRef, pattern: string): Promise<CodeMatch[]> {
    return [{ path: 'src/config.ts', line: 12, text: `match for ${pattern}` }];
  }
  async symbols(): Promise<CodeSymbol[]> {
    return [{ path: 'src/middleware/ratelimit.ts', name: 'rateLimit', kind: 'function', line: 25 }];
  }
  async references(_repo: RepoRef, symbol: string): Promise<CodeReference[]> {
    return [{ fromPath: 'src/api/public/index.ts', toSymbol: symbol, line: 23 }];
  }
}

// ---------- Mock Auth / Secrets ----------
export class MockAuthProvider implements AuthProvider {
  constructor(
    private user: AuthUser = { id: 'u1', email: 'you@local', name: 'You' },
    private workspace: AuthWorkspace = { id: 'w1', name: 'default' },
  ) {}
  async currentUser(): Promise<AuthUser> {
    return this.user;
  }
  async currentWorkspace(): Promise<AuthWorkspace> {
    return this.workspace;
  }
}

export class MockSecretsProvider implements SecretsProvider {
  constructor(private secrets: Partial<Record<string, string>> = {}) {}
  async get(key: SecretKey): Promise<string | undefined> {
    return this.secrets[key as string];
  }
}
