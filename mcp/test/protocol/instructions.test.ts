import { afterEach, describe, expect, it } from 'vitest';
import { createServerFactory } from '../../src/composition.js';
import { FakeApi } from '../fake-api.js';
import { closeSessions, connect, ERAS } from '../support/protocol.js';
import { countSentences } from '../support/sentences.js';

const INSTRUCTIONS =
  "Use DevDigest to review a GitHub pull request with the user's configured reviewer agents, read findings of a finished review, or get a repository's accepted coding conventions. Flow: list_agents → run_agent_on_pr → get_findings; after a timeout call get_findings before running again, because each run costs money.";

afterEach(closeSessions);

describe.each(ERAS)('server instructions over the %s protocol', (era) => {
  it('serves the exact instructions within the size limits', async () => {
    const fake = await new FakeApi().start();
    try {
      const { client } = await connect(era, createServerFactory({ apiUrl: fake.url }));
      const text = client.getInstructions();
      expect(text).toBe(INSTRUCTIONS);
      expect(text!.length).toBeLessThanOrEqual(512);
      expect(countSentences(text!)).toBeLessThanOrEqual(2);
    } finally {
      await fake.close();
    }
  });

  it('names the server devdigest-mcp', async () => {
    const fake = await new FakeApi().start();
    try {
      const { client } = await connect(era, createServerFactory({ apiUrl: fake.url }));
      expect(client.getServerVersion()?.name).toBe('devdigest-mcp');
    } finally {
      await fake.close();
    }
  });

  it('keeps every tool description within three sentences', async () => {
    const fake = await new FakeApi().start();
    try {
      const { client } = await connect(era, createServerFactory({ apiUrl: fake.url }));
      const { tools } = await client.listTools();
      expect(tools.length).toBeGreaterThan(0);
      for (const tool of tools) {
        expect(countSentences(tool.description ?? ''), tool.name).toBeLessThanOrEqual(3);
        expect(tool.description, tool.name).toBeTruthy();
      }
    } finally {
      await fake.close();
    }
  });

  it('gives every instance of one factory the same instructions and tools, without HTTP', async () => {
    const fake = await new FakeApi().start();
    try {
      const factory = createServerFactory({ apiUrl: fake.url });
      const seen = [];
      for (let i = 0; i < 2; i++) {
        const { client } = await connect(era, factory);
        seen.push({ instructions: client.getInstructions(), tools: (await client.listTools()).tools });
      }
      expect(seen[0]!.instructions).toBe(INSTRUCTIONS);
      expect(seen[1]).toStrictEqual(seen[0]);
      expect(seen[0]!.tools.map((t) => t.name)).toEqual(['list_agents', 'run_agent_on_pr', 'get_findings', 'get_conventions', 'get_blast_radius']);
      expect(fake.requests).toEqual([]);
    } finally {
      await fake.close();
    }
  });
});
