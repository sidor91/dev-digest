// Stub DevDigest runner for server tests and the manual Export to CI check
// (spec docs/specs/2026-12-17-export-to-ci, "External dependency: agent-runner contract").
// It writes a fixed devdigest-result.json and exits 0, or 1 when DEVDIGEST_STUB_EXIT=1.
// It reads no API key or token and calls no service.
import { writeFileSync } from 'node:fs';

const { STUB_VERSION } = await import('./310.index.js');
const resultPath = process.env.DEVDIGEST_RESULT_PATH || 'devdigest-result.json';
const exitCode = process.env.DEVDIGEST_STUB_EXIT === '1' ? 1 : 0;

const result = {
  findings_count: exitCode,
  critical: exitCode,
  warning: 0,
  suggestion: 0,
  cost_usd: 0,
  duration_ms: 1,
  agent: 'stub',
  version: STUB_VERSION,
};
writeFileSync(resultPath, `${JSON.stringify(result)}\n`);
console.log(`DevDigest stub runner wrote ${resultPath} and exits with ${exitCode}`);
process.exit(exitCode);
