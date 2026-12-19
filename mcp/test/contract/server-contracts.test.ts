import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { beforeAll, describe, expect, it } from 'vitest';
import * as zod4 from 'zod';
import { z as zod3 } from 'zod3';
import * as mcp from '../../src/api/schemas.js';
import type { RunStatus } from '../../src/application/ports.js';
import { apiAgents } from '../fixtures/agents.js';
import * as f from '../fixtures/reads.js';

/*
 * Contract drift: the server's response contracts against the schemas this
 * package reads them with. A fixture must satisfy the server contract, and what
 * the contract lets through (it strips unknown fields) must still hold all that
 * the MCP schema reads.
 *
 * Only server/src/vendor/shared/contracts is imported. Importing any other server
 * code is not allowed: the app marks active runs as failed when it starts.
 */
const CONTRACTS = fileURLToPath(new URL('../../../server/src/vendor/shared/contracts/', import.meta.url));

// A computed path keeps the server sources out of this package's type check, which
// would otherwise need server/node_modules. vitest.config.ts maps their `zod`.
const load = (file: 'platform' | 'knowledge' | 'findings' | 'review-api' | 'trace' | 'brief'): Promise<Record<string, any>> =>
  import(/* @vite-ignore */ `${CONTRACTS}${file}.ts`);

interface Route {
  readonly route: string;
  readonly contract: () => any;
  readonly schema: zod4.ZodType;
  readonly fixture: unknown;
}

const AGENT_ID = apiAgents[0]!.id;
const startedReview = {
  pr_id: f.PULL_ID,
  runs: [{ run_id: f.RUN_ID, agent_id: AGENT_ID, agent_name: 'Security Reviewer' }],
  reviews: [],
};

let platform: Record<string, any>;
let knowledge: Record<string, any>;
let findings: Record<string, any>;
let reviewApi: Record<string, any>;
let trace: Record<string, any>;
let brief: Record<string, any>;
beforeAll(async () => {
  [platform, knowledge, findings, reviewApi, trace, brief] = await Promise.all([
    load('platform'), load('knowledge'), load('findings'), load('review-api'), load('trace'), load('brief'),
  ]);
});

const ROUTES: Route[] = [
  { route: 'GET /agents', contract: () => zod3.array(knowledge.AgentListItem), schema: mcp.agentListSchema, fixture: apiAgents },
  { route: 'GET /repos', contract: () => zod3.array(platform.Repo), schema: mcp.repoListSchema, fixture: f.apiRepos },
  { route: 'GET /repos/:id/pulls', contract: () => zod3.array(platform.PrMeta), schema: mcp.pullListSchema, fixture: f.apiPulls },
  { route: 'GET /pulls/:id', contract: () => platform.PrDetail, schema: mcp.pullDetailSchema, fixture: f.apiPullDetail },
  { route: 'GET /pulls/:id/runs', contract: () => zod3.array(trace.RunSummary), schema: mcp.runListSchema, fixture: f.apiRuns },
  { route: 'POST /pulls/:id/review', contract: () => reviewApi.ReviewRunResponse, schema: mcp.startedReviewSchema, fixture: startedReview },
  {
    route: 'GET /pulls/:id/reviews',
    contract: () => zod3.array(reviewApi.ReviewRecord),
    schema: mcp.reviewListSchema,
    fixture: [f.apiReview, f.apiSeedReview],
  },
  {
    route: 'GET /repos/:id/conventions',
    contract: () => zod3.array(knowledge.ConventionCandidate),
    schema: mcp.conventionListSchema,
    fixture: f.apiConventions,
  },
  // The fixture carries the three optional fields, so a contract that stops letting one through is drift.
  { route: 'GET /pulls/:id/blast', contract: () => brief.BlastRadius, schema: mcp.blastRadiusSchema, fixture: f.apiBlastRadiusAllFields },
];

/** Empty when the response still carries everything the MCP schema reads. */
function drift({ schema, fixture }: Route, contract: any): string[] {
  const server = contract.safeParse(fixture);
  if (!server.success) {
    return server.error.issues.map((i: any) => `the server contract rejects the fixture at ${i.path.join('.')}`);
  }
  const through = schema.safeParse(server.data);
  if (!through.success) return through.error.issues.map((i) => `MCP misses ${i.path.join('.')} after the contract`);
  const direct = schema.safeParse(fixture);
  if (!direct.success) return ['MCP rejects the fixture'];
  // An optional field the contract no longer lets through parses, but is gone.
  return isDeepStrictEqual(through.data, direct.data) ? [] : ['the contract drops a value that MCP reads'];
}

/** Every field path an MCP schema reads. Arrays and wrappers add no step. */
function consumed(schema: any, prefix: string[] = []): string[][] {
  const def = schema._zod.def;
  switch (def.type) {
    case 'array':
      return consumed(def.element, prefix);
    case 'tuple':
      return consumed(def.items[0], prefix);
    case 'nullable':
    case 'optional':
      return consumed(def.innerType, prefix);
    case 'object':
      return Object.entries(def.shape).flatMap(([key, child]) => [
        [...prefix, key],
        ...consumed(child, [...prefix, key]),
      ]);
    default:
      return [];
  }
}

/** A copy of a server contract with one field changed, for the self-checks. */
function changed(contract: any, path: string[], change: (shape: Record<string, any>, key: string) => void): any {
  if (contract instanceof zod3.ZodArray) return zod3.array(changed(contract.element, path, change));
  if (contract instanceof zod3.ZodOptional) return changed(contract.unwrap(), path, change).optional();
  if (contract instanceof zod3.ZodNullable) return changed(contract.unwrap(), path, change).nullable();
  expect(contract, `no object at ${path.join('.')}`).toBeInstanceOf(zod3.ZodObject);
  const [key, ...rest] = path as [string, ...string[]];
  const shape = { ...(contract as any).shape };
  expect(Object.keys(shape), `the contract has no ${key}`).toContain(key);
  if (rest.length > 0) shape[key] = changed(shape[key], rest, change);
  else change(shape, key);
  return zod3.object(shape);
}

const removed = (contract: any, path: string) => changed(contract, path.split('.'), (shape, key) => delete shape[key]);
const renamed = (contract: any, path: string) =>
  changed(contract, path.split('.'), (shape, key) => {
    shape[`${key}_renamed`] = shape[key];
    delete shape[key];
  });

describe('which zod is used', () => {
  it('builds the server contracts with the zod3 of this package', () => {
    // Identity, not a version: server/node_modules, where present, has the same version.
    expect(platform.Repo).toBeInstanceOf(zod3.ZodObject);
    expect(knowledge.AgentListItem).toBeInstanceOf(zod3.ZodObject);
    expect(findings.Severity).toBeInstanceOf(zod3.ZodEnum);
    expect(reviewApi.ReviewRecord).toBeInstanceOf(zod3.ZodObject);
    expect(trace.RunSummary).toBeInstanceOf(zod3.ZodObject);
    expect(brief.BlastRadius).toBeInstanceOf(zod3.ZodObject);
  });

  it('leaves the MCP schemas on Zod 4', () => {
    expect(mcp.agentListSchema).toBeInstanceOf(zod4.ZodArray);
    expect(mcp.pullDetailSchema).toBeInstanceOf(zod4.ZodObject);
    expect(mcp.agentListSchema).not.toBeInstanceOf(zod3.ZodArray);
    expect(typeof zod4.guid).toBe('function');
  });
});

describe.each(ROUTES)('$route', (route) => {
  it('has a fixture that the server contract accepts and MCP can still read afterwards', () => {
    expect(drift(route, route.contract())).toEqual([]);
  });

  // The self-check: take away, or rename, each field MCP reads and the check must object.
  it('would notice any consumed field being removed from the contract', () => {
    const paths = consumed(route.schema).map((path) => path.join('.'));
    expect(paths.length).toBeGreaterThan(0);
    const unnoticed = paths.filter((path) => drift(route, removed(route.contract(), path)).length === 0);
    expect(unnoticed).toEqual([]);
  });

  it('would notice any consumed field being renamed in the contract', () => {
    const paths = consumed(route.schema).map((path) => path.join('.'));
    const unnoticed = paths.filter((path) => drift(route, renamed(route.contract(), path)).length === 0);
    expect(unnoticed).toEqual([]);
  });
});

const routeFor = (name: string) => ROUTES.find((r) => r.route === name)!;

describe('fields the tools depend on most', () => {
  it.each([
    ['GET /agents', 'enabled'],
    ['GET /agents', 'stats_7d'],
    ['GET /agents', 'stats_7d.avg_cost_usd'],
    ['GET /pulls/:id', 'commits'],
    ['GET /pulls/:id', 'commits.sha'],
    ['GET /pulls/:id', 'commits.committed_at'],
    ['GET /pulls/:id/blast', 'degraded'],
    ['GET /pulls/:id/blast', 'reason'],
    ['GET /pulls/:id/blast', 'link_sha'],
  ])('%s reads %s, and its removal is drift', (name, path) => {
    const route = routeFor(name);
    expect(consumed(route.schema).map((p) => p.join('.'))).toContain(path);
    expect(drift(route, removed(route.contract(), path))).not.toEqual([]);
  });

  it('reports an optional field that is silently stripped', () => {
    const route = routeFor('GET /pulls/:id');
    expect(drift(route, removed(route.contract(), 'commits.committed_at'))).toEqual([
      'the contract drops a value that MCP reads',
    ]);
  });
});

/** The values of an enum, through `nullable`, in either Zod version. */
const values = (schema: any): string[] => {
  const inner = typeof schema.unwrap === 'function' ? schema.unwrap() : schema;
  expect(inner.options, 'not an enum').toBeInstanceOf(Array);
  return [...inner.options].sort();
};

const ENUMS: [string, () => unknown, () => unknown][] = [
  [
    'finding severity',
    () => reviewApi.ReviewRecord.shape.findings.element.shape.severity,
    () => mcp.reviewListSchema.element.shape.findings.element.shape.severity,
  ],
  ['review verdict', () => reviewApi.ReviewRecord.shape.verdict, () => mcp.reviewListSchema.element.shape.verdict],
  [
    'convention status',
    () => knowledge.ConventionCandidate.shape.status,
    () => mcp.conventionListSchema.element.shape.status,
  ],
  ['blast degraded reason', () => brief.BlastRadius.shape.reason, () => mcp.blastRadiusSchema.shape.reason],
  ['blast degraded reason (named enum)', () => brief.BlastDegradedReason, () => mcp.blastRadiusSchema.shape.reason],
];

/** The statuses this server tells apart. The type check fails when one is added. */
const KNOWN_RUN_STATUSES: Record<Exclude<RunStatus, 'unknown'>, true> = {
  running: true,
  done: true,
  failed: true,
  cancelled: true,
};

describe('enumerations', () => {
  it.each(ENUMS)('%s has the same values on both sides', (_name, server, ours) => {
    expect(values(server())).toEqual(values(ours()));
  });

  it('would notice a value added on the server', () => {
    const wider = zod3.enum(['BLOCKER', ...findings.Severity.options]);
    expect(values(wider)).not.toEqual(values(mcp.reviewListSchema.element.shape.findings.element.shape.severity));
  });

  // The adapter accepts any kind, but the tools pick out reviews with kind === 'review',
  // so a renamed value would hide every review without an error.
  const REVIEW_KINDS = ['review', 'summary'];

  it('review kind on the server is exactly summary and review', () => {
    expect(values(reviewApi.ReviewRecord.shape.kind)).toEqual(REVIEW_KINDS);
  });

  it.each([
    ['renamed', ['summary', 'agent_review']],
    ['added', ['summary', 'review', 'followup']],
    ['removed', ['summary']],
  ] as const)('would notice a review kind being %s', (_change, kinds) => {
    expect(values(zod3.enum([...kinds]))).not.toEqual(REVIEW_KINDS);
  });

  const rejected = (status: any) => Object.keys(KNOWN_RUN_STATUSES).filter((value) => !status.safeParse(value).success);

  it('the run status contract allows every status this server knows, and null', () => {
    expect(rejected(trace.RunSummary.shape.status)).toEqual([]);
    expect(trace.RunSummary.shape.status.safeParse(null).success).toBe(true);
  });

  it('the run status contract allows queued, which this server reads as running (AC-75)', () => {
    expect(trace.RunSummary.shape.status.safeParse('queued').success).toBe(true);
  });

  it('would notice a server spelling that no longer matches', () => {
    expect(rejected(zod3.enum(['running', 'done', 'failed', 'canceled']).nullable())).toEqual(['cancelled']);
  });
});
