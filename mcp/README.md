# `devdigest-mcp`

Local [MCP](https://modelcontextprotocol.io) server over the DevDigest API. It lets a coding agent in any local project see your reviewer agents. Running a review, reading findings, and reading conventions are not available yet.

It is a standalone package with its own `package.json` and shares no code with the other packages at runtime.

## What works

The command serves MCP over stdio with two tools:

- `list_agents` returns the reviewer agents configured in DevDigest (`GET /agents`).
- `get_blast_radius` is a stub. It always returns an error and sends no request.

Not available yet: running a review, reading findings, and reading conventions. The server instructions and some tool texts already name these steps. The API operations and the result formatting for them exist in [`src/api/client.ts`](src/api/client.ts) and [`src/tools/result.ts`](src/tools/result.ts), but no tool uses them. The server receives only the agent listing operation ([`src/composition.ts`](src/composition.ts)), so no tool can start a run.

## Command

The package provides the `devdigest-mcp` command, which points to the built `dist/index.js`. It needs Node.js 22 or newer. Build it from `mcp/`:

```sh
npm ci
npm run build
node dist/index.js
```

The file does not depend on the working directory, on `.env` files, or on the rest of the repository, so it can run from any directory or through a symlink. Start it with `node` or the symlink, not through an npm script: npm prints a banner to stdout, which is the JSON-RPC channel. The server writes diagnostics to stderr and exits when stdin closes or on SIGTERM or SIGINT.

## Checks

```sh
npm run typecheck   # src and tests
npm run build
npm test            # builds, then runs vitest
```

Node 22.14 ignores the proxy environment variables, so the [proxy tests](test/stdio/proxy.test.ts) are meaningful only on Node 22.21+ or 24. To run the built code of those tests and of the [time budget test](test/stdio/budget-gc.test.ts) under another Node, use `DEVDIGEST_MCP_TEST_NODE=/path/to/node npm test`.

The [contract drift test](test/contract/server-contracts.test.ts) compares the API schemas of this package with the server's response contracts in `../server/src/vendor/shared/contracts/`, so the tests need the whole checkout.

## Configuration

The server reads one variable and no `.env` files.

| Variable | Default | Meaning |
| --- | --- | --- |
| `DEVDIGEST_API_URL` | `http://127.0.0.1:3001` | Base URL of the local DevDigest API. |

The value must be an `http` origin on `127.0.0.1`, `localhost`, or `[::1]`, with an optional port and trailing slash. Surrounding white space is ignored, and an empty value means the default. `localhost` is rewritten to `127.0.0.1`, because it can resolve to `::1` while the API listens on IPv4 only.

The value is rejected in these cases ([`src/config.ts`](src/config.ts), [tests](test/unit/config.test.ts)):

- It uses another scheme, such as `https`, or another host or spelling of a loopback address.
- It contains credentials, a path, a query, or a fragment.
- Its port is 0 or on the WHATWG Fetch "bad port" list, for example 22 or 6000.

A rejected value stops the server with exit code 1 and one line on stderr that names the variable and never repeats the value.

## Requests to the API

Requests use `node:http` with an agent that this package owns, not the global `fetch`. On Node 24.23.0 with `NODE_USE_ENV_PROXY=1` or `--use-env-proxy` and `HTTP_PROXY`, `fetch` sent loopback requests through the proxy. Proxy settings from the environment do not apply to the requests of this server.

The rules for each request are in [`src/api/client.ts`](src/api/client.ts):

- Redirects are not followed.
- The time budget runs from sending the request to the end of its body.
- Compression is not requested or decoded. A 2xx answer with a `content-encoding` other than `identity` is refused.
- A 2xx body over 16 MiB is refused. The limit counts the bytes as received.
- The body of a non-2xx answer is not read.

| Request | Time budget | Used by a tool |
| --- | --- | --- |
| `GET /agents` | 10 s | `list_agents` |
| `GET /repos/:id/pulls` | 60 s | Not yet |
| `GET /pulls/:id` | 30 s | Not yet |
| Other reads (repositories, runs, reviews, conventions) | 10 s | Not yet |
| `POST /pulls/:id/review` | 15 s | Not yet |

## Tools

### `list_agents`

It takes no arguments. Enabled agents come first, then agents sort by name. Example structured result:

```json
{
  "agents": [
    {
      "id": "agent-1",
      "name": "Security reviewer",
      "description": "Looks for injection and auth bugs.",
      "model": "claude-sonnet-4-5",
      "enabled": true,
      "avg_cost_usd": 0.0123
    }
  ],
  "total": 1,
  "omitted": 0,
  "cost_note": "avg_cost_usd: average of priced runs in 7 days; null means unknown."
}
```

Limits ([`src/tools/list-agents.ts`](src/tools/list-agents.ts), [tests](test/protocol/list-agents-format.test.ts)):

- At most 50 agents are shown.
- A description is cut to 200 code points, ending in `…`.
- The JSON of the result is at most 16,000 bytes. Whole agents are left out from the end of the list until it fits.
- `omitted` counts the agents that are not shown, and `total` counts all of them.
- `id`, `name`, and `model` have no length limit of their own. A very long one can push its agent, and every agent after it, out of the result.

The `next` field appears only when there is something to do. With no enabled agent it says to create or enable one in DevDigest Studio. With omitted agents it says to open DevDigest Studio for the rest.

### `get_blast_radius`

It takes `repo` and `pr` and returns an error result with this text:

> get_blast_radius is not implemented yet. No impact data was computed; do not treat this as no impact. Continue with run_agent_on_pr or get_findings.

(`run_agent_on_pr` and `get_findings` do not exist yet.)

## Secret withholding

`list_agents` checks the whole `id`, `name`, `description`, and `model` of each agent before any cut. A field that matches is replaced with `Withheld: possible secret. Open DevDigest Studio.`

This is content matching against a fixed list of formats ([`src/application/secret-filter.ts`](src/application/secret-filter.ts), [tests](test/unit/secret-filter.test.ts)). It lowers the chance of passing a secret to the client, but it does not guarantee that a result holds no secret. The list covers:

- PEM and PGP private key headers.
- GitHub, GitLab, npm, Slack, Stripe, and Google tokens or keys, `sk-` keys (OpenAI, Anthropic, OpenRouter), AWS access key IDs, and JWTs.
- Bearer credentials of at least 16 characters.
- A password in a URL, with or without a user name.
- A quoted value of at least 8 characters assigned to a name that ends in `password`, `passwd`, `secret`, `token`, `api_key`, `api-key`, `apikey`, `private_key`, `privatekey`, `connection_string`, or `connectionstring`, unless it is a known placeholder. Case is ignored, so `apiKey`, `x-api-key`, `privateKey`, and `connectionString` count too.

Known gaps that pass through unchanged:

- Names that do not end in a word from the list above, including the spellings `private-key` and `connection-string`.
- Unquoted values, such as an env file line, or a header in a shell command such as `curl -H "x-api-key: value"`, where the quotes surround the whole header and not the value.
- Backtick-quoted values.
- Typed declarations, such as `const password: string = "..."`.
- Escaped JSON, such as `{\"password\": \"...\"}`.
- Secrets with no fixed format, and quoted values shorter than 8 characters.
- URL passwords that contain a raw `/`, `?`, `#`, `"`, `<`, `>`, or white space.

## Errors you can see today

A failed `list_agents` call returns an error result with a fixed text, never API text. The texts are in [`src/tools/result.ts`](src/tools/result.ts).

| Text starts with | Cause | Next step |
| --- | --- | --- |
| `DevDigest is not reachable.` | No connection to `DEVDIGEST_API_URL` could be made. | Start the stack with `./scripts/dev.sh`. |
| `DevDigest did not return a complete response.` | The connection failed or closed before a complete answer, the answer was not usable HTTP (for example a 101), or the time budget ran out. | Check that DevDigest is still running, then call again. |
| `DevDigest failed with a server error.` | HTTP 5xx. | Run `pnpm db:migrate` and `pnpm db:seed` in `server/`. If it still fails, check the API log. |
| `DevDigest refused the host or origin of the request.` | HTTP 403. | Set `DEVDIGEST_API_URL` to `http://127.0.0.1:<port>` and restart the MCP server. |
| `DevDigest is limiting requests.` | HTTP 429. | Wait for the number of seconds in the text. It comes from `Retry-After`, or is 60. |
| `The API returned a response this server does not understand.` | A redirect, HTTP 404, invalid JSON, an unexpected shape, an encoded 2xx body, or a body over 16 MiB. | Another service may use the port, or the versions differ. Check `DEVDIGEST_API_URL` and rebuild `mcp/`. |
| `The call failed because of an internal error.` | Any other HTTP error status, or a defect in this server. | Check the API log and the MCP server's stderr. |

For a final answer with a non-2xx status, stderr gets one line with the status number only: `devdigest-mcp: the API answered with HTTP status <status>`. An internal error adds `devdigest-mcp: internal error (<error name>)`. Network failures, unusable answers such as a 101, and unreadable 2xx bodies are reported to the client without a status line.

## Try it

After changing code, run `npm run build` and start a new client session, because clients keep the old process.

MCP Inspector 1.0.7 in CLI mode works against the built command. Version 2.17.0 needs Node `^22.23.4 || ^24.22.1 || >=26.12.1`, so use 1.0.7 on older Node 22. It prints a deprecation notice.

```sh
npx @modelcontextprotocol/inspector@1.0.7 --cli node /abs/path/to/dev-digest/mcp/dist/index.js --method tools/list
```

Connect Claude Code for all your projects, and remove it again:

```sh
claude mcp add --scope user devdigest -- <abs-node> <abs-checkout>/mcp/dist/index.js
claude mcp remove --scope user devdigest
```

A Codex configuration is not verified yet.
