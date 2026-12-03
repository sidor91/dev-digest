import { z } from 'zod';

// Only the consumed fields. Zod strips the rest, so prompts and provider
// settings never leave the adapter.
export const agentListSchema = z.array(
  z.object({
    id: z.string(),
    name: z.string(),
    description: z.string(),
    model: z.string(),
    enabled: z.boolean(),
    stats_7d: z.object({ avg_cost_usd: z.number().nullable() }),
  }),
);

export type AgentList = z.infer<typeof agentListSchema>;
