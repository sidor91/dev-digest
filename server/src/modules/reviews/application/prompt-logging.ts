import type { PromptSection } from '@devdigest/reviewer-core/domain/prompt-metadata.js';
import type { ModelCall } from '../domain/intent.js';

// Exact public IDs. Provider catalogs can also contain private models, and configured IDs are free text.
const PUBLIC_MODELS = new Set([
  'deepseek/deepseek-v4-flash', 'google/gemini-2.5-flash-lite', 'openai/gpt-4o-mini',
  'gpt-4.1', 'gpt-4.1-mini', 'gpt-4o', 'gpt-4o-mini', 'gpt-5', 'gpt-5.4',
  'claude-3-5-sonnet-latest', 'claude-3-5-haiku-latest', 'claude-3-opus-latest',
]);

export function promptLogModel(model: string): string {
  return PUBLIC_MODELS.has(model) ? model : 'custom';
}

export type ObserveModelCall = (call: ModelCall, sections: readonly PromptSection[]) => void;

type Operation = 'review' | 'intent';
type PromptAssemblyLog = ModelCall & {
  event: 'prompt_assembly';
  operation: Operation;
  correlation_id: string;
  sections: Omit<PromptSection, 'status'>[];
};

type VerbosePromptAssemblyLog = {
  event: 'prompt_assembly_verbose';
  operation: Operation;
  correlation_id: string;
  model: string;
  call_number: number;
  sections: PromptSection[];
};

export type WriteVerbosePromptLog = (entry: VerbosePromptAssemblyLog) => void;

export function createPromptAssemblyReporter(
  operation: Operation,
  correlationId: string,
  publish: (entry: PromptAssemblyLog, message: string) => void,
  writeVerbose?: WriteVerbosePromptLog,
): ObserveModelCall {
  let callNumber = 0;
  return (call, sections) => {
    const model = promptLogModel(call.model);
    const included = sections.filter(({ status }) => status !== 'omitted')
      .map(({ name, source, characters }) => ({ name, source, characters }));
    const entry: PromptAssemblyLog = {
      event: 'prompt_assembly', operation, correlation_id: correlationId, model,
      sections: included,
      estimated_tokens: call.estimated_tokens,
      blocks: call.blocks,
      source_ids: call.source_ids,
    };
    const description = included.map(({ name, source, characters }) => `${name} (${source}, ${characters} chars)`).join(', ');
    const label = operation === 'intent' ? 'Intent model call' : 'Model call';
    publish(entry, `${label}: ${model} · ${correlationId} · ${description}`);
    writeVerbose?.({
      event: 'prompt_assembly_verbose', operation, correlation_id: correlationId, model,
      call_number: ++callNumber,
      sections: sections.map(({ name, source, characters, status }) => ({ name, source, characters, status })),
    });
  };
}
