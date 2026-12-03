import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeApi } from '../fake-api.js';
import { cleanupAll, PKG_DIR, RawServer, tempDir } from '../support/stdio.js';

/**
 * The time budget must survive garbage collection. On Node 22.14 an AbortSignal.timeout that
 * is reachable only through AbortSignal.any can be collected and then never fires, so a call to
 * a silent API would hang. This runs the built adapter in its own process and forces collections.
 *
 * The child shortens the budget with a plain function that keeps no reference to the signal it
 * returns. Do not use vi.spyOn for this: a spy keeps every returned signal in mock.results,
 * which keeps the timeout alive and hides the defect.
 */
const NODE = process.env.DEVDIGEST_MCP_TEST_NODE?.trim() || process.execPath;
const BUDGET_MS = 10_000;
const SHORT_MS = 300;
const GIVE_UP_MS = 3_000;
const GC_EVERY_MS = 20;

const SCRIPT = `
  const realTimeout = AbortSignal.timeout.bind(AbortSignal);
  const asked = [];
  AbortSignal.timeout = (ms) => {
    asked.push(ms);
    return realTimeout(${SHORT_MS});
  };
  const { DevDigestApi } = await import(process.argv[1]);
  let collections = 0;
  setInterval(() => { globalThis.gc(); collections += 1; }, ${GC_EVERY_MS});
  // Held to the end, as a real caller holds its signal.
  const caller = new AbortController();
  const outcome = await Promise.race([
    new DevDigestApi(process.argv[2]).listAgents(caller.signal)
      .then(() => 'resolved', (error) => error.kind ?? error.name),
    new Promise((resolve) => setTimeout(resolve, ${GIVE_UP_MS}, 'still pending')),
  ]);
  process.stdout.write(JSON.stringify({ outcome, asked, collected: collections > 1, aborted: caller.signal.aborted }));
  process.exit(0);
`;

const fakes: FakeApi[] = [];
afterEach(async () => {
  cleanupAll();
  await Promise.all(fakes.splice(0).map((fake) => fake.close()));
});

describe('the time budget under garbage collection', () => {
  it('still ends a read that the API never answers, as no_response', async () => {
    const api = await new FakeApi().on('GET /agents', { handler: () => {} }).start();
    fakes.push(api);
    const adapter = pathToFileURL(join(PKG_DIR, 'dist', 'api', 'client.js')).href;
    const child = new RawServer(NODE, ['--expose-gc', '--input-type=module', '-e', SCRIPT, adapter, api.url], {
      cwd: tempDir(),
      env: {},
    });
    expect(await child.waitForExit(GIVE_UP_MS + 2_000), `no exit; stderr=${child.stderr}`).toEqual({ code: 0, signal: null });
    expect(JSON.parse(child.stdout)).toEqual({
      outcome: 'no_response',
      asked: [BUDGET_MS],
      collected: true,
      aborted: false,
    });
    expect(api.requests.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /agents']);
  }, 10_000);
});
