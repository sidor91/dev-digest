# `devdigest-mcp`

Local [MCP](https://modelcontextprotocol.io) server over the DevDigest API. It lets a coding agent in any local project see your reviewer agents. Running a review and reading findings are planned.

It is a standalone package with its own `package.json` and shares no code with the other packages at runtime.

## What works

The command serves MCP over stdio with two tools:

- `list_agents` returns the reviewer agents configured in DevDigest (`GET /agents`).
- `get_blast_radius` is a stub. It always returns an error and sends no request.

Not available yet: running a review, reading findings, and reading conventions. The server instructions already name some of these steps. Output size limits and secret filtering are not implemented either, and agent names and descriptions are passed to the client as they are.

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

## Configuration

The server reads one variable and no `.env` files.

| Variable | Default | Meaning |
| --- | --- | --- |
| `DEVDIGEST_API_URL` | `http://127.0.0.1:3001` | Base URL of the local DevDigest API. |

The value must be an `http` origin on `127.0.0.1`, `localhost`, or `[::1]`, with an optional port. It is rejected if it uses `https` or another host, or contains credentials, a path, a query, or a fragment. A rejected value stops the server with exit code 1 and one line on stderr that names the variable and never repeats the value. Redirects from the API are not followed.

## Tools

`list_agents` takes no arguments. Enabled agents come first, then agents sort by name. Example structured result:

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

When no agent is enabled, the result also has a `next` field that tells the user to enable one in DevDigest Studio.

`get_blast_radius` takes `repo` and `pr` and returns an error result with this text:

> get_blast_radius is not implemented yet. No impact data was computed; do not treat this as no impact. Continue with run_agent_on_pr or get_findings.

(`run_agent_on_pr` and `get_findings` do not exist yet.)

## Errors you can see today

A failed `list_agents` call returns an error result with a fixed text, never API text:

| Meaning | Cause |
| --- | --- |
| DevDigest is not reachable | Nothing answers at `DEVDIGEST_API_URL`. Start the stack with `./scripts/dev.sh`. |
| The API returned a response this server does not understand | A redirect, invalid JSON, or an unexpected shape. Another service may use the port, or the versions differ. Check `DEVDIGEST_API_URL` and rebuild. |
| The call failed because of an internal error | Any other HTTP error status or a defect in this server. Check the API log and the server's stderr. |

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
