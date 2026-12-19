import { z } from 'zod';
import type { LLMProvider } from '@devdigest/shared';

export const TriageSchema = z.object({
  items: z.array(
    z.object({
      title: z.string().min(1),
      severity: z.enum(['low', 'medium', 'high']),
      file: z.string(),
    }),
  ),
});

export type TriageItem = z.infer<typeof TriageSchema>['items'][number];

const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 } as const;

export async function triageFindings(
  llm: LLMProvider,
  model: string,
  diff: string,
): Promise<TriageItem[]> {
  if (diff.trim() === '') {
    return [];
  }
  const result = await llm.completeStructured({
    model,
    schema: TriageSchema,
    schemaName: 'FindingTriage',
    messages: [
      { role: 'system', content: 'Triage the review findings in this diff by severity.' },
      { role: 'user', content: diff },
    ],
    temperature: 0,
  });
  const seen = new Set<string>();
  return result.data.items
    .filter((item) => {
      const key = `${item.file}:${item.title}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
}
