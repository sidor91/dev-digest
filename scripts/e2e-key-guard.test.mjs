import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkApi, guardFlow, visibleProviderKeys } from './e2e-key-guard.mjs';

const script = fileURLToPath(new URL('e2e-key-guard.mjs', import.meta.url));
const NONE = { openai: false, anthropic: false, openrouter: false, github: false };

describe('visibleProviderKeys', () => {
  test('returns no provider when no key is configured', () => {
    assert.deepEqual(visibleProviderKeys(NONE), []);
  });

  for (const provider of ['openai', 'anthropic', 'openrouter']) {
    test(`names ${provider} when its key is configured`, () => {
      assert.deepEqual(visibleProviderKeys({ ...NONE, [provider]: true }), [provider]);
    });
  }

  test('names every configured provider in a fixed order', () => {
    assert.deepEqual(
      visibleProviderKeys({ ...NONE, openrouter: true, openai: true }),
      ['openai', 'openrouter'],
    );
  });

  test('ignores a GitHub token, which costs nothing', () => {
    assert.deepEqual(visibleProviderKeys({ ...NONE, github: true }), []);
  });

  test('throws when a provider is missing from the status', () => {
    const { openrouter: _omitted, ...status } = NONE;
    assert.throws(() => visibleProviderKeys(status), /unexpected secrets status/);
  });

  test('throws when a provider value is not a boolean', () => {
    assert.throws(() => visibleProviderKeys({ ...NONE, openai: 'true' }), /unexpected secrets status/);
  });

  test('throws when the status is not an object', () => {
    assert.throws(() => visibleProviderKeys(null), /unexpected secrets status/);
  });
});

describe('checkApi', () => {
  const reply = (status, body) => async () => new Response(JSON.stringify(body), { status });

  test('passes when the API sees no provider key', async () => {
    assert.deepEqual(await checkApi('http://api.test', reply(200, NONE)), { ok: true, message: '' });
  });

  test('asks the secrets-status endpoint of the given API', async () => {
    const urls = [];
    await checkApi('http://api.test:3101', async (url) => {
      urls.push(String(url));
      return new Response(JSON.stringify(NONE), { status: 200 });
    });
    assert.deepEqual(urls, ['http://api.test:3101/settings/secrets-status']);
  });

  test('fails and names the providers whose keys the API can see', async () => {
    const result = await checkApi('http://api.test', reply(200, { ...NONE, openrouter: true, openai: true }));
    assert.equal(result.ok, false);
    assert.match(result.message, /provider keys visible to the e2e API: openai, openrouter/);
  });

  test('fails when the endpoint answers with an error status', async () => {
    const result = await checkApi('http://api.test', reply(500, { error: 'boom' }));
    assert.equal(result.ok, false);
    assert.match(result.message, /secrets-status answered HTTP 500/);
  });

  test('fails when the request throws', async () => {
    const result = await checkApi('http://api.test', async () => {
      throw new Error('connection refused');
    });
    assert.equal(result.ok, false);
    assert.match(result.message, /could not read secrets-status: connection refused/);
  });

  test('fails when the body is not the expected status', async () => {
    const result = await checkApi('http://api.test', reply(200, { openai: false }));
    assert.equal(result.ok, false);
    assert.match(result.message, /unexpected secrets status/);
  });
});

describe('guardFlow', () => {
  const reply = (body, status = 200) => async () => new Response(JSON.stringify(body), { status });
  const failing = async () => {
    throw new Error('the API must not be asked');
  };

  test('lets a flow that starts no model call run without asking the API', async () => {
    assert.deepEqual(await guardFlow({ name: 'read only' }, 'http://api.test', failing), { ok: true, message: '' });
  });

  test('lets a flow that needs a keyless API run when the API sees no key', async () => {
    const flow = { name: 'run', needsKeylessApi: true };
    assert.deepEqual(await guardFlow(flow, 'http://api.test', reply(NONE)), { ok: true, message: '' });
  });

  test('refuses a flow that needs a keyless API when a provider key is visible', async () => {
    const flow = { name: 'run', needsKeylessApi: true };
    const result = await guardFlow(flow, 'http://api.test', reply({ ...NONE, openrouter: true }));
    assert.equal(result.ok, false);
    assert.match(result.message, /provider keys visible to the e2e API: openrouter/);
  });

  test('refuses a flow that needs a keyless API when the status cannot be read', async () => {
    const flow = { name: 'run', needsKeylessApi: true };
    const result = await guardFlow(flow, 'http://api.test', failing);
    assert.equal(result.ok, false);
    assert.match(result.message, /could not read secrets-status/);
  });
});

describe('command line', () => {
  let server;
  let base;
  let status = NONE;

  before(async () => {
    server = createServer((req, res) => {
      if (req.url !== '/settings/secrets-status') {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(status));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => new Promise((resolve) => server.close(resolve)));

  // Asynchronous, so the stub server in this process can answer the child.
  const run = (...args) =>
    new Promise((resolve) => {
      execFile(process.execPath, [script, ...args], (error, stdout, stderr) =>
        resolve({ code: error ? error.code : 0, stdout, stderr }),
      );
    });

  test('exits 0 when the API sees no provider key', async () => {
    status = NONE;
    const result = await run(base);
    assert.equal(result.code, 0, result.stderr);
  });

  test('exits 1 and names the provider when a key is visible', async () => {
    status = { ...NONE, anthropic: true };
    const result = await run(base);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /provider keys visible to the e2e API: anthropic/);
  });

  test('exits 2 with usage when the API address is missing', () => {
    const result = spawnSync(process.execPath, [script], { encoding: 'utf8' });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Usage: node scripts\/e2e-key-guard\.mjs <api-base-url>/);
  });
});
