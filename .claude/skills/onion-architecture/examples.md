# DevDigest examples

## Update an agent

The existing route handles `PUT /agents/:id`. It validates the body with Zod, resolves the workspace, and calls `AgentsService.update`. That service receives `Container` and constructs `AgentsRepository`. For a change that extracts this use case, keep the request schema, workspace scope, response mapping, and version history behavior at their respective boundaries. [Route](../../../server/src/modules/agents/routes.ts), [service](../../../server/src/modules/agents/service.ts), [repository](../../../server/src/modules/agents/repository.ts).

| File | Responsibility |
| --- | --- |
| `routes.ts` | Convert the validated patch and workspace context to a command. Map the result to the Agent DTO or the existing 404. |
| `application/update-agent.ts` | Own the update command and the persistence port. Use domain rules to distinguish a config change from an enabled-only update. |
| `infrastructure/agent-store.ts` | Apply the workspace-scoped change and write the snapshot when the version changes. When implementing an atomic update, use the same Drizzle transaction for the update and snapshot. Translate rows to the application result. |
| `composition.ts` | Construct the Drizzle adapter and inject it into the update use case. |

The following application contract shows the port shape for a small patch. Extend it with the supported fields when applying it to the full route.

```ts
interface UpdateAgentCommand {
  workspaceId: string;
  agentId: string;
  patch: { model?: string; enabled?: boolean };
}

type UpdateAgentResult =
  | { kind: 'not-found' }
  | { kind: 'updated'; agentId: string; model: string; enabled: boolean; version: number };

interface AgentConfigStore {
  updateConfig(command: UpdateAgentCommand): Promise<UpdateAgentResult>;
}
```

Import this port from the Drizzle adapter. Keep `Db`, inferred rows, and Zod HTTP contracts outside the application file. Unit-test the use case with a stub store. Cover workspace isolation and the version/snapshot pair in the database integration test. [Existing agent integration tests](../../../server/test/agents-versions.it.test.ts).

## Call the review engine

`reviewPullRequest(input)` receives an injected `LLMProvider` through `input.llm`. The server's composition root selects the provider. Preserve the existing port for a new provider, exercise engine behavior with a stub, and keep OpenAI-compatible SDK calls within the OpenRouter implementation. Use a provider adapter or the composition root when accessing the public barrel's concrete provider export. [Review use case](../../../reviewer-core/src/review/run.ts), [OpenRouter adapter](../../../reviewer-core/src/llm/openrouter.ts), [server wiring](../../../server/src/platform/container.ts).
