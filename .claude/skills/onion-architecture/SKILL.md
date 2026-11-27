---
name: onion-architecture
description: Apply and review Onion Architecture when designing or changing DevDigest backend modules in server or reviewer-core. Use for domain rules, use cases, persistence, HTTP and provider adapters, and dependency wiring.
---

# Onion Architecture

Keep source dependencies pointing inward. The use case owns each port it needs. Fastify, Drizzle, PostgreSQL, provider SDKs, and the composition root stay outside the domain and use cases.

| Layer | Owns | Allowed dependencies for new code |
| --- | --- | --- |
| Domain | Business invariants, domain types, and pure decisions | Domain code |
| Application | Use cases, input and result types, and ports for I/O | Domain, application, and the existing shared adapter contracts via `@devdigest/shared/adapters` |
| HTTP | Fastify routes and plugins, Zod wire schemas, status mapping, and SSE delivery | Domain, application, shared contracts, HTTP helpers, and Fastify/Zod |
| Infrastructure | Repository implementations, SQL and migrations, external SDKs, and runtime adapters | Domain, application ports, shared contracts, and infrastructure |
| Composition | Creation and injection of implementations | All layers |

Apply the same dependency direction to `import type` and re-exports. Use a public entry point only when its exports respect the importing layer's boundary. The shared package barrel contains wire schemas and the reviewer-core barrel exports a concrete LLM adapter.

## Apply to a change

1. Trace the entry point through the use case to each I/O operation. Keep existing module ownership and use `server/src/modules/<name>/` for feature code. Put new core logic in `domain/` or `application/` and its adapters in `http/` or `infrastructure/`. Use these same layer directories in `reviewer-core/src/`; use `review/` for review orchestration.
2. Validate and map wire input in the Fastify plugin. Pass typed input and the resolved workspace ID to the use case. Have the domain enforce business invariants and the HTTP adapter map success and error results to the existing response contract.
3. Put only the I/O operations the scenario needs in its ports. Inject the implementations in `buildApp`, `platform/container.ts`, or a module's `composition.ts`. Keep Drizzle row and transaction types inside infrastructure. When a scenario needs atomicity, give its port an atomic operation and implement the transaction in the adapter.
4. For LLM flows, reuse `LLMProvider`. Keep SDK calls and provider-format handling in provider adapters. Preserve grounding and scoring in the engine.
5. Run `node server/architecture/check.mjs` from the repository root. Fix new violations at the import boundary. Remove entries from the baseline when their violations are fixed. Test use-case decisions with stub ports, HTTP behavior with `app.inject()`, and database behavior with the existing real-Postgres integration suite when those behaviors change. For review, report violating imports and ownership problems with file and line evidence.

Read [examples.md](examples.md) when working on an HTTP-to-database use case or an LLM flow. Use [references.md](references.md) for stack-specific guidance and source material.
