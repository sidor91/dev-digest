import { Octokit } from 'octokit';
import type {
  GitHubClient,
  RepoRef,
  PrMeta,
  PrDetail,
  PrStatus,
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
} from '@devdigest/shared';
import { withRetry, withTimeout } from '../../platform/resilience.js';
import { declaredLength, readCappedBody } from './capped-body.js';

const TIMEOUT = 30_000;

function mapStatus(state: string, merged: boolean | undefined): PrStatus {
  if (merged) return 'merged';
  if (state === 'closed') return 'closed';
  return 'open';
}

/**
 * GitHubClient over Octokit REST — thin. PAT auth (fine-grained).
 * Reads PR list/detail/files/commits/issue; posts reviews; opens PRs.
 */
export class OctokitGitHubClient implements GitHubClient {
  private octokit: Octokit;

  /** `options.fetch` replaces the global `fetch` (tests pass a stub; production passes nothing). */
  constructor(token?: string, options: { fetch?: typeof fetch } = {}) {
    this.octokit = new Octokit({
      auth: token,
      ...(options.fetch ? { request: { fetch: options.fetch } } : {}),
    });
  }

  async getRepository(repo: RepoRef): Promise<RepositoryInfo> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          const { data } = await this.octokit.rest.repos.get({ owner: repo.owner, repo: repo.name });
          return { full_name: data.full_name, default_branch: data.default_branch, html_url: data.html_url };
        })(),
        TIMEOUT,
      ),
    );
  }

  async listPullRequests(repo: RepoRef): Promise<PrMeta[]> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          // Fetch open + recently merged/closed (most-recently-updated first) so
          // the list shows which PRs are merged vs still open — not just open.
          const res = await this.octokit.rest.pulls.list({
            owner: repo.owner,
            repo: repo.name,
            state: 'all',
            sort: 'updated',
            direction: 'desc',
            per_page: 50,
          });
          return res.data.map((pr) => ({
            number: pr.number,
            title: pr.title,
            author: pr.user?.login ?? 'unknown',
            branch: pr.head.ref,
            base: pr.base.ref,
            base_sha: pr.base.sha,
            body: pr.body,
            head_sha: pr.head.sha,
            additions: 0,
            deletions: 0,
            files_count: 0, // not present on the list payload; populated by getPullRequest
            status: mapStatus(pr.state, Boolean(pr.merged_at)) as PrStatus,
            opened_at: pr.created_at,
            updated_at: pr.updated_at,
          }));
        })(),
        TIMEOUT,
      ),
    );
  }

  async getPullRequest(repo: RepoRef, n: number): Promise<PrDetail> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          const { data: pr } = await this.octokit.rest.pulls.get({
            owner: repo.owner,
            repo: repo.name,
            pull_number: n,
          });
          const parameters = { owner: repo.owner, repo: repo.name, pull_number: n };
          const [files, { data: commits }] = await Promise.all([
            this.octokit.paginate(this.octokit.rest.pulls.listFiles, { ...parameters, per_page: 100 }),
            this.octokit.rest.pulls.listCommits({ ...parameters, per_page: 100 }),
          ]);
          const { data: latest } = await this.octokit.rest.pulls.get(parameters);
          if (latest.head.sha !== pr.head.sha || latest.base.sha !== pr.base.sha) {
            throw new Error('Pull request revision changed while it was being imported');
          }
          return {
            number: latest.number,
            title: latest.title,
            author: latest.user?.login ?? 'unknown',
            branch: latest.head.ref,
            base: latest.base.ref,
            base_sha: latest.base.sha,
            head_sha: latest.head.sha,
            additions: latest.additions,
            deletions: latest.deletions,
            files_count: latest.changed_files,
            status: mapStatus(latest.state, Boolean(latest.merged_at)) as PrStatus,
            opened_at: latest.created_at,
            updated_at: latest.updated_at,
            body: latest.body,
            files: files.map((f) => ({
              path: f.filename,
              additions: f.additions,
              deletions: f.deletions,
              patch: f.patch,
            })),
            commits: commits.map((c) => ({
              sha: c.sha,
              message: c.commit.message,
              author: c.commit.author?.name ?? c.author?.login ?? 'unknown',
              committed_at: c.commit.author?.date,
            })),
          };
        })(),
        TIMEOUT,
      ),
    );
  }

  async listWorkflowRuns(
    repo: RepoRef,
    workflowFile: string,
    query: WorkflowRunsQuery,
  ): Promise<WorkflowRunMeta[]> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          const { data } = await this.octokit.rest.actions.listWorkflowRuns({
            owner: repo.owner,
            repo: repo.name,
            workflow_id: workflowFile,
            event: query.event,
            created: `>=${query.createdSince}`,
            per_page: query.perPage,
          });
          return data.workflow_runs.map((run) => ({
            id: run.id,
            run_attempt: run.run_attempt ?? 1,
            status: run.status ?? 'unknown',
            conclusion: run.conclusion ?? null,
            head_sha: run.head_sha,
            html_url: run.html_url,
            created_at: run.created_at,
            updated_at: run.updated_at,
            repository_full_name: run.repository.full_name,
            repository_html_url: run.repository.html_url,
            head_repository_full_name: run.head_repository?.full_name ?? null,
            pull_numbers: (run.pull_requests ?? []).map((pr) => pr.number),
          }));
        })(),
        TIMEOUT,
      ),
    );
  }

  async listRunArtifacts(repo: RepoRef, runId: number, name: string): Promise<RunArtifactMeta[]> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          const { data } = await this.octokit.rest.actions.listWorkflowRunArtifacts({
            owner: repo.owner,
            repo: repo.name,
            run_id: runId,
            name,
            per_page: 100,
          });
          return data.artifacts.map((a) => ({
            id: a.id,
            name: a.name,
            size_in_bytes: a.size_in_bytes,
            expired: a.expired,
          }));
        })(),
        TIMEOUT,
      ),
    );
  }

  async downloadArtifact(repo: RepoRef, artifactId: number, maxBytes: number): Promise<Uint8Array> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          const res = await this.octokit.rest.actions.downloadArtifact({
            owner: repo.owner,
            repo: repo.name,
            artifact_id: artifactId,
            archive_format: 'zip',
            request: { parseSuccessResponseBody: false },
          });
          const body = res.data as unknown as ReadableStream<Uint8Array>;
          return readCappedBody(body, declaredLength(res.headers['content-length']), maxBytes);
        })(),
        TIMEOUT,
      ),
    );
  }

  async postReview(
    repo: RepoRef,
    n: number,
    review: GitHubReviewPayload,
  ): Promise<{ id: string }> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          const res = await this.octokit.rest.pulls.createReview({
            owner: repo.owner,
            repo: repo.name,
            pull_number: n,
            body: review.body,
            event: review.event,
            comments: review.comments?.map((c) => ({
              path: c.path,
              line: c.line,
              body: c.body,
            })),
          });
          return { id: String(res.data.id) };
        })(),
        TIMEOUT,
      ),
    );
  }

  /** Shape an Octokit review-comment payload into our DTO. */
  private mapReviewComment(c: {
    id: number;
    path: string;
    line?: number | null;
    original_line?: number | null;
    side?: string | null;
    body: string;
    user: { login: string } | null;
    created_at: string;
    html_url: string;
    in_reply_to_id?: number;
  }): PrReviewComment {
    return {
      id: c.id,
      path: c.path,
      line: c.line ?? null,
      original_line: c.original_line ?? null,
      side: c.side === 'LEFT' ? 'LEFT' : 'RIGHT',
      body: c.body,
      user: c.user?.login ?? 'unknown',
      created_at: c.created_at,
      html_url: c.html_url,
      in_reply_to_id: c.in_reply_to_id ?? null,
      // GitHub drops `line` when the comment can no longer be placed on the diff.
      is_outdated: c.line == null,
    };
  }

  async listReviewComments(repo: RepoRef, n: number): Promise<PrReviewComment[]> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          const res = await this.octokit.rest.pulls.listReviewComments({
            owner: repo.owner,
            repo: repo.name,
            pull_number: n,
            per_page: 100,
          });
          return res.data.map((c) => this.mapReviewComment(c));
        })(),
        TIMEOUT,
      ),
    );
  }

  async createReviewComment(
    repo: RepoRef,
    n: number,
    input: CreateReviewCommentInput,
  ): Promise<PrReviewComment> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          if (input.inReplyTo != null) {
            const res = await this.octokit.rest.pulls.createReplyForReviewComment({
              owner: repo.owner,
              repo: repo.name,
              pull_number: n,
              comment_id: input.inReplyTo,
              body: input.body,
            });
            return this.mapReviewComment(res.data);
          }
          const res = await this.octokit.rest.pulls.createReviewComment({
            owner: repo.owner,
            repo: repo.name,
            pull_number: n,
            commit_id: input.commitId,
            path: input.path,
            line: input.line,
            side: input.side ?? 'RIGHT',
            body: input.body,
          });
          return this.mapReviewComment(res.data);
        })(),
        TIMEOUT,
      ),
    );
  }

  async openPullRequest(repo: RepoRef, payload: OpenPrPayload): Promise<{ url: string }> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          const res = await this.octokit.rest.pulls.create({
            owner: repo.owner,
            repo: repo.name,
            title: payload.title,
            head: payload.head,
            base: payload.base,
            body: payload.body,
          });
          return { url: res.data.html_url };
        })(),
        TIMEOUT,
      ),
    );
  }

  async commitFiles(
    repo: RepoRef,
    payload: CommitFilesPayload,
  ): Promise<{ branch: string }> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          const owner = repo.owner;
          const name = repo.name;
          const g = this.octokit.rest.git;

          // Parent commit: the target branch if it already exists, else the base.
          let parentSha: string;
          let branchExists = false;
          try {
            const ref = await g.getRef({ owner, repo: name, ref: `heads/${payload.branch}` });
            parentSha = ref.data.object.sha;
            branchExists = true;
          } catch {
            const baseRef = await g.getRef({ owner, repo: name, ref: `heads/${payload.base}` });
            parentSha = baseRef.data.object.sha;
          }

          // New tree layered on the parent's tree (so unrelated files are kept),
          // minus the files of a replaced folder that this commit does not write.
          const parentCommit = await g.getCommit({ owner, repo: name, commit_sha: parentSha });
          const rootTree = parentCommit.data.tree.sha;
          const written = new Set(payload.files.map((f) => f.path));
          const deleted: string[] = [];
          for (const folder of payload.replaceFolders ?? []) {
            for (const path of await this.filesUnder(repo, rootTree, folder)) {
              if (!written.has(path)) deleted.push(path);
            }
          }
          const tree = await g.createTree({
            owner,
            repo: name,
            base_tree: rootTree,
            tree: [
              ...payload.files.map((f) => ({
                path: f.path,
                mode: '100644' as const,
                type: 'blob' as const,
                content: f.contents,
              })),
              // A null sha deletes the path from the base tree.
              ...deleted.map((path) => ({ path, mode: '100644' as const, type: 'blob' as const, sha: null })),
            ],
          });

          const commit = await g.createCommit({
            owner,
            repo: name,
            message: payload.message,
            tree: tree.data.sha,
            parents: [parentSha],
          });

          if (branchExists) {
            await g.updateRef({
              owner,
              repo: name,
              ref: `heads/${payload.branch}`,
              sha: commit.data.sha,
              force: true,
            });
          } else {
            await g.createRef({
              owner,
              repo: name,
              ref: `refs/heads/${payload.branch}`,
              sha: commit.data.sha,
            });
          }
          return { branch: payload.branch };
        })(),
        TIMEOUT,
      ),
    );
  }

  /**
   * Paths of the files under `folder` (for example ".devdigest/agents/") in the
   * tree `rootTree`, in any subfolder; empty when the folder does not exist.
   * Walks down one tree per path segment, then lists only that folder's tree.
   */
  private async filesUnder(repo: RepoRef, rootTree: string, folder: string): Promise<string[]> {
    const g = this.octokit.rest.git;
    let treeSha = rootTree;
    for (const segment of folder.split('/').filter(Boolean)) {
      const level = await g.getTree({ owner: repo.owner, repo: repo.name, tree_sha: treeSha });
      const next = level.data.tree.find((entry) => entry.path === segment && entry.type === 'tree');
      if (!next?.sha) return [];
      treeSha = next.sha;
    }
    const listed = await g.getTree({ owner: repo.owner, repo: repo.name, tree_sha: treeSha, recursive: 'true' });
    if (listed.data.truncated) throw new Error(`GitHub truncated the file list of ${folder}`);
    const prefix = folder.endsWith('/') ? folder : `${folder}/`;
    return listed.data.tree.filter((entry) => entry.type === 'blob' && entry.path).map((entry) => `${prefix}${entry.path}`);
  }

  async findOpenPr(repo: RepoRef, branch: string): Promise<{ url: string } | null> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          const res = await this.octokit.rest.pulls.list({
            owner: repo.owner,
            repo: repo.name,
            state: 'open',
            head: `${repo.owner}:${branch}`,
            per_page: 1,
          });
          const pr = res.data[0];
          return pr ? { url: pr.html_url } : null;
        })(),
        TIMEOUT,
      ),
    );
  }

  async getIssue(repo: RepoRef, n: number, signal?: AbortSignal): Promise<IssueMeta> {
    const res = await withRetry(() =>
      withTimeout(
        this.octokit.rest.issues.get({ owner: repo.owner, repo: repo.name, issue_number: n, request: { signal } }),
        TIMEOUT,
      ),
    );
    return {
      number: res.data.number,
      title: res.data.title,
      body: res.data.body,
      state: res.data.state,
    };
  }

  async listLinkedIssues(repo: RepoRef, n: number, signal: AbortSignal) {
    const result = await this.octokit.graphql<{
      repository: { pullRequest: { closingIssuesReferences: {
        nodes: { number: number; repository: { name: string; owner: { login: string } } }[];
      } } | null } | null;
    }>(`query($owner: String!, $name: String!, $number: Int!) {
      repository(owner: $owner, name: $name) {
        pullRequest(number: $number) {
          closingIssuesReferences(first: 4) { nodes { number repository { name owner { login } } } }
        }
      }
    }`, { owner: repo.owner, name: repo.name, number: n, request: { signal } });
    return (result.repository?.pullRequest?.closingIssuesReferences.nodes ?? []).map((issue) => ({
      repo: { owner: issue.repository.owner.login, name: issue.repository.name },
      number: issue.number,
    }));
  }

  async getFileAt(repo: RepoRef, ref: string, path: string, maxBytes: number, signal: AbortSignal) {
    const params = { owner: repo.owner, repo: repo.name, request: { signal } };
    const sha = /^[0-9a-f]{40}$/i.test(ref)
      ? ref : (await this.octokit.rest.repos.getCommit({ ...params, ref })).data.sha;
    const { data } = await this.octokit.rest.repos.getContent({ ...params, path, ref: sha });
    if (Array.isArray(data) || data.type !== 'file') return undefined;
    if (data.size > maxBytes) return { status: 'limit' as const };
    if (data.encoding !== 'base64') return undefined;
    const bytes = Buffer.from(data.content, 'base64');
    if (bytes.length > maxBytes) return { status: 'limit' as const };
    return { sha, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  }

  async currentLogin(): Promise<string> {
    const res = await withRetry(() =>
      withTimeout(this.octokit.rest.users.getAuthenticated(), TIMEOUT),
    );
    return res.data.login;
  }
}
