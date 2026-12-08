import type { BriefPromptInput } from '../domain/facts.js';
import type { BriefBlastDegradedReason, BriefInputs, BriefMissingReason, BriefPromptResult } from './ports.js';

/**
 * Which inputs a brief was written from and which it lacked (AC-28, AC-29;
 * plan D8). A fact the readers did not supply is missing with its reason; a
 * supplied fact is used when its block was sent (`cut` when shortened) and
 * missing `over_budget` when the budget left it out.
 */

/** What the readers supplied for each input, before the budget. */
export interface BriefFactAvailability {
  intent: 'given' | 'not_generated' | 'unavailable';
  diffStats: 'given' | 'unavailable' | 'none';
  blast: { status: 'given'; degradedReason: BriefBlastDegradedReason | null } | { status: 'unavailable' };
  linkedIssue: 'given' | 'unavailable' | 'none';
  findings: 'given' | 'unavailable' | 'none';
  /** Attached documents in prompt order (path ascending); `read` false when the text could not be read. */
  documents: { path: string; read: boolean }[] | 'unavailable';
}

export function briefInputs(
  availability: BriefFactAvailability,
  prompt: Pick<BriefPromptResult, 'included' | 'omitted'>,
): BriefInputs {
  const inputs: BriefInputs = { used: [], missing: [] };
  const included = new Map(prompt.included.map((part) => [part.input, part.cut] as const));
  const omitted = new Set(prompt.omitted);

  /** A supplied fact: used when sent, over budget when left out. Returns whether it was sent. */
  const given = (input: BriefPromptInput): boolean => {
    const cut = included.get(input);
    if (cut !== undefined) {
      inputs.used.push({ input, cut });
      return true;
    }
    // A supplied fact always has a block, so it is either sent or left out.
    inputs.missing.push({ input, reason: omitted.has(input) ? 'over_budget' : 'unavailable' });
    return false;
  };
  const lacking = (input: BriefPromptInput | 'documents', reason: BriefMissingReason) =>
    inputs.missing.push({ input, reason });

  if (availability.intent === 'given') given('intent');
  else lacking('intent', availability.intent);

  if (availability.diffStats === 'given') given('diff_stats');
  else lacking('diff_stats', availability.diffStats);

  if (availability.blast.status === 'given') {
    // A degraded map is still given to the model and also named degraded (Q3).
    if (given('blast_radius') && availability.blast.degradedReason !== null) {
      lacking('blast_radius', `degraded:${availability.blast.degradedReason}`);
    }
  } else {
    lacking('blast_radius', 'unavailable');
  }

  given('description');

  if (availability.linkedIssue === 'given') given('linked_issue');
  else lacking('linked_issue', availability.linkedIssue);

  if (availability.findings === 'given') given('findings');
  else lacking('findings', availability.findings);

  if (availability.documents === 'unavailable') {
    lacking('documents', 'unavailable');
  } else if (availability.documents.length === 0) {
    lacking('documents', 'none');
  } else {
    for (const doc of availability.documents) {
      if (doc.read) given(`document:${doc.path}`);
      else lacking(`document:${doc.path}`, 'unavailable');
    }
  }
  return inputs;
}
