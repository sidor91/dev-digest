# MCP server insights

Record verified lessons from MCP server work. Describe the symptom, cause, and reusable takeaway, with a link to supporting evidence.

## What Works

- 2026-12-01 — Claude Code 2.1.333 opens stdio servers with the 2026-07-28 revision (a stdin tee in front of `dist/index.js` saw `server/discover` and `subscriptions/listen`), so real sessions use modern-era behavior. Test both protocol eras. Evidence: `test/stdio/smoke.test.ts` "negotiates the era and lists agents".
- 2026-12-01 — Claude Code 2.1.333 with default settings, an isolated config, and a recorder as Messages API deferred all devdigest tools and sent no full schema in the first request. A five-tool server with the final instructions added 622 bytes (50249 vs 49627) and the two-tool server 526 bytes (50144 vs 49618). `structuredContent` without `outputSchema` reached the model ("STRUCT" marker), and `isError` text reached it too. With `MCP_TOOL_TIMEOUT=3000` the client cancelled the request, the API connection closed, and the same connection kept working. Method: see the root INSIGHTS entry on measuring what an MCP server adds to a Claude Code request.
- 2026-12-03 — Refines the 2026-12-01 deferral entry. `claude -p "/context"` works in print mode and shows the deferred cost separately: with the five-tool test server "MCP tools (deferred)" was 684 tokens and "MCP server instructions" 113, and the total moved from 14.2k to 14.4k. In three fresh logged-in `claude -p` sessions ("review PR 3 with the Security Reviewer agent", "check my PR", "what comments were there on PR 3") the model loaded the devdigest tools with ToolSearch `select:` each time and finished the flow. A desktop Code tab session also listed the user-scope server's tools as deferred and showed `isError` text as the tool error. Evidence: `claude -p "/context"` with and without `--mcp-config`, run with `--strict-mcp-config`.

## What Doesn't Work

## Codebase Patterns

- 2026-12-01 — A decoy `.env` test that also sets the variable cannot detect `.env` loading, and a sort test passes by accident unless the secondary key order opposes the primary. Set the decoy only in the file, and order fixtures against the expected primary order. Evidence: `test/stdio/smoke.test.ts` "ignores a decoy .env, package.json and node_modules in its working directory"; sort order in `src/tools/list-agents.ts` `compareAgents`.
- 2026-12-01 — In SDK 2.4.0 the modern era adds `_meta["io.modelcontextprotocol/serverInfo"]`, including the version, to every result. Check leaks on the `content` and `structuredContent` keys, not on the serialized result. Evidence: observed with SDK 2.4.0 in a probe session; `test/protocol/list-agents.test.ts` "reaches the API once and exposes only the six fields" compares keys this way in both eras.
- 2026-12-01 — In the modern era the abort reason is an `SdkError`, not an `AbortError`. Detect cancellation with `signal.aborted`, as `failureResult` and `readText` do. Evidence: `src/tools/result.ts`, `src/api/client.ts`; `test/protocol/list-agents-robustness.test.ts` "an aborted request logs nothing, whatever the port rejects with".

## Tool & Library Notes

- 2026-12-01 — On Node 22.14 `console.error` on a closed stderr pipe is swallowed once, and the next call is an uncaught EPIPE that exits 1. A stdio server needs a stderr `'error'` listener, as in `src/index.ts`. Evidence: `test/stdio/resilience.test.ts` "keeps serving when the client closes its end of stderr".
- 2026-12-01 — The SDK `ReadBuffer` drops non-JSON lines silently, while valid JSON that is not JSON-RPC reaches `onerror` as a `ZodError`. Log the error name only. Evidence: `test/stdio/resilience.test.ts` "reports valid JSON that is not JSON-RPC by error name only and keeps serving".

## Recurring Errors & Fixes

## Session Notes

## Open Questions

- 2026-12-01 — On Node 22.21+ or 24 with `NODE_USE_ENV_PROXY=1` and `HTTP_PROXY`, global `fetch` to loopback may go through the proxy. Only a replaced global dispatcher is confirmed to do that, and local Node 22.14 ignores the variable. Next check: run the built command under Node 24 with that environment against a fake proxy.
- 2026-12-03 — Asked only "check my PR", Claude Code 2.1.333 called `get_findings`, `list_agents` and `get_conventions`, then `run_agent_on_pr` with an agent it picked itself, without asking the user. On a real API that is a paid run. The instructions say each run costs money but do not ask for confirmation or an agent named by the user. Next check: before S5 decide whether the `run_agent_on_pr` description should require an agent named by the user, then repeat the same request on the five-tool server.
- 2026-12-03 — Follow-up to the 2026-12-03 "check my PR" question. The user chose a description change over a code guard: the `run_agent_on_pr` description becomes "Review a GitHub pull request with one agent and wait for findings. Each run costs money, so call only with an agent the user named or confirmed; otherwise ask first. After a timeout, call get_findings first." It keeps C26 at three sentences, and the client permission prompt stays the second guard. It is a soft guard, so it remains open until the same request on the five-tool server shows the model asking first. Next check: at S5 repeat "check my PR" in a fresh session.
