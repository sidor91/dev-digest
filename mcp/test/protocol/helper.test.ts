import { McpServer } from '@modelcontextprotocol/server';
import { describe, expect, it } from 'vitest';
import { connect, ERAS } from '../support/protocol.js';

describe.each(ERAS)('protocol helper (%s)', (era) => {
  it('really negotiates the requested era', async () => {
    const session = await connect(era, () => new McpServer({ name: 'probe', version: '0.0.0' }));
    try {
      expect(session.client.getProtocolEra()).toBe(era);
    } finally {
      await session.close();
    }
  });
});
