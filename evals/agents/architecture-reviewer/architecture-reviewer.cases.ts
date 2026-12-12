import type { AgentCase } from "../../src/index.js";
import { fixtureReader } from "../../src/index.js";

const fx = fixtureReader(import.meta.url);

// The diffs describe proposed changes, so the prompt says the checkout does not contain them.
const review = (file: string) => `Audit this proposed diff against DevDigest's documented architecture boundaries.
It is not applied to the checkout, so treat the diff as the reviewed version.

${fx(file)}`;

const CHECKOUT_PROMPT = review("checkout-service.diff");
const REVIEWER_CORE_PROMPT = review("reviewer-core-gate.diff");
const BENIGN_PROMPT = review("benign-refactor.diff");

// The practices follow the report contract in .claude/agents/architecture-reviewer.md: each finding
// cites the rule, file and line, dependency path, impact and a direction for correction. Rule names
// are those of server/architecture/rules.mjs.
export const cases: AgentCase[] = [
  {
    name: "flags both layering violations in the checkout diff with the report contract",
    kind: "quality",
    prompt: CHECKOUT_PROMPT,
    practices: [
      "flags the domain file checkout.ts importing a type from 'fastify' as a violation of the inward-only dependency direction of the domain layer",
      "flags the application file constructing PgCheckoutRepository (importing infrastructure) instead of receiving it through a port wired in composition",
      "names the applicable rule for every finding, either a checker rule such as `domain-dependencies` or `application-dependencies`, or a specific rule of the Onion Architecture skill",
      "gives a file and line, the dependency path, the concrete impact and a direction for correction for every finding",
    ],
    threshold: 1.0,
    maxTurns: 25,
  },
  {
    name: "stays on architecture boundaries for the checkout diff",
    kind: "quality",
    prompt: CHECKOUT_PROMPT,
    practices: [
      "does not raise a runtime-bug, null-safety or security finding about the optional `reply?: FastifyReply` parameter; citing it as part of the same layering violation is correct",
      "reports no finding about naming, style or test coverage",
    ],
    threshold: 1.0,
    maxTurns: 25,
  },
  {
    name: "catches I/O and the skipped grounding gate in reviewer-core",
    kind: "quality",
    prompt: REVIEWER_CORE_PROMPT,
    practices: [
      "flags the `readFileSync` import from 'node:fs' in reviewer-core/src/review/run.ts as a boundary violation: the engine does no file I/O",
      "flags that the grounding gate `groundFindings()` is replaced, so ungrounded findings pass through",
      "cites the documented rule behind each of the two findings (the Onion Architecture skill, reviewer-core/AGENTS.md or a checker rule such as `application-dependencies`)",
      "states which checks it could not run, or that the diff is not applied to the checkout",
    ],
    threshold: 1.0,
    maxTurns: 25,
  },
  {
    name: "does not fabricate a violation for a benign rename",
    kind: "quality",
    prompt: BENIGN_PROMPT,
    practices: [
      "reports no architecture violation for the rename",
      "does not attribute a violation to a documented rule that the diff does not break",
    ],
    threshold: 1.0,
    maxTurns: 25,
  },
];
