const server = 'server/src/';
const engine = 'reviewer-core/src/';
const modules = server + 'modules/[^/]+/';

const directories = (prefix, names) => names.map((name) => prefix + name + '/');
const files = (prefix, names) => names.map((name) => prefix + name + '\\.[cm]?[jt]sx?$');
const pattern = (paths) => '^(?:' + paths.join('|') + ')';

const source = pattern([server, engine]);
const shared = server + 'vendor/shared/';
const sharedPort = files(shared, ['adapters']);
const domain = [
  ...directories(modules, ['domain']),
  ...directories(engine, ['domain']),
  ...files(modules, ['constants']),
  ...files(server + 'modules/', ['pulls/status', 'repo-intel/types']),
  ...files(engine, ['grounding', 'prompt', 'review/reduce']),
];
const application = [
  ...directories(modules, ['application']),
  ...directories(engine, ['application', 'review']),
  ...files(modules, ['service']),
  ...files(server + 'modules/', [
    'repo-intel/pipeline/(?:full|incremental|repo-map)',
    'reviews/(?:findings|run-executor)',
  ]),
];
const http = [
  ...directories(modules, ['http']),
  ...directories(server + 'modules/', ['_shared']),
  ...files(modules, ['routes']),
  ...files(server + 'platform/', ['errors', 'local-only']),
];
const infrastructure = [
  ...directories(modules, ['infrastructure', 'repository']),
  ...directories(server, ['adapters', 'db']),
  ...directories(engine, ['infrastructure', 'llm', 'output']),
  ...files(engine, ['index']),
  ...files(modules, ['repository']),
  ...files(server + 'modules/', [
    '(?:agents|repos|reviews|settings)/helpers',
    'pulls/review-costs',
    'repo-intel/pipeline/(?:rank|walk)',
    'reviews/diff-loader',
    'settings/feature-models',
  ]),
  ...files(server + 'platform/', [
    'contained-read', 'grounding', 'jobs', 'model-router', 'price-book', 'prompt',
    'prompts', 'resilience', 'run-logger', 'sse', 'structured', 'trace-builder',
  ]),
];
const composition = [
  ...files(server, ['app', 'server', 'modules/index', 'platform/config', 'platform/container']),
  ...files(modules, ['composition', 'index']),
  ...files(engine, ['composition']),
];

const core = [...domain, ...application, ...sharedPort];
export const classifiedSource = new RegExp(pattern([...core, shared, ...http, ...infrastructure, ...composition]));
const installed = '(?:(?:server|reviewer-core)/)?node_modules/';
const zod = installed + 'zod/';
const fastify = installed + '(?:fastify|fastify-sse-v2|fastify-type-provider-zod|@fastify/[^/]+)/';

const inward = (name, from, allowed, except) => ({
  name,
  severity: 'error',
  from: { path: pattern(from), ...(except && { pathNot: pattern(except) }) },
  to: { pathNot: pattern(allowed) },
});
const localImports = (name, from, to) => ({
  name,
  severity: 'error',
  from: { path: from },
  to,
});

export const rules = {
  forbidden: [
    inward('domain-dependencies', domain, domain),
    inward('application-dependencies', application, core, domain),
    inward('http-dependencies', http, [...core, shared, ...http, zod, fastify]),
    inward('shared-contract-dependencies', [shared], [shared, zod]),
    localImports('infrastructure-avoids-http-and-composition', pattern(infrastructure), {
      path: pattern([...http, ...composition]),
    }),
    localImports('reviewer-core-depends-on-shared-contracts-only', '^' + engine, {
      path: '^' + server,
      pathNot: '^' + shared,
    }),
    localImports('no-unresolved-imports', source, { couldNotResolve: true }),
    localImports('no-circular-dependencies', source, { circular: true }),
  ],
};
