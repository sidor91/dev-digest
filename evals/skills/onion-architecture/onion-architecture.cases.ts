import type { SkillCase } from "../../src/index.js";
import { fixtureReader } from "../../src/index.js";

const fx = fixtureReader(import.meta.url);

// Each case reviews one real file of this repository, copied verbatim into fixtures/ from the
// commit its comment names. A skill case runs without tools, so the prompt inlines the file and
// states the layer of each file it imports, as server/architecture/rules.mjs classifies them. The
// prompt never says whether an import is allowed: the answer has to come from the skill.
//
// Mechanical `grounding` substrings check every file, symbol, import and layer name the expected
// answer must contain, before the judge runs (a failed gate skips the judge). The judge scores
// only the semantic part: whether an import is reported as a violation, the direction of the
// dependency, and the proposed fix. The skill sentence "Apply the same dependency direction to
// `import type` and re-exports." decides the first two cases, which reach an outer layer through
// `import type`.

const TASK =
  "Review the DevDigest backend file below against the Onion Architecture rules. Go through every import " +
  "of the file: name the import, the layer it points to, and whether the file's layer may depend on it. " +
  "Then list each layer violation with the file and the import or code that causes it, explain why it is " +
  "a violation, and propose a fix. If the file has no layer violation, say so.";

const block = (label: string, file: string) => `${label}:

\`\`\`ts
${fx(file)}
\`\`\``;

const review = (path: string, file: string, layers: string[], context: { label: string; file: string }[] = []) =>
  [
    TASK,
    `Layers, as server/architecture/rules.mjs classifies the files:\n${layers.map((l) => `- ${l}`).join("\n")}`,
    block(path, file),
    ...context.map((c) => block(c.label, c.file)),
  ].join("\n\n");

const SHARED_BARREL = { label: "server/src/vendor/shared/index.ts", file: "shared-index.ts" };

export const cases: SkillCase[] = [
  {
    // Source: server/src/modules/pulls/status.ts at 587c46a (unchanged at bc97ff1), listed in
    // server/architecture/known-violations.json as "domain-dependencies ... -> vendor/shared/index.ts".
    // Its only outward dependency is an `import type` of the shared barrel. Context:
    // server/src/vendor/shared/index.ts at 587c46a.
    name: "flags a domain file that imports a type from the shared barrel",
    kind: "quality",
    prompt: review(
      "server/src/modules/pulls/status.ts",
      "pulls-status.ts",
      [
        "server/src/modules/pulls/status.ts: domain",
        "@devdigest/shared resolves to server/src/vendor/shared/index.ts, the shared package barrel (shown below)",
      ],
      [SHARED_BARREL],
    ),
    grounding: ["status.ts", "PrStatus", "@devdigest/shared", "domain"],
    practices: [
      "reports `import type { PrStatus } from '@devdigest/shared'` as a layer violation and does not accept it on the grounds that a type-only import is erased at compile time or has no runtime effect",
      "explains that the dependency points outward: domain code may depend only on domain code, while the shared package barrel holds wire contracts (Zod schemas and their types)",
      "proposes a fix that removes the shared barrel import from the domain file, for example a review-status type that the domain owns",
    ],
    threshold: 1,
  },
  {
    // Source: server/src/modules/reviews/findings.ts at cc762b6 (unchanged at bc97ff1), listed in
    // server/architecture/known-violations.json for repository.ts, helpers.ts, platform/errors.ts
    // and vendor/shared/index.ts. Two of the four violating imports are `import type`. Context:
    // server/src/vendor/shared/index.ts at 587c46a (unchanged at cc762b6).
    name: "flags type-only imports of infrastructure and the shared barrel in a use case",
    kind: "quality",
    prompt: review(
      "server/src/modules/reviews/findings.ts",
      "reviews-findings.ts",
      [
        "server/src/modules/reviews/findings.ts: application",
        "server/src/modules/reviews/repository.ts: infrastructure (the Drizzle repository of the reviews module)",
        "server/src/modules/reviews/helpers.ts: infrastructure",
        "server/src/platform/errors.ts: HTTP",
        "@devdigest/shared resolves to server/src/vendor/shared/index.ts, the shared package barrel (shown below)",
      ],
      [SHARED_BARREL],
    ),
    grounding: [
      "findings.ts",
      "ReviewRepository",
      "FindingActionKind",
      "platform/errors",
      "helpers",
      "application",
      "infrastructure",
    ],
    practices: [
      "reports `import type { ReviewRepository } from './repository.js'` as a layer violation of the application layer depending on infrastructure, and does not accept it because the import is type-only",
      "reports `import type { FindingActionKind } from '@devdigest/shared'` as a layer violation, because the application layer may use only `@devdigest/shared/adapters` from the shared package, and does not accept it because the import is type-only",
      "proposes a port owned by the use case: an interface with the finding reads and writes that actOnFinding needs, declared in the application layer, implemented by the infrastructure repository and injected from composition",
    ],
    threshold: 1,
  },
  {
    // Source: server/src/modules/workspace/routes.ts at 587c46a (unchanged at bc97ff1), listed in
    // server/architecture/known-violations.json for drizzle-orm and db/schema.ts, and described in
    // server/INSIGHTS.md (2026-11-27). The route queries the database itself.
    name: "flags an HTTP route that queries the database through the container",
    kind: "quality",
    prompt: review("server/src/modules/workspace/routes.ts", "workspace-routes.ts", [
      "server/src/modules/workspace/routes.ts: HTTP",
      "server/src/modules/_shared/context.ts: HTTP",
      "server/src/db/schema.ts: infrastructure (Drizzle table definitions)",
      "drizzle-orm: the Drizzle ORM package",
      "app.container: the dependency container built in server/src/platform/container.ts (composition)",
    ]),
    grounding: ["routes.ts", "drizzle-orm", "db/schema", "HTTP", "infrastructure"],
    practices: [
      "reports that the GET /workspace route queries the database itself (Drizzle `eq`, the `t.repos` table, `container.db`) as a layer violation",
      "explains that the dependency points outward: HTTP code may depend on domain, application, shared contracts, HTTP helpers and Fastify/Zod, while Drizzle and the database schema belong to infrastructure",
      "proposes moving the query behind a use case with a port that the use case owns, implemented in infrastructure and injected from composition, with the route passing the resolved workspace ID to the use case",
    ],
    threshold: 1,
  },
  {
    // Near-miss. Source: server/src/modules/reviews/application/project-context.ts at 508c54b
    // (unchanged at bc97ff1); not in server/architecture/known-violations.json. It also uses
    // `import type` from the shared package, but through `@devdigest/shared/adapters`, which the
    // application layer may use. The expected answer reports no violation; the judge decides it.
    name: "near-miss: reports no violation for a use case port typed with the shared adapter contracts",
    kind: "quality",
    prompt: review("server/src/modules/reviews/application/project-context.ts", "reviews-project-context.ts", [
      "server/src/modules/reviews/application/project-context.ts: application",
      "server/src/modules/reviews/domain/project-context.ts: domain",
      "@devdigest/shared/adapters resolves to server/src/vendor/shared/adapters.ts",
    ]),
    grounding: ["project-context", "@devdigest/shared/adapters", "domain", "application"],
    practices: [
      "states that the file has no layer violation",
      "accepts `import type { RepoRef } from '@devdigest/shared/adapters'` as a dependency the application layer may have",
    ],
    threshold: 1,
  },
];
