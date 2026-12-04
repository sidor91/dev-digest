import { afterEach, describe, expect, it, vi } from 'vitest';
import { admit, environmentRefusal, requireKeyless, secretsRefusal } from '../api-smoke/guard.js';
import { endsAKeylessRunAsFailed, type PostAnswer, type Smoke } from '../api-smoke/scenarios.js';
import { FakeApi, type Scripted } from '../fake-api.js';

const STATUS_ROUTE = 'GET /settings/secrets-status';
const KEYLESS = { openai: false, anthropic: false, openrouter: false, github: false };
const PROVIDERS = Object.keys(KEYLESS) as (keyof typeof KEYLESS)[];

const fakes: FakeApi[] = [];
async function fake(routes: Record<string, Scripted> = {}): Promise<FakeApi> {
  const api = new FakeApi();
  for (const [route, scripted] of Object.entries(routes)) api.on(route, scripted);
  fakes.push(await api.start());
  return api;
}
afterEach(async () => {
  await Promise.all(fakes.splice(0).map((api) => api.close()));
});

const sent = (api: FakeApi): string[] => api.requests.map(({ method, path }) => `${method} ${path}`);

// Environments are passed as values. Nothing here changes process.env, and every
// URL is a fake on loopback, so no case can reach a real API.
describe('the environment of the API smoke suite', () => {
  it.each([
    ['unset', {}],
    ['empty', { GITHUB_ACTIONS: '' }],
    ['false', { GITHUB_ACTIONS: 'false' }],
    ['1', { GITHUB_ACTIONS: '1' }],
    ['unset while CI is true', { CI: 'true' }],
  ])('is refused with GITHUB_ACTIONS %s', (_name, env) => {
    expect(environmentRefusal(env)).toEqual(expect.stringContaining('GITHUB_ACTIONS'));
  });

  it('is accepted in GitHub Actions', () => {
    expect(environmentRefusal({ GITHUB_ACTIONS: 'true' })).toBeUndefined();
  });
});

describe('the secrets status', () => {
  it('is accepted only as four false values', () => {
    expect(secretsRefusal(KEYLESS)).toBeUndefined();
  });

  it.each(PROVIDERS)('is refused when %s is configured', (provider) => {
    expect(secretsRefusal({ ...KEYLESS, [provider]: true })).toEqual(expect.any(String));
  });

  it.each(PROVIDERS)('is refused without a value for %s', (provider) => {
    const { [provider]: _left, ...rest } = KEYLESS;
    expect(secretsRefusal(rest)).toEqual(expect.any(String));
  });

  it.each([
    ['null for a provider', { ...KEYLESS, openai: null }],
    ['the string "false"', { ...KEYLESS, openai: 'false' }],
    ['the number 0', { ...KEYLESS, openai: 0 }],
    ['an empty object', {}],
    ['an empty list', []],
    ['an error envelope', { error: { code: 'x', message: 'y' } }],
    ['null', null],
    ['nothing', undefined],
    ['a string', 'ok'],
  ])('is refused for %s', (_name, status) => {
    expect(secretsRefusal(status)).toEqual(expect.any(String));
  });
});

describe('asking the API for its secrets status', () => {
  it('asks once and passes an API without keys', async () => {
    const api = await fake({ [STATUS_ROUTE]: { json: KEYLESS } });
    await expect(requireKeyless(api.url)).resolves.toBeUndefined();
    expect(sent(api)).toEqual([STATUS_ROUTE]);
  });

  it.each([
    ['a configured key', { json: { ...KEYLESS, openrouter: true } }],
    ['an incomplete answer', { json: { openai: false } }],
    ['HTTP 500', { status: 500, json: KEYLESS }],
    ['HTTP 404', { status: 404, json: KEYLESS }],
    ['HTML', { body: '<html></html>', headers: { 'content-type': 'text/html' } }],
    ['broken JSON', { body: '{"openai":', headers: { 'content-type': 'application/json' } }],
  ] satisfies [string, Scripted][])('refuses %s', async (_name, scripted) => {
    const api = await fake({ [STATUS_ROUTE]: scripted });
    await expect(requireKeyless(api.url)).rejects.toThrow(/refus/i);
    expect(sent(api)).toEqual([STATUS_ROUTE]);
  });

  it('refuses an API that cannot be reached', async () => {
    const api = new FakeApi();
    await api.start();
    const { url } = api;
    await api.close();
    await expect(requireKeyless(url)).rejects.toThrow(/refus/i);
  });
});

describe('the gate of the suite', () => {
  it('refuses outside GitHub Actions before it sends anything', async () => {
    const api = await fake({ [STATUS_ROUTE]: { json: KEYLESS } });
    await expect(admit({ DEVDIGEST_API_URL: api.url })).rejects.toThrow(/refus.*GITHUB_ACTIONS|GITHUB_ACTIONS.*refus/is);
    expect(sent(api)).toEqual([]);
  });

  it('refuses an API with a key after asking only for the status', async () => {
    const api = await fake({ [STATUS_ROUTE]: { json: { ...KEYLESS, anthropic: true } } });
    await expect(admit({ GITHUB_ACTIONS: 'true', DEVDIGEST_API_URL: api.url })).rejects.toThrow(/refus/i);
    expect(sent(api)).toEqual([STATUS_ROUTE]);
  });

  it('gives the URL of an API without keys', async () => {
    const api = await fake({ [STATUS_ROUTE]: { json: KEYLESS } });
    await expect(admit({ GITHUB_ACTIONS: 'true', DEVDIGEST_API_URL: api.url })).resolves.toBe(api.url);
    expect(sent(api)).toEqual([STATUS_ROUTE]);
  });
});

describe('the scenario that starts a run', () => {
  const REPO_ID = '11111111-1111-4111-8111-111111111111';
  const PULL_ID = '22222222-2222-4222-8222-222222222222';
  const AGENT_ID = '33333333-3333-4333-8333-333333333333';
  const RUN_ID = '44444444-4444-4444-8444-444444444444';
  const RUN_FAILED =
    'The review run failed. Open DevDigest Studio for the details. Do not start it again automatically, because a new run costs money.';

  /** A stand-in for the connected server. No tool of it reaches any API. */
  async function standIn(status: typeof KEYLESS) {
    let started = false;
    const api = await fake({
      [STATUS_ROUTE]: { json: status },
      'GET /repos': { json: [{ id: REPO_ID, owner: 'acme', name: 'payments-api' }] },
      'GET /repos/:id/pulls': { json: [{ id: PULL_ID, number: 482 }] },
      'GET /pulls/:id/runs': {
        handler: (_req, res) => {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify(started ? [{ run_id: RUN_ID, agent_id: AGENT_ID, status: 'failed' }] : []));
        },
      },
    });
    const posts: PostAnswer[] = [];
    const callTool = vi.fn(async ({ name }: { name: string }) => {
      if (name === 'run_agent_on_pr') {
        started = true;
        posts.push({ status: 200, body: JSON.stringify({ runs: [{ run_id: RUN_ID }] }) });
        return { isError: true, content: [{ type: 'text', text: RUN_FAILED }] };
      }
      const payload = { agents: [{ id: AGENT_ID, name: 'Security Reviewer' }] };
      return { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload };
    });
    const smoke = { client: { callTool }, apiUrl: api.url, posts } as unknown as Smoke;
    const toolsCalled = (): string[] => callTool.mock.calls.map(([params]) => params.name);
    return { api, smoke, toolsCalled };
  }

  it('does not call run_agent_on_pr when the API has a key', async () => {
    const { api, smoke, toolsCalled } = await standIn({ ...KEYLESS, openrouter: true });
    const outcome = await endsAKeylessRunAsFailed(smoke).then(
      () => 'the scenario passed',
      (error: unknown) => String(error),
    );
    expect(toolsCalled()).not.toContain('run_agent_on_pr');
    expect(sent(api)).toContain(STATUS_ROUTE);
    expect(outcome).toMatch(/refus/i);
  });

  it('calls it once when the API has none', async () => {
    const { smoke, toolsCalled } = await standIn(KEYLESS);
    await endsAKeylessRunAsFailed(smoke);
    expect(toolsCalled().filter((name) => name === 'run_agent_on_pr')).toHaveLength(1);
  });
});
