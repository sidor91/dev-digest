import { describe, it, expect } from 'vitest';
import type { WorkflowRunMeta } from '@devdigest/shared';
import { OctokitGitHubClient } from '../src/adapters/github/octokit.js';
import { MockGitHubClient, MOCK_WORKFLOW_SCOPE_ERROR } from '../src/adapters/mocks.js';

const REPO = { owner: 'acme', name: 'widgets' };

interface Seen {
  method: string;
  url: URL;
  authorization: string | null;
}

/** A `fetch` stub that answers every request with `respond` and records what it saw. No network. */
function stubFetch(respond: (url: URL) => Response) {
  const seen: Seen[] = [];
  const fetchStub = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    seen.push({ method: request.method, url, authorization: request.headers.get('authorization') });
    return respond(url);
  }) as typeof fetch;
  return { fetch: fetchStub, seen };
}

function json(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8' },
    ...init,
  });
}

function clientFor(respond: (url: URL) => Response) {
  const stub = stubFetch(respond);
  return { client: new OctokitGitHubClient('test-token', { fetch: stub.fetch }), seen: stub.seen };
}

describe('OctokitGitHubClient.getRepository', () => {
  it('reads the repository and returns its name, default branch and page', async () => {
    const { client, seen } = clientFor(() =>
      json({
        full_name: 'acme/widgets',
        default_branch: 'trunk',
        html_url: 'https://github.com/acme/widgets',
        private: true,
        id: 7,
      }),
    );

    expect(await client.getRepository(REPO)).toEqual({
      full_name: 'acme/widgets',
      default_branch: 'trunk',
      html_url: 'https://github.com/acme/widgets',
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.method).toBe('GET');
    expect(seen[0]!.url.pathname).toBe('/repos/acme/widgets');
  });
});

function rawRun(overrides: Record<string, unknown> = {}) {
  return {
    id: 501,
    run_attempt: 2,
    status: 'completed',
    conclusion: 'success',
    head_sha: 'a'.repeat(40),
    html_url: 'https://github.com/acme/widgets/actions/runs/501',
    created_at: '2026-12-10T10:00:00Z',
    updated_at: '2026-12-10T10:05:00Z',
    name: 'DevDigest Review',
    event: 'pull_request',
    repository: { full_name: 'acme/widgets', html_url: 'https://github.com/acme/widgets', id: 1 },
    head_repository: { full_name: 'forker/widgets', html_url: 'https://github.com/forker/widgets', id: 2 },
    pull_requests: [{ number: 12, id: 99 }, { number: 13, id: 100 }],
    ...overrides,
  };
}

describe('OctokitGitHubClient.listWorkflowRuns', () => {
  it('asks for the workflow file runs of one event since a day and maps each run', async () => {
    const { client, seen } = clientFor(() =>
      json({ total_count: 1, workflow_runs: [rawRun()] }),
    );

    const runs = await client.listWorkflowRuns(REPO, 'devdigest-review.yml', {
      event: 'pull_request',
      createdSince: '2026-12-01',
      perPage: 50,
    });

    expect(seen).toHaveLength(1);
    expect(seen[0]!.method).toBe('GET');
    expect(seen[0]!.url.pathname).toBe('/repos/acme/widgets/actions/workflows/devdigest-review.yml/runs');
    expect(Object.fromEntries(seen[0]!.url.searchParams)).toEqual({
      event: 'pull_request',
      created: '>=2026-12-01',
      per_page: '50',
    });
    expect(runs).toEqual([
      {
        id: 501,
        run_attempt: 2,
        status: 'completed',
        conclusion: 'success',
        head_sha: 'a'.repeat(40),
        html_url: 'https://github.com/acme/widgets/actions/runs/501',
        created_at: '2026-12-10T10:00:00Z',
        updated_at: '2026-12-10T10:05:00Z',
        repository_full_name: 'acme/widgets',
        repository_html_url: 'https://github.com/acme/widgets',
        head_repository_full_name: 'forker/widgets',
        pull_numbers: [12, 13],
      },
    ]);
  });

  it('maps a missing head repository and missing pull requests to null and an empty list', async () => {
    const { client } = clientFor(() =>
      json({
        total_count: 1,
        workflow_runs: [
          rawRun({ head_repository: null, pull_requests: null, conclusion: null, status: 'in_progress' }),
        ],
      }),
    );

    const [run] = await client.listWorkflowRuns(REPO, 'devdigest-review.yml', {
      event: 'pull_request',
      createdSince: '2026-12-01',
      perPage: 50,
    });

    expect(run).toMatchObject({
      head_repository_full_name: null,
      pull_numbers: [],
      conclusion: null,
      status: 'in_progress',
    });
  });
});

describe('OctokitGitHubClient.listRunArtifacts', () => {
  it('lists the named artifacts of one run with their size and expiry', async () => {
    const { client, seen } = clientFor(() =>
      json({
        total_count: 2,
        artifacts: [
          { id: 9, name: 'devdigest-result', size_in_bytes: 1234, expired: false, url: 'x', node_id: 'n' },
          { id: 10, name: 'devdigest-result', size_in_bytes: 99, expired: true },
        ],
      }),
    );

    const artifacts = await client.listRunArtifacts(REPO, 501, 'devdigest-result');

    expect(seen).toHaveLength(1);
    expect(seen[0]!.method).toBe('GET');
    expect(seen[0]!.url.pathname).toBe('/repos/acme/widgets/actions/runs/501/artifacts');
    expect(seen[0]!.url.searchParams.get('name')).toBe('devdigest-result');
    expect(artifacts).toEqual([
      { id: 9, name: 'devdigest-result', size_in_bytes: 1234, expired: false },
      { id: 10, name: 'devdigest-result', size_in_bytes: 99, expired: true },
    ]);
  });
});

/** A response body of `chunks` that records how many chunks were pulled and whether it was cancelled. */
function trackedStream(chunks: Uint8Array[]) {
  const state = { pulled: 0, cancelled: false };
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const chunk = chunks[state.pulled];
        if (!chunk) return controller.close();
        state.pulled += 1;
        controller.enqueue(chunk);
      },
      cancel() {
        state.cancelled = true;
      },
    },
    // No read-ahead, so `pulled` counts only what the client asked for.
    { highWaterMark: 0 },
  );
  return { body, state };
}

function zipResponse(body: ConstructorParameters<typeof Response>[0], headers: Record<string, string> = {}): Response {
  return new Response(body, { status: 200, headers: { 'content-type': 'application/zip', ...headers } });
}

describe('OctokitGitHubClient.downloadArtifact', () => {
  it('downloads the zip bytes of one artifact', async () => {
    const bytes = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);
    const { client, seen } = clientFor(() => zipResponse(bytes));

    const result = await client.downloadArtifact(REPO, 9, 1024);

    expect(seen).toHaveLength(1);
    expect(seen[0]!.method).toBe('GET');
    expect(seen[0]!.url.pathname).toBe('/repos/acme/widgets/actions/artifacts/9/zip');
    expect(result).toBeInstanceOf(Uint8Array);
    expect(Array.from(result)).toEqual(Array.from(bytes));
  });

  it('accepts an archive of exactly the byte cap', async () => {
    const { client } = clientFor(() => zipResponse(new Uint8Array(64)));

    expect((await client.downloadArtifact(REPO, 9, 64)).byteLength).toBe(64);
  });

  it('refuses a declared length over the cap without reading the body', async () => {
    const { body, state } = trackedStream([new Uint8Array(10)]);
    const { client } = clientFor(() => zipResponse(body, { 'content-length': '5000' }));

    await expect(client.downloadArtifact(REPO, 9, 100)).rejects.toMatchObject({ code: 'artifact_too_large' });
    expect(state.pulled).toBe(0);
    expect(state.cancelled).toBe(true);
  });

  it('stops reading a body that grows past the cap when no length was declared', async () => {
    const chunks = Array.from({ length: 50 }, () => new Uint8Array(40));
    const { body, state } = trackedStream(chunks);
    const { client } = clientFor(() => zipResponse(body));

    await expect(client.downloadArtifact(REPO, 9, 100)).rejects.toMatchObject({ code: 'artifact_too_large' });
    // 40 + 40 + 40 = 120 > 100: the third chunk trips the cap; the other 47 are never read.
    expect(state.pulled).toBeLessThanOrEqual(4);
    expect(state.cancelled).toBe(true);
  });
});

describe('OctokitGitHubClient error status', () => {
  const calls: [string, (c: OctokitGitHubClient) => Promise<unknown>][] = [
    ['getRepository', (c) => c.getRepository(REPO)],
    [
      'listWorkflowRuns',
      (c) => c.listWorkflowRuns(REPO, 'devdigest-review.yml', { event: 'pull_request', createdSince: '2026-12-01', perPage: 50 }),
    ],
    ['listRunArtifacts', (c) => c.listRunArtifacts(REPO, 501, 'devdigest-result')],
    ['downloadArtifact', (c) => c.downloadArtifact(REPO, 9, 1024)],
  ];

  for (const status of [401, 403, 404]) {
    it.each(calls)(`%s keeps GitHub's ${status} on the error and asks only once`, async (_name, call) => {
      const { client, seen } = clientFor(() =>
        json({ message: `GitHub said ${status}`, documentation_url: 'https://docs.github.com' }, { status }),
      );

      await expect(call(client)).rejects.toMatchObject({ status, message: expect.stringContaining(`GitHub said ${status}`) });
      expect(seen).toHaveLength(1);
    });
  }
});

describe('OctokitGitHubClient and secrets (AC-25)', () => {
  it('has no method that reads Actions secrets', () => {
    const names = Object.getOwnPropertyNames(OctokitGitHubClient.prototype);
    expect(names.filter((n) => /secret/i.test(n))).toEqual([]);
  });
});

function run(overrides: Partial<WorkflowRunMeta> = {}): WorkflowRunMeta {
  return {
    id: 1,
    run_attempt: 1,
    status: 'completed',
    conclusion: 'success',
    head_sha: 'b'.repeat(40),
    html_url: 'https://github.com/acme/widgets/actions/runs/1',
    created_at: '2026-12-10T10:00:00Z',
    updated_at: '2026-12-10T10:05:00Z',
    repository_full_name: 'acme/widgets',
    repository_html_url: 'https://github.com/acme/widgets',
    head_repository_full_name: 'acme/widgets',
    pull_numbers: [12],
    ...overrides,
  };
}

const QUERY = { event: 'pull_request', createdSince: '2026-12-01', perPage: 50 } as const;

describe('MockGitHubClient Actions methods', () => {
  it('answers getRepository with the configured default branch, main otherwise', async () => {
    expect(await new MockGitHubClient().getRepository(REPO)).toEqual({
      full_name: 'acme/widgets',
      default_branch: 'main',
      html_url: 'https://github.com/acme/widgets',
    });
    expect((await new MockGitHubClient({ defaultBranch: 'trunk' }).getRepository(REPO)).default_branch).toBe('trunk');
  });

  it('returns the runs configured for a repository, newest window only, and none for another repository', async () => {
    const gh = new MockGitHubClient({
      runs: {
        'acme/widgets': [
          run({ id: 3, created_at: '2026-12-12T00:00:00Z' }),
          run({ id: 2, created_at: '2026-12-05T00:00:00Z' }),
          run({ id: 1, created_at: '2026-11-20T00:00:00Z' }),
        ],
      },
    });

    expect((await gh.listWorkflowRuns(REPO, 'devdigest-review.yml', QUERY)).map((r) => r.id)).toEqual([3, 2]);
    expect(
      (await gh.listWorkflowRuns(REPO, 'devdigest-review.yml', { ...QUERY, perPage: 1 })).map((r) => r.id),
    ).toEqual([3]);
    expect(await gh.listWorkflowRuns({ owner: 'ACME', name: 'Widgets' }, 'devdigest-review.yml', QUERY)).toHaveLength(2);
    expect(await gh.listWorkflowRuns({ owner: 'acme', name: 'other' }, 'devdigest-review.yml', QUERY)).toEqual([]);
  });

  it('lists a run artifacts by name and downloads the configured bytes', async () => {
    const bytes = Uint8Array.from([1, 2, 3, 4]);
    const gh = new MockGitHubClient({
      artifacts: {
        501: [
          { id: 9, name: 'devdigest-result', bytes },
          { id: 10, name: 'other', bytes: new Uint8Array(1) },
          { id: 11, name: 'devdigest-result', bytes, expired: true, size_in_bytes: 999_999 },
        ],
      },
    });

    expect(await gh.listRunArtifacts(REPO, 501, 'devdigest-result')).toEqual([
      { id: 9, name: 'devdigest-result', size_in_bytes: 4, expired: false },
      { id: 11, name: 'devdigest-result', size_in_bytes: 999_999, expired: true },
    ]);
    expect(await gh.listRunArtifacts(REPO, 502, 'devdigest-result')).toEqual([]);
    expect(Array.from(await gh.downloadArtifact(REPO, 9, 100))).toEqual([1, 2, 3, 4]);
  });

  it('enforces the byte cap on download like the real client, and reports a missing artifact as 404', async () => {
    const gh = new MockGitHubClient({ artifacts: { 501: [{ id: 9, name: 'devdigest-result', bytes: new Uint8Array(10) }] } });

    await expect(gh.downloadArtifact(REPO, 9, 9)).rejects.toMatchObject({ code: 'artifact_too_large' });
    expect((await gh.downloadArtifact(REPO, 9, 10)).byteLength).toBe(10);
    await expect(gh.downloadArtifact(REPO, 404, 10)).rejects.toMatchObject({ status: 404 });
  });

  it('fails every read method for a repository configured with an error, keeping its status', async () => {
    const gh = new MockGitHubClient({
      runs: { 'acme/widgets': [run()] },
      repoErrors: { 'acme/widgets': { status: 403, message: 'Resource not accessible by personal access token' } },
    });
    const reads = [
      () => gh.getRepository(REPO),
      () => gh.listWorkflowRuns(REPO, 'devdigest-review.yml', QUERY),
      () => gh.listRunArtifacts(REPO, 501, 'devdigest-result'),
      () => gh.downloadArtifact(REPO, 9, 10),
    ];

    for (const read of reads) {
      await expect(read()).rejects.toMatchObject({ status: 403, message: 'Resource not accessible by personal access token' });
    }
    // Another repository is unaffected.
    expect(await gh.listWorkflowRuns({ owner: 'acme', name: 'other' }, 'devdigest-review.yml', QUERY)).toEqual([]);
  });

  it('records which methods ran on which repository', async () => {
    const gh = new MockGitHubClient();
    await gh.getRepository(REPO);
    await gh.listWorkflowRuns(REPO, 'devdigest-review.yml', QUERY);

    expect(gh.calls.map((c) => [c.method, `${c.repo.owner}/${c.repo.name}`])).toEqual([
      ['getRepository', 'acme/widgets'],
      ['listWorkflowRuns', 'acme/widgets'],
    ]);
  });

  it('has no method that reads Actions secrets (AC-25)', () => {
    expect(Object.getOwnPropertyNames(MockGitHubClient.prototype).filter((n) => /secret/i.test(n))).toEqual([]);
  });
});

describe('MockGitHubClient failure injection', () => {
  const payload = { branch: 'devdigest/ci', base: 'main', message: 'Add DevDigest', files: [] };
  const pr = { title: 't', head: 'devdigest/ci', base: 'main', body: 'b' };

  it('refuses commitFiles with the workflow-scope message and records the attempt, not a commit', async () => {
    const gh = new MockGitHubClient({ commitFilesError: MOCK_WORKFLOW_SCOPE_ERROR });

    await expect(gh.commitFiles(REPO, payload)).rejects.toMatchObject({
      message: expect.stringMatching(/workflow.*scope/i),
    });
    expect(gh.committed).toEqual([]);
    expect(gh.calls.map((c) => c.method)).toEqual(['commitFiles']);
  });

  it('fails openPullRequest with a generic error and opens nothing', async () => {
    const gh = new MockGitHubClient({ openPullRequestError: { status: 422, message: 'Validation Failed' } });

    await expect(gh.openPullRequest(REPO, pr)).rejects.toMatchObject({ status: 422, message: 'Validation Failed' });
    expect(gh.openedPrs).toEqual([]);
  });

  it('still commits and opens pull requests when nothing is injected', async () => {
    const gh = new MockGitHubClient();

    await gh.commitFiles(REPO, payload);
    await gh.openPullRequest(REPO, pr);

    expect(gh.committed).toEqual([payload]);
    expect(gh.openedPrs).toEqual([pr]);
    expect(gh.calls.map((c) => c.method)).toEqual(['commitFiles', 'openPullRequest']);
  });
});

describe('OctokitGitHubClient.commitFiles replaced folders (AC-7 replacement)', () => {
  interface Request {
    method: string;
    path: string;
    body: unknown;
  }

  const TREES: Record<string, { path: string; type: 'blob' | 'tree'; sha: string }[]> = {
    'root-tree': [
      { path: '.devdigest', type: 'tree', sha: 'devdigest-tree' },
      { path: 'README.md', type: 'blob', sha: 'readme' },
    ],
    'devdigest-tree': [
      { path: 'agents', type: 'tree', sha: 'agents-tree' },
      { path: 'memory.jsonl', type: 'blob', sha: 'memory' },
    ],
    'agents-tree': [
      { path: 'old-reviewer.yaml', type: 'blob', sha: 'old' },
      { path: 'security-reviewer.yaml', type: 'blob', sha: 'current' },
    ],
  };

  /** A fake Git Data API: `devdigest/ci` is missing, `main` points at a commit with `rootTree`. */
  function gitClient(rootTree: keyof typeof TREES | 'empty-tree') {
    const requests: Request[] = [];
    const fetchStub = (async (input: string | URL | Request, init?: RequestInit) => {
      const request = input instanceof globalThis.Request ? input : new globalThis.Request(input, init);
      const path = decodeURIComponent(new URL(request.url).pathname);
      const text = request.method === 'GET' ? '' : await request.text();
      requests.push({ method: request.method, path, body: text ? JSON.parse(text) : null });
      if (path.endsWith('/git/ref/heads/devdigest/ci')) return json({ message: 'Not Found' }, { status: 404 });
      if (path.endsWith('/git/ref/heads/main')) return json({ object: { sha: 'base-commit' } });
      if (path.endsWith('/git/commits/base-commit')) return json({ sha: 'base-commit', tree: { sha: rootTree } });
      const tree = /\/git\/trees\/([^/]+)$/.exec(path);
      if (request.method === 'GET' && tree) return json({ sha: tree[1], tree: TREES[tree[1]!] ?? [], truncated: false });
      if (path.endsWith('/git/trees')) return json({ sha: 'new-tree' }, { status: 201 });
      if (path.endsWith('/git/commits')) return json({ sha: 'new-commit' }, { status: 201 });
      if (path.endsWith('/git/refs')) return json({ ref: 'refs/heads/devdigest/ci' }, { status: 201 });
      return json({ message: `unexpected ${request.method} ${path}` }, { status: 500 });
    }) as typeof fetch;
    return { client: new OctokitGitHubClient('test-token', { fetch: fetchStub }), requests };
  }

  const NEW_MANIFEST = { path: '.devdigest/agents/security-reviewer.yaml', contents: 'name: Security Reviewer\n' };
  const PAYLOAD = { branch: 'devdigest/ci', base: 'main', message: 'Add DevDigest CI review', files: [NEW_MANIFEST] };

  function treeEntries(requests: Request[]) {
    const created = requests.find((r) => r.method === 'POST' && r.path.endsWith('/git/trees'));
    return (created!.body as { tree: { path: string; sha?: string | null; content?: string }[] }).tree;
  }

  it('deletes the files under a replaced folder that the commit does not write', async () => {
    const { client, requests } = gitClient('root-tree');

    await client.commitFiles(REPO, { ...PAYLOAD, replaceFolders: ['.devdigest/agents/'] });

    // The other agent's manifest is deleted (sha null); the written one keeps its new contents.
    expect(treeEntries(requests)).toEqual([
      { path: NEW_MANIFEST.path, mode: '100644', type: 'blob', content: NEW_MANIFEST.contents },
      { path: '.devdigest/agents/old-reviewer.yaml', mode: '100644', type: 'blob', sha: null },
    ]);
  });

  it('deletes nothing when the parent has no such folder, as on a first install', async () => {
    const { client, requests } = gitClient('empty-tree');

    await client.commitFiles(REPO, { ...PAYLOAD, replaceFolders: ['.devdigest/agents/'] });

    // Only the written file is in the new tree; no deletion entry.
    expect(treeEntries(requests)).toEqual([
      { path: NEW_MANIFEST.path, mode: '100644', type: 'blob', content: NEW_MANIFEST.contents },
    ]);
  });

  it('reads no tree and deletes nothing without replaced folders', async () => {
    const { client, requests } = gitClient('root-tree');

    await client.commitFiles(REPO, PAYLOAD);

    // No tree was listed, so files outside the payload are kept as before.
    expect(requests.filter((r) => r.method === 'GET' && r.path.includes('/git/trees/'))).toEqual([]);
    expect(treeEntries(requests)).toEqual([
      { path: NEW_MANIFEST.path, mode: '100644', type: 'blob', content: NEW_MANIFEST.contents },
    ]);
  });
});
