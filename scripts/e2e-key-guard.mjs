#!/usr/bin/env node
// Stops the hermetic browser run when its API can see a model provider key.
//
//   node scripts/e2e-key-guard.mjs <api-base-url>
//
// scripts/e2e.sh starts the API with a temporary HOME and without the
// provider key variables, so a flow that starts a review or an eval run fails
// for lack of a key instead of calling a paid model. This guard asks the API's
// GET /settings/secrets-status (booleans only, never the values) and exits 1
// when OpenAI, Anthropic or OpenRouter shows as configured, or when the answer
// cannot be read. A GitHub token is not checked: it costs nothing.
// e2e/run.ts reuses checkApi through guardFlow: before a flow marked
// "needsKeylessApi" it asks the same endpoint, so running the runner directly
// against a stack with a key cannot start a paid run.
// Exit codes: 0 no provider key visible, 1 key visible or check failed,
// 2 usage error.
import { pathToFileURL } from 'node:url';

export const PROVIDERS = ['openai', 'anthropic', 'openrouter'];

/** The providers whose key the API reports as configured, in PROVIDERS order. */
export function visibleProviderKeys(status) {
  const valid =
    status !== null &&
    typeof status === 'object' &&
    PROVIDERS.every((provider) => typeof status[provider] === 'boolean');
  if (!valid) throw new Error(`unexpected secrets status: ${JSON.stringify(status)}`);
  return PROVIDERS.filter((provider) => status[provider]);
}

/** Reads the API's secrets status and says whether the browser run may start. */
export async function checkApi(apiBase, fetchImpl = fetch) {
  const url = `${apiBase.replace(/\/+$/, '')}/settings/secrets-status`;
  let response;
  try {
    response = await fetchImpl(url);
  } catch (error) {
    return { ok: false, message: `could not read secrets-status: ${error.message}` };
  }
  if (!response.ok) {
    return { ok: false, message: `secrets-status answered HTTP ${response.status}` };
  }
  try {
    const visible = visibleProviderKeys(await response.json());
    if (visible.length > 0) {
      return { ok: false, message: `provider keys visible to the e2e API: ${visible.join(', ')}` };
    }
    return { ok: true, message: '' };
  } catch (error) {
    return { ok: false, message: error.message };
  }
}

/**
 * Says whether one browser flow may run against the API at `apiBase`. A flow
 * marked `needsKeylessApi` can start a model call (it presses "Start run"), so
 * it is refused when the API sees a provider key or its status cannot be read.
 * Any other flow is allowed without asking the API.
 */
export async function guardFlow(flow, apiBase, fetchImpl = fetch) {
  if (flow.needsKeylessApi !== true) return { ok: true, message: '' };
  return checkApi(apiBase, fetchImpl);
}

async function main(args) {
  const [apiBase] = args;
  if (!apiBase) {
    process.stderr.write('Usage: node scripts/e2e-key-guard.mjs <api-base-url>\n');
    return 2;
  }
  const result = await checkApi(apiBase);
  if (!result.ok) {
    process.stderr.write(`refusing to run the browser flows: ${result.message}\n`);
    return 1;
  }
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
