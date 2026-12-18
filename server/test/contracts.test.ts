import { describe, it, expect } from 'vitest';
import {
  Review,
  Finding,
  Intent,
  BlastRadius,
  Risks,
  PrHistory,
  SmartDiff,
  Conformance,
  OnboardingTour,
  OnboardingTourState,
  OnboardingGenerateAccepted,
  MemoryItem,
  RunTrace,
  Settings,
  Repo,
  PrDetail,
  ProjectContextList,
  ProjectContextFile,
  ContextAttachments,
  AgentContextAttachments,
  PrBrief,
  PrBriefState,
  ReviewFocusItem,
  BriefInputs,
  BriefErrorCode,
  MultiRunLaunchRequest,
  MultiRunLaunchResponse,
  MultiRunRead,
  MultiRunTake,
  MultiRunLatest,
} from '@devdigest/shared';
import * as shared from '@devdigest/shared';

/**
 * Contract tests — parse/round-trip the fixtures from data.jsx/data2.jsx
 * so feature agents can rely on the schemas matching the prototype data.
 */
describe('AI contracts parse fixtures', () => {
  it('Review + Finding (data.jsx VERDICT/FINDINGS)', () => {
    const review = Review.parse({
      verdict: 'request_changes',
      summary: 'Two blockers before merge.',
      score: 61,
      findings: [
        {
          id: 'f1',
          severity: 'CRITICAL',
          category: 'security',
          title: 'Hardcoded Stripe secret key in commit',
          file: 'src/config.ts',
          start_line: 12,
          end_line: 12,
          rationale: 'Line 12 contains a literal `sk_live_` Stripe key.',
          suggestion: 'Move to env and rotate.',
          confidence: 0.98,
          kind: 'secret_leak',
        },
      ],
    });
    expect(review.findings).toHaveLength(1);
    expect(review.score).toBe(61);
  });

  it('lethal-trifecta Finding variant', () => {
    const f = Finding.parse({
      id: 'f2',
      severity: 'CRITICAL',
      category: 'security',
      title: 'Lethal trifecta',
      file: 'src/api/public/webhooks.ts',
      start_line: 61,
      end_line: 74,
      rationale: 'all three legs present',
      confidence: 0.79,
      kind: 'lethal_trifecta',
      trifecta_components: ['private_data_access', 'untrusted_input', 'exfil_path'],
      evidence: [{ component: 'untrusted_input', file: 'src/api/public/webhooks.ts', line: 61 }],
    });
    expect(f.trifecta_components).toContain('exfil_path');
  });

  it('BlastRadius keeps optional degraded / reason / link_sha and rejects an unknown reason', () => {
    const base = {
      changed_symbols: [{ name: 'rateLimit', file: 'a.ts', kind: 'function' }],
      downstream: [],
      summary: 's',
    };

    const degraded = BlastRadius.parse({
      ...base,
      degraded: true,
      reason: 'index_partial',
      link_sha: 'abc123',
    });
    expect(degraded).toMatchObject({
      degraded: true,
      reason: 'index_partial',
      link_sha: 'abc123',
    });

    for (const reason of ['flag_off', 'index_failed', 'index_partial', 'repo_too_large', 'no_data']) {
      expect(BlastRadius.safeParse({ ...base, degraded: true, reason }).success).toBe(true);
    }

    // A plain map without the new fields still parses.
    expect(BlastRadius.safeParse(base).success).toBe(true);

    // An unknown reason is rejected.
    expect(BlastRadius.safeParse({ ...base, degraded: true, reason: 'stale' }).success).toBe(false);
  });

  it('Intent / BlastRadius / Risks / PrHistory', () => {
    expect(() =>
      Intent.parse({ intent: 'x', in_scope: ['a'], out_of_scope: ['b'] }),
    ).not.toThrow();
    expect(() =>
      BlastRadius.parse({
        changed_symbols: [{ name: 'rateLimit', file: 'a.ts', kind: 'function' }],
        downstream: [
          {
            symbol: 'rateLimit',
            callers: [{ name: 'publicRouter', file: 'b.ts', line: 23 }],
            endpoints_affected: ['GET /x'],
            crons_affected: ['c'],
          },
        ],
        summary: 's',
      }),
    ).not.toThrow();
    expect(() =>
      Risks.parse({
        risks: [{ kind: 'security', title: 't', explanation: 'e', severity: 'high', file_refs: [] }],
      }),
    ).not.toThrow();
    expect(() =>
      PrHistory.parse({
        history: [
          {
            pr_number: 401,
            title: 't',
            merged_at: '2026-03-18',
            author: 'a',
            files_overlap: [],
            notes: 'n',
          },
        ],
      }),
    ).not.toThrow();
  });

  it('SmartDiff (data.jsx DIFF)', () => {
    const d = SmartDiff.parse({
      groups: [
        {
          role: 'core',
          files: [{ path: 'a.ts', additions: 84, deletions: 0, finding_lines: [28, 52] }],
        },
      ],
      split_suggestion: { too_big: false, total_lines: 285, proposed_splits: [] },
    });
    expect(d.groups[0]!.role).toBe('core');
  });

  it('Conformance / MemoryItem', () => {
    expect(() =>
      Conformance.parse({
        spec_id: 's1',
        spec_title: 'Spec',
        items: [{ requirement: 'r', status: 'implemented' }],
        completeness_pct: 80,
      }),
    ).not.toThrow();
    expect(() =>
      MemoryItem.parse({
        content: 'c',
        scope: 'team',
        kind: 'decision',
        confidence: 0.92,
        sources: [{ pr: 401, context: 'ctx' }],
      }),
    ).not.toThrow();
  });

  it('RunTrace (data2.jsx TRACE single-document)', () => {
    const trace = RunTrace.parse({
      config: { agent: 'Security Reviewer', version: 'v7', model: 'gpt-4.1', pr: 482, source: 'local' },
      stats: { duration_ms: 8200, tokens_in: 14820, tokens_out: 1240, findings: 3, grounding: '3/3 passed' },
      prompt_assembly: { system: 's', user: 'u' },
      tool_calls: [{ tool: 'read_file', args: "'src/config.ts'", meta: '1,240 bytes', ms: 120 }],
      raw_output: '{}',
      memory_pulled: [{ pr: 288, text: 'verified via stripe-signature' }],
      specs_read: ['specs/security-baseline.md'],
      log: [{ t: '00.00', kind: 'info', msg: 'started' }],
    });
    expect(trace.tool_calls).toHaveLength(1);
  });

  describe('project context records (AC-37)', () => {
    const base = {
      config: { agent: 'Security Reviewer', model: 'gpt-4.1' },
      stats: { duration_ms: 10, tokens_in: 1, tokens_out: 1, findings: 0, grounding: '0/0 passed' },
      prompt_assembly: { system: 's', specs: '## Project context\n…', user: 'u' },
      tool_calls: [],
      raw_output: '{}',
      memory_pulled: [],
      specs_read: ['docs/architecture.md'],
      log: [],
    };
    const projectContext = {
      limit_tokens: 16000,
      total_tokens: 120,
      documents: [
        {
          path: 'docs/architecture.md',
          origin: 'agent',
          status: 'read',
          version: 'head',
          tokens: 120,
          text: '<untrusted label="docs/architecture.md">\nrule\n</untrusted>',
        },
        {
          path: 'specs/api.md',
          origin: { skill_id: 'skill-1', skill_name: 'API rules' },
          status: 'over_limit',
          version: 'working_copy',
          tokens: 20000,
          text: null,
        },
        { path: 'docs/gone.md', origin: 'agent', status: 'missing', version: null, tokens: null, text: null },
        { path: 'docs/bin.md', origin: 'agent', status: 'unreadable', version: 'head', tokens: null, text: null },
      ],
    };

    it('keeps parsing a trace saved without per-document records', () => {
      const trace = RunTrace.parse(base);
      expect(trace.specs_read).toEqual(['docs/architecture.md']);
      expect(trace.prompt_assembly.specs).toBe('## Project context\n…');
      expect(trace.project_context).toBeUndefined();
    });

    it('parses per-document records with origin, status, version, tokens and text', () => {
      const trace = RunTrace.parse({ ...base, project_context: projectContext });
      expect(trace.project_context).toEqual(projectContext);
    });

    it('rejects an unknown document status or version', () => {
      const [first] = projectContext.documents;
      for (const document of [{ ...first, status: 'skipped' }, { ...first, version: 'base' }]) {
        const result = RunTrace.safeParse({ ...base, project_context: { ...projectContext, documents: [document] } });
        expect(result.success).toBe(false);
      }
    });
  });

  describe('removed findings (AC-66, AC-77)', () => {
    const base = {
      config: { agent: 'Security Reviewer', model: 'gpt-4.1' },
      stats: { duration_ms: 10, tokens_in: 1, tokens_out: 1, findings: 1, grounding: '1/2 passed' },
      prompt_assembly: { system: 's', user: 'u' },
      tool_calls: [],
      raw_output: '',
      memory_pulled: [],
      specs_read: [],
      log: [],
    };
    const removed = [
      {
        filter: 'grounding', file: 'src/config.ts', start_line: 999, end_line: 999, title: 'Phantom line',
        severity: 'WARNING', reason: "lines 999-999 do not intersect any diff hunk in 'src/config.ts'",
      },
      {
        filter: 'out_of_scope', file: 'src/other.ts', start_line: 3, end_line: 4, title: 'Unrelated style',
        severity: 'SUGGESTION', reason: "Outside the PR Intent's scope",
      },
      {
        filter: 'repeated_critical', file: 'src/config.ts', start_line: 11, end_line: 11, title: 'Key again',
        severity: 'CRITICAL', reason: 'Repeats the critical finding "Hardcoded key"',
      },
    ];

    it('keeps parsing a trace saved without the removed list', () => {
      const trace = RunTrace.parse(base);
      // An old trace parses, keeps its grounding summary and has no removed list.
      expect(trace.stats.grounding).toBe('1/2 passed');
      expect(trace.removed_findings).toBeUndefined();
    });

    it('parses removed findings with filter, location, title, severity and reason', () => {
      const trace = RunTrace.parse({ ...base, removed_findings: removed });
      // Every removed finding is read back unchanged.
      expect(trace.removed_findings).toEqual(removed);
    });

    it('rejects an unknown filter or severity', () => {
      const [first] = removed;
      for (const entry of [{ ...first, filter: 'dedupe' }, { ...first, severity: 'INFO' }]) {
        // Only the three filters and the finding severities are valid.
        expect(RunTrace.safeParse({ ...base, removed_findings: [entry] }).success).toBe(false);
      }
    });
  });
});

describe('platform DTOs', () => {
  it('Settings defaults + passthrough', () => {
    const s = Settings.parse({ extra_key: 'x' });
    expect(s.theme).toBe('dark');
    expect((s as Record<string, unknown>).extra_key).toBe('x');
  });

  it('Repo + PrDetail', () => {
    expect(() =>
      Repo.parse({
        id: 'r1',
        workspace_id: 'w1',
        owner: 'acme',
        name: 'payments-api',
        full_name: 'acme/payments-api',
        default_branch: 'main',
        clone_path: null,
        last_polled_at: null,
        created_by: null,
      }),
    ).not.toThrow();
    expect(() =>
      PrDetail.parse({
        number: 482,
        title: 't',
        author: 'a',
        branch: 'b',
        base: 'main',
        head_sha: 'sha',
        additions: 1,
        deletions: 0,
        files_count: 1,
        status: 'open',
        files: [],
        commits: [],
      }),
    ).not.toThrow();
  });
});

describe('project context API contracts', () => {
  const repoId = '6f1c1d4e-8a2b-4c3d-9e0f-112233445566';
  const document = {
    path: 'server/docs/api.md',
    name: 'api.md',
    folder: 'server/docs',
    type: 'docs',
    bytes: 512,
    tokens: 128,
    used_by: 2,
  };

  it('parses both document list shapes', () => {
    expect(ProjectContextList.parse({ status: 'not_cloned', pattern: '**/INSIGHTS.md', limit_tokens: 16000 }))
      .toEqual({ status: 'not_cloned', pattern: '**/INSIGHTS.md', limit_tokens: 16000 });
    const ready = {
      status: 'ready',
      pattern: '**/INSIGHTS.md',
      limit_tokens: 16000,
      scanned_at: '2026-12-06T10:00:00.000Z',
      files: 2,
      tokens_total: 128,
      documents: [document, { ...document, path: 'notes.md', name: 'notes.md', folder: '', type: null, tokens: null }],
    };
    expect(ProjectContextList.parse(ready)).toEqual(ready);
    expect(ProjectContextList.safeParse({ ...ready, documents: [{ ...document, type: 'adr' }] }).success).toBe(false);
  });

  it('parses a document preview without readable content', () => {
    expect(ProjectContextFile.parse({ path: 'docs/a.md', content: null, tokens: null }))
      .toEqual({ path: 'docs/a.md', content: null, tokens: null });
  });

  it('parses agent attachments with inherited rows', () => {
    const body = {
      attachments: [{ repo_id: repoId, path: 'docs/a.md' }],
      inherited: [{ repo_id: repoId, path: 'specs/b.md', skill_id: repoId, skill_name: 'API rules' }],
    };
    expect(AgentContextAttachments.parse(body)).toEqual(body);
  });

  it('rejects attachments with a bad repository id, path or count', () => {
    const invalid = [
      [{ repo_id: 'not-a-uuid', path: 'docs/a.md' }],
      [{ repo_id: repoId, path: '' }],
      [{ repo_id: repoId, path: 'docs/\0a.md' }],
      [{ repo_id: repoId, path: `docs/${'a'.repeat(1021)}` }],
      Array.from({ length: 501 }, (_, i) => ({ repo_id: repoId, path: `docs/${i}.md` })),
    ];
    for (const attachments of invalid) {
      expect(ContextAttachments.safeParse({ attachments }).success).toBe(false);
    }
    expect(ContextAttachments.safeParse({ attachments: [{ repo_id: repoId, path: `docs/${'a'.repeat(1019)}` }] }).success)
      .toBe(true);
  });
});

describe('Onboarding tour wire contract', () => {
  const tour = () => ({
    commit_sha: 'a'.repeat(40),
    files_indexed: 120,
    generated_at: '2026-12-07T10:00:00.000Z',
    model: 'gpt-4o-mini',
    tokens_in: 12000,
    tokens_out: 900,
    cost_usd: 0.0123,
    architecture: { summary_md: '# Overview', diagram: 'flowchart LR\n  A --> B' },
    critical_paths: [{ path: 'src/server.ts', importers: 7, reason: 'Boots the API' }],
    run_steps: [{ folder: '', command: 'pnpm install', note: null, source_path: 'package.json' }],
    reading_path: [{ path: 'src/server.ts', reason: null }],
    first_tasks: [{ path: 'src/a.ts', line: 12, marker: 'TODO', text: 'TODO: tidy up' }],
  });
  const state = (over: Record<string, unknown> = {}) => ({
    availability: { can_generate: true, reason: null },
    generation: { status: 'idle', error: null },
    out_of_date: false,
    tour: tour(),
    ...over,
  });

  it('parses a full OnboardingTour', () => {
    expect(OnboardingTour).toBeDefined();
    expect(OnboardingTour.safeParse(tour()).success).toBe(true);
  });

  it('parses an unknown cost (cost_usd null)', () => {
    expect(OnboardingTour.safeParse({ ...tour(), cost_usd: null }).success).toBe(true);
  });

  it('parses the root folder as an empty string', () => {
    const t = tour();
    t.run_steps[0]!.folder = '';
    expect(OnboardingTour.safeParse(t).success).toBe(true);
  });

  it('rejects a lower-case marker', () => {
    const t = tour();
    (t.first_tasks[0] as { marker: string }).marker = 'todo';
    expect(OnboardingTour.safeParse(t).success).toBe(false);
  });

  it('rejects a sixth critical path', () => {
    const t = tour();
    t.critical_paths = Array.from({ length: 6 }, (_, i) => ({
      path: `src/f${i}.ts`,
      importers: i,
      reason: null,
    }));
    expect(OnboardingTour.safeParse(t).success).toBe(false);
  });

  it('parses a page state with no tour and an unavailable reason', () => {
    const s = state({
      availability: { can_generate: false, reason: 'repo_intel_off' },
      tour: null,
    });
    expect(OnboardingTourState.safeParse(s).success).toBe(true);
  });

  it('rejects an unknown availability reason', () => {
    const s = state({ availability: { can_generate: false, reason: 'nope' } });
    expect(OnboardingTourState.safeParse(s).success).toBe(false);
  });

  it('parses a failed generation with an error code and the accepted response', () => {
    const generation = {
      status: 'failed',
      error: { code: 'missing_api_key', message: 'Add an API key in Settings.' },
    };
    expect(OnboardingTourState.safeParse(state({ generation })).success).toBe(true);
    expect(OnboardingGenerateAccepted.safeParse({ generation }).success).toBe(true);
    expect(
      OnboardingGenerateAccepted.safeParse({
        generation: { status: 'running', error: null },
      }).success,
    ).toBe(true);
    expect(
      OnboardingGenerateAccepted.safeParse({
        generation: { status: 'failed', error: { code: 'bogus', message: 'x' } },
      }).success,
    ).toBe(false);
  });
});

describe('PR Brief wire contract (AC-49)', () => {
  const brief = () => ({
    summary: 'Adds a token bucket rate limiter in front of the public router.',
    risks: {
      risks: [
        {
          kind: 'security',
          title: 'Limiter keyed by a spoofable header',
          explanation: 'The key comes from X-Forwarded-For.',
          severity: 'high',
          file_refs: ['src/middleware/rateLimit.ts', 'src/api/public/router.ts'],
        },
      ],
    },
    review_focus: [
      { file: 'src/middleware/rateLimit.ts', line: 28, reason: 'Where the key is built' },
    ],
    intent: { intent: 'Rate limit the public API', in_scope: ['limiter'], out_of_scope: [] },
    blast: { changed_symbols: [], downstream: [], summary: '0 symbols', degraded: true, reason: 'no_data' },
    history: { history: [] },
    inputs: {
      used: [
        { input: 'diff_stats', cut: false },
        { input: 'document:docs/a.md', cut: true },
      ],
      missing: [
        { input: 'intent', reason: 'not_generated' },
        { input: 'blast_radius', reason: 'degraded:no_data' },
        { input: 'linked_issue', reason: 'none' },
        { input: 'documents', reason: 'none' },
        { input: 'findings', reason: 'over_budget' },
        { input: 'document:docs/b.md', reason: 'unavailable' },
      ],
    },
    head_sha: 'a1b2c3d4e5f6',
    generated_at: '2026-12-08T10:00:00.000Z',
    model: 'gpt-4o-mini',
    tokens_in: 8200,
    tokens_out: 1300,
    cost_usd: 0.014,
  });

  it('parses a full PrBrief', () => {
    expect(PrBrief.safeParse(brief()).success).toBe(true);
  });

  it('parses a brief without an Intent or blast radius snapshot (null)', () => {
    expect(PrBrief.safeParse({ ...brief(), intent: null, blast: null }).success).toBe(true);
  });

  it('rejects a brief without summary or review_focus', () => {
    const { summary: _summary, ...noSummary } = brief();
    const { review_focus: _focus, ...noFocus } = brief();
    expect(PrBrief.safeParse(noSummary).success).toBe(false);
    expect(PrBrief.safeParse(noFocus).success).toBe(false);
  });

  it('rejects a Review focus item on line 0', () => {
    expect(ReviewFocusItem).toBeDefined();
    expect(ReviewFocusItem.safeParse({ file: 'a.ts', line: 1, reason: 'r' }).success).toBe(true);
    expect(ReviewFocusItem.safeParse({ file: 'a.ts', line: 0, reason: 'r' }).success).toBe(false);
    const b = brief();
    b.review_focus[0]!.line = 0;
    expect(PrBrief.safeParse(b).success).toBe(false);
  });

  it('parses an unknown cost (cost_usd null)', () => {
    expect(PrBrief.safeParse({ ...brief(), cost_usd: null }).success).toBe(true);
  });

  it('accepts document:<path> inputs and degraded:<blast reason> reasons, rejects unknown ones', () => {
    expect(BriefInputs).toBeDefined();
    const inputs = (missing: { input: string; reason: string }[]) => ({ used: [], missing });
    expect(BriefInputs.safeParse(inputs([{ input: 'document:docs/a.md', reason: 'unavailable' }])).success).toBe(true);
    expect(BriefInputs.safeParse(inputs([{ input: 'blast_radius', reason: 'degraded:no_data' }])).success).toBe(true);
    expect(BriefInputs.safeParse(inputs([{ input: 'blast_radius', reason: 'degraded:unknown' }])).success).toBe(false);
    expect(BriefInputs.safeParse(inputs([{ input: 'document:', reason: 'unavailable' }])).success).toBe(false);
    expect(BriefInputs.safeParse(inputs([{ input: 'pr_history', reason: 'none' }])).success).toBe(false);
    expect(BriefInputs.safeParse(inputs([{ input: 'intent', reason: 'stale' }])).success).toBe(false);
  });

  it('parses a PrBriefState with no brief and with a brief', () => {
    expect(PrBriefState).toBeDefined();
    expect(PrBriefState.safeParse({ brief: null, out_of_date: false, generating: false }).success).toBe(true);
    expect(PrBriefState.safeParse({ brief: brief(), out_of_date: true, generating: true }).success).toBe(true);
    expect(PrBriefState.safeParse({ brief: null, out_of_date: false }).success).toBe(false);
  });

  it('lists the brief error codes', () => {
    expect(BriefErrorCode).toBeDefined();
    for (const code of ['missing_api_key', 'provider_error', 'timeout', 'invalid_output', 'internal', 'already_generating']) {
      expect(BriefErrorCode.safeParse(code).success).toBe(true);
    }
    expect(BriefErrorCode.safeParse('checkout_unavailable').success).toBe(false);
  });
});

describe('multi-run contracts (SPEC-2026-12-17-multi-agent-review, Module interactions)', () => {
  const finding = (overrides: Record<string, unknown> = {}) => ({
    id: 'f1',
    severity: 'WARNING',
    category: 'bug',
    title: 'Retry-After header omitted on 429',
    file: 'src/limit.ts',
    start_line: 10,
    end_line: 12,
    rationale: 'The client cannot back off.',
    suggestion: null,
    confidence: 0.8,
    kind: 'finding',
    trifecta_components: null,
    evidence: null,
    review_id: 'r1',
    accepted_at: null,
    dismissed_at: null,
    agent_id: 'a1',
    run_id: 'run1',
    ...overrides,
  });
  const column = (overrides: Record<string, unknown> = {}) => ({
    run_id: 'run1',
    agent_id: 'a1',
    agent_name: 'Security',
    provider: 'openai',
    model: 'gpt-4.1',
    status: 'done',
    verdict: 'request_changes',
    score: 61,
    summary: 'One issue.',
    duration_ms: 1200,
    tokens_in: 100,
    tokens_out: 50,
    cost_usd: 0.001,
    cost_source: 'reported',
    error: null,
    findings: [finding()],
    ...overrides,
  });
  const read = () => ({
    id: 'm1',
    pr_id: 'p1',
    pr_number: 482,
    pr_title: 'Add rate limiting',
    ran_at: '2026-12-17T10:00:00.000Z',
    in_progress: false,
    agent_count: 2,
    totals: { wall_time_ms: 5000, tokens_in: 100, tokens_out: 50, cost_usd: 0.001, cost_partial: false },
    columns: [
      column(),
      column({ run_id: 'run2', agent_id: null, agent_name: 'Deleted agent', status: 'failed', verdict: null, score: null,
        summary: null, tokens_in: null, tokens_out: null, cost_usd: null, cost_source: null,
        error: 'Insufficient provider credit (HTTP 402)', findings: [] }),
    ],
    clusters: [{
      key: 'f1',
      file: 'src/limit.ts',
      start_line: 10,
      end_line: 12,
      severity: 'WARNING',
      title: 'Retry-After header omitted on 429',
      findings: [finding()],
      takes: [
        { run_id: 'run1', agent_id: 'a1', agent_name: 'Security', take: 'WARNING' },
        { run_id: 'run2', agent_id: null, agent_name: 'Deleted agent', take: 'failed' },
      ],
      conflict: false,
    }],
  });

  it('replaces the unused multi-agent contracts with the multi-run ones', () => {
    // The barrel exports every multi-run contract of the spec.
    for (const name of ['MultiRunLaunchRequest', 'MultiRunLaunchResponse', 'MultiRunRead', 'MultiRunColumn', 'MultiRunCluster', 'MultiRunTake', 'MultiRunLatest']) {
      expect(shared).toHaveProperty(name);
    }
    // The old, unused multi-agent contracts are gone.
    for (const name of ['MultiAgentRun', 'AgentColumn', 'AgentColumnFinding', 'Conflict', 'ConflictTake']) {
      expect(shared).not.toHaveProperty(name);
    }
  });

  it('parses a launch request with at least one agent id and rejects a missing or empty list', () => {
    // A request names one or more agents.
    expect(MultiRunLaunchRequest.safeParse({ agent_ids: ['a1'] }).success).toBe(true);
    // A missing list and an empty list are not a launch request (AC-3).
    expect(MultiRunLaunchRequest.safeParse({}).success).toBe(false);
    expect(MultiRunLaunchRequest.safeParse({ agent_ids: [] }).success).toBe(false);
  });

  it('accepts at most 50 agent ids in a launch request', () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `agent-${i}`);
    // The limit itself is accepted.
    expect(MultiRunLaunchRequest.safeParse({ agent_ids: ids(50) }).success).toBe(true);
    // One more is not a launch request, so the lookup never gets a huge IN list.
    expect(MultiRunLaunchRequest.safeParse({ agent_ids: ids(51) }).success).toBe(false);
  });

  it('parses a launch response whose runs are queued or running only', () => {
    const response = (status: string) => ({ id: 'm1', pr_id: 'p1', runs: [{ run_id: 'run1', agent_id: 'a1', agent_name: 'Security', status }] });
    // A run starts queued or running.
    expect(MultiRunLaunchResponse.safeParse(response('queued')).success).toBe(true);
    expect(MultiRunLaunchResponse.safeParse(response('running')).success).toBe(true);
    // No run has ended when the launch answers (AC-1).
    expect(MultiRunLaunchResponse.safeParse(response('done')).success).toBe(false);
  });

  it('parses a results read with columns, clusters with takes, and totals, keeping each finding author', () => {
    const parsed = MultiRunRead.parse(read());
    // Every original finding keeps its agent and agent run.
    expect(parsed.clusters[0]!.findings[0]).toMatchObject({ agent_id: 'a1', run_id: 'run1', review_id: 'r1' });
    // A deleted agent's column has no agent id, and a failed column carries its failure reason.
    expect(parsed.columns[1]).toMatchObject({ agent_id: null, error: 'Insufficient provider credit (HTTP 402)' });
  });

  it('parses an in-progress read with no wall time and an unknown cost', () => {
    const inProgress = { ...read(), in_progress: true, totals: { wall_time_ms: null, tokens_in: 0, tokens_out: 0, cost_usd: null, cost_partial: false } };
    // While runs are queued or running there is no wall time yet (AC-21).
    expect(MultiRunRead.safeParse(inProgress).success).toBe(true);
    // A queued column has no result yet.
    expect(MultiRunRead.safeParse({ ...read(), columns: [column({ status: 'queued', verdict: null, findings: [] })] }).success).toBe(true);
  });

  it('accepts a severity, did_not_flag, failed or pending as a take and nothing else', () => {
    const take = (value: string) => ({ run_id: 'run1', agent_id: 'a1', agent_name: 'Security', take: value });
    // The takes of AC-27.
    for (const value of ['CRITICAL', 'WARNING', 'SUGGESTION', 'did_not_flag', 'failed', 'pending']) {
      expect(MultiRunTake.safeParse(take(value)).success).toBe(true);
    }
    // The old "ignored" take is not a take.
    expect(MultiRunTake.safeParse(take('ignored')).success).toBe(false);
  });

  it('parses the latest multi-run of a pull request as its id', () => {
    // The latest read answers only the id (AC-22).
    expect(MultiRunLatest.parse({ id: 'm1' })).toEqual({ id: 'm1' });
  });
});
