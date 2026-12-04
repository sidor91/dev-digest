# MCP server

Local stdio MCP server that exposes DevDigest reviews to coding agents through the existing HTTP API.

## Checks

- Verify changes with `npm run typecheck`, `npm run build`, and `npm test`. The test script builds first because some suites run the built command.

## Read when

- Before changing module dependencies, apply the [Onion Architecture skill](../.claude/skills/onion-architecture/SKILL.md) by analogy. The boundary script in `server/architecture/` does not cover this package.
- Before changing an API response schema, apply the [Zod skill](../.claude/skills/zod/SKILL.md) and read the [server API map](../server/README.md#api-map-starter).
- Before changing the command or its configuration, read the [README](README.md).
- Before changing how `run_agent_on_pr` joins, starts, or repeats a run, or what `get_findings` counts as a delivery, read [`run_agent_on_pr`](README.md#run_agent_on_pr) and the [known limitations](README.md#known-limitations).
- When diagnosing a regression or revisiting an area, read [INSIGHTS.md](INSIGHTS.md).

## Local conventions

- Keep the dependency direction `tools` → `application` ← `api`. Only `index.ts`, `server.ts`, and `composition.ts` connect them. `application` imports no MCP SDK, Zod, Node I/O, `tools`, or `api`.
- Never import code from `server/` or `reviewer-core/` in production. In particular, never import `buildApp`. Its startup marks active runs as failed.
- Stdout is the JSON-RPC channel. Write diagnostics to stderr only, and start the built file with `node` instead of an npm script, because npm prints a banner to stdout.
- Create state that must outlive one server instance in `composition.ts`, outside the server factory. The factory can run twice on one connection, so keep it cheap and free of side effects.
- Give the run starter only to `application/review-run.ts`, through `composition.ts`. `createServer` and the tool get the bound `ReviewRun` function.
- A use case that answers with the result of a run takes a `present` function and marks the delivery in the run ledger only after the reply is built. A tool passes its formatter in.
- Use Zod 4 for tool and API schemas. The other packages use Zod 3, and the MCP SDK rejects Zod 3 tool schemas at the first `tools/list`.

## Hard limits

- Only `run_agent_on_pr` may write. It sends at most one `POST` per call and never retries it, because each run costs money. Every other tool sends only `GET` requests, and `get_blast_radius` sends none.
- Keep the API client to named operations. Do not expose a method that accepts a path, host, or HTTP method.
- Accept only loopback `http` API URLs and reject redirects.
- Do not cancel runs, read traces, or change the DevDigest API from this package.
- Treat text from the API as untrusted data. Never return API error messages, stack traces, or prompts to the client.
