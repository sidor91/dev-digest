import { describe, expect, it } from 'vitest';
import { countSentences } from '../support/sentences.js';

describe('countSentences', () => {
  it.each([
    ['', 0],
    ['   ', 0],
    ['One sentence without a full stop', 1],
    ['One sentence.', 1],
    ['First one. Second one.', 2],
    ['Really? Yes! Fine.', 3],
    ['Use owner/name as the repo. Done.', 2],
    ['Pass a.b or v1.2 here.', 1],
    ['Use a thing, e.g. an agent, to run it. Then stop.', 2],
    ['That is, i.e. this one. And etc. is not an end. Last.', 3],
    ['Call `list_agents` first. Then call run_agent_on_pr.', 2],
    ['Flow: a → b → c; after a timeout call x, because it costs money.', 1],
    ['Ends with spaces.   ', 1],
  ])('%j has %i sentence(s)', (text, count) => {
    expect(countSentences(text)).toBe(count);
  });
});
