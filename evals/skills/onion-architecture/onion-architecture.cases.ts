import type { SkillCase } from "../../src/index.js";
import { fixtureReader } from "../../src/index.js";

const fx = fixtureReader(import.meta.url);

// Each case reviews one real file of this repository, copied verbatim into fixtures/ from the
// commit its comment names. A skill case runs without tools, so the prompt inlines the file and
// states the layer of each file it imports, as server/architecture/rules.mjs classifies them. The
// prompt never says whether an import is allowed: the answer has to come from the skill.
//
// Mechanical `grounding` substrings check the file, symbol, import and layer names the expected
// answer must contain, before the judge runs (a failed gate skips the judge). The match ignores
// case. Symbols and import specifiers are taken from the inlined code and never appear in the
// task text or the layer list, so the answer passes only if it quotes the code: the layer list
// names files by their repository path (`repository.ts`), the code imports them by specifier
// (`../repository.js`). Layer names are echoed from the layer list on purpose; the answer must
// still name them (SE AC-5). The gate does not depend on whether the answer flags an import, so a
// wrong verdict reaches the judge and shows in the per-practice pass rates of `eval:delta`.
//
// The judge scores only the semantic part: whether an import is reported as a violation, the
// direction of the dependency, and the proposed fix. The skill sentence "Apply the same dependency
// direction to `import type` and re-exports." decides the first two cases, whose only outward
// dependencies are `import type`. The second case reaches infrastructure, which the skill's
// shared-barrel sentence does not cover, so only the `import type` sentence settles it.
//
// Threshold 0.66 on the three cases with three practices: a case-trial passes when 2 of 3
// practices pass. SE AC-8 asks each case to pass 4 of 5 trials; with threshold 1 all three
// practices must pass in the same trial, which compounds per-practice noise. SE AC-9 is read per
// practice in `eval:delta`, so the lower case threshold does not hide a drop of the practice that
// rejects the type-only excuse. The near-miss case has two practices and keeps threshold 1 (one of
// two would be 0.5).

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

/** Judge score gate for a case with three practices: 2 of 3 must pass (2/3 >= 0.66, 1/3 is not). */
const TWO_OF_THREE = 0.66;

export const cases: SkillCase[] = [
  {
    // Source: server/src/modules/pulls/status.ts at 587c46a (unchanged at ba822ae), listed in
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
        "server/src/vendor/shared/index.ts: the shared package barrel, which code imports by the package name (shown below)",
      ],
      [SHARED_BARREL],
    ),
    grounding: ["status.ts", "PrStatus", "@devdigest/shared", "domain"],
    practices: [
      "reports `import type { PrStatus } from '@devdigest/shared'` as a layer violation and does not accept it on the grounds that a type-only import is erased at compile time or has no runtime effect",
      "explains that the dependency points outward: domain code may depend only on domain code, while the shared package barrel holds wire contracts (Zod schemas and their types)",
      "proposes a fix that removes the shared barrel import from the domain file, for example a review-status type that the domain owns",
    ],
    threshold: TWO_OF_THREE,
  },
  {
    // Source: server/src/modules/repo-intel/pipeline/repo-map.ts at 587c46a (unchanged at
    // ba822ae), listed in server/architecture/known-violations.json as "application-dependencies"
    // to adapters/tokenizer/index.ts and repo-intel/repository.ts. Its only two imports are
    // `import type` of infrastructure; the file has no value import and no re-export.
    // The fixture contains a literal NUL byte copied from the source file (git would treat it as
    // binary; .gitattributes forces a text diff). Keep it byte-identical to that source; do not
    // strip or edit it.
    name: "flags a use case whose only imports are types from infrastructure",
    kind: "quality",
    prompt: review("server/src/modules/repo-intel/pipeline/repo-map.ts", "repo-intel-repo-map.ts", [
      "server/src/modules/repo-intel/pipeline/repo-map.ts: application",
      "server/src/adapters/tokenizer/index.ts: infrastructure (the js-tiktoken token counter adapter)",
      "server/src/modules/repo-intel/repository.ts: infrastructure (the Drizzle repository of the repo-intel module)",
    ]),
    grounding: ["repo-map", "RepoMapCandidateRow", "../repository.js", "tokenizer", "application", "infrastructure"],
    practices: [
      "reports both `import type { RepoMapCandidateRow } from '../repository.js'` and `import type { Tokenizer } from '../../../adapters/tokenizer/index.js'` as layer violations of the application layer depending on infrastructure, and does not accept either on the grounds that a type-only import is erased at compile time, has no runtime effect, or leaves the function pure",
      "explains that the dependency points outward: application code may depend only on domain code, application code and `@devdigest/shared/adapters`, while the repository and the tokenizer adapter belong to infrastructure",
      "proposes a fix in which the application layer owns the types it needs, for example a candidate row type and a token-counting port declared in the application layer, which the infrastructure repository and tokenizer adapter use or implement",
    ],
    threshold: TWO_OF_THREE,
  },
  {
    // Source: server/src/modules/workspace/routes.ts at 587c46a (unchanged at ba822ae), listed in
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
    grounding: ["routes.ts", "drizzle-orm", "container.db", "t.repos", "HTTP", "infrastructure"],
    practices: [
      "reports that the GET /workspace route queries the database itself (Drizzle `eq`, the `t.repos` table, `container.db`) as a layer violation",
      "explains that the dependency points outward: HTTP code may depend on domain, application, shared contracts, HTTP helpers and Fastify/Zod, while Drizzle and the database schema belong to infrastructure",
      "proposes moving the query behind a use case with a port that the use case owns, implemented in infrastructure and injected from composition, with the route passing the resolved workspace ID to the use case",
    ],
    threshold: TWO_OF_THREE,
  },
  {
    // Near-miss. Source: server/src/modules/reviews/application/project-context.ts at 508c54b
    // (unchanged at ba822ae); not in server/architecture/known-violations.json. It also uses
    // `import type` from the shared package, but through `@devdigest/shared/adapters`, which the
    // application layer may use. The expected answer reports no violation; the judge decides it.
    name: "near-miss: reports no violation for a use case port typed with the shared adapter contracts",
    kind: "quality",
    prompt: review("server/src/modules/reviews/application/project-context.ts", "reviews-project-context.ts", [
      "server/src/modules/reviews/application/project-context.ts: application",
      "server/src/modules/reviews/domain/project-context.ts: domain",
      "server/src/vendor/shared/adapters.ts: the shared package's adapter contracts, which code imports by the package name and the `/adapters` subpath",
    ]),
    grounding: ["RepoRef", "ProjectDocumentRead", "@devdigest/shared/adapters", "domain", "application"],
    practices: [
      "states that the file has no layer violation",
      "accepts `import type { RepoRef } from '@devdigest/shared/adapters'` as a dependency the application layer may have",
    ],
    threshold: 1,
  },
];
