/**
 * DEVDIGEST_MCP_WAIT_SECONDS as the built command takes it. The accepted values
 * are covered in test/unit/config.test.ts.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanupAll, startNode } from '../support/stdio.js';

afterEach(cleanupAll);

const API_URL = 'http://127.0.0.1:3001';

describe('the built command and DEVDIGEST_MCP_WAIT_SECONDS', () => {
  it.each(['CANARY-wait', '98765', '12.75'])(
    'stops on %s with one stderr line that names the variable and not the value',
    async (value) => {
      const server = startNode({ DEVDIGEST_API_URL: API_URL, DEVDIGEST_MCP_WAIT_SECONDS: value });
      expect(await server.waitForExit(3000), 'process did not exit').toMatchObject({ code: 1 });
      expect(server.stdout).toBe('');
      const lines = server.stderr.trimEnd().split('\n');
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('DEVDIGEST_MCP_WAIT_SECONDS');
      expect(server.stderr).not.toContain(value);
      expect(server.stderr).not.toMatch(/\n\s+at |Error:/);
    },
  );

  it.each(['', ' 45 ', '600'])('starts with %j', async (value) => {
    const server = startNode({ DEVDIGEST_API_URL: API_URL, DEVDIGEST_MCP_WAIT_SECONDS: value });
    const init = await server.initialize();
    expect(init.result.serverInfo.name).toBe('devdigest-mcp');
    expect(server.stderr).toBe('');
  });
});
