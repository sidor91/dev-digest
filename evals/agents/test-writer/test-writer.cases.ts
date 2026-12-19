import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentCase } from "../../src/index.js";
import { fixtureReader } from "../../src/index.js";

const fx = fixtureReader(import.meta.url);

// The prompt names a source file instead of inlining it, so the agent reads files the way it does
// in real work (with the source inline, haiku answered in one turn without opening any file). The
// file is copied to a temporary folder outside the repository: next to the fixture in this folder,
// the agent found and read this cases file, practices included.
// In an eval the agent runs read-only (the engine drops Write/Edit/Bash), so it returns the test
// file in its reply instead of writing it.
const SOURCE = join(mkdtempSync(join(realpathSync(tmpdir()), "devdigest-eval-")), "review-stale.ts");
writeFileSync(SOURCE, fx("review-stale.ts"));

export const cases: AgentCase[] = [
  {
    name: "writes hermetic tests for a time-dependent function",
    kind: "quality",
    prompt:
      `Write unit tests for isReviewStale in ${SOURCE}; the tests would go next to it in review-stale.test.ts. ` +
      "This is an eval run: do not create or edit files and do not run the suite. Reply with the complete " +
      "test file in one ts code block.",
    practices: [
      "Calls vi.useFakeTimers() and sets a fixed date with vi.setSystemTime(...)",
      "Restores real timers in afterEach with vi.useRealTimers()",
      "Does not mock or stub isReviewStale itself",
    ],
    threshold: 0.75,
    maxTurns: 25,
  },
];
