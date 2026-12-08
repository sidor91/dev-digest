import type { BriefIntentFact } from '../application/ports.js';

/**
 * The pull request's Intent as the reviews module serves it
 * (`readPullIntent`), declared structurally so this adapter does not depend
 * on that module's types.
 */
export interface ServedIntent {
  status: 'not_generated' | 'ready' | 'incomplete' | 'unavailable';
  intent: string | null;
  in_scope: string[];
  out_of_scope: string[];
  risk_areas: string[];
}

/**
 * Maps the served Intent to the brief's Intent fact (plan D8): no stored
 * Intent, or one of another pull request revision, is `not_generated`; an
 * unavailable Intent is `unavailable`; a ready or incomplete Intent is given
 * with its text (the service treats empty text as not generated).
 */
export function intentFact(served: ServedIntent | undefined): BriefIntentFact {
  if (!served || served.status === 'not_generated') return { status: 'not_generated' };
  if (served.status === 'unavailable') return { status: 'unavailable' };
  return {
    status: 'ready',
    intent: {
      intent: served.intent ?? '',
      in_scope: served.in_scope,
      out_of_scope: served.out_of_scope,
      risk_areas: served.risk_areas,
    },
  };
}
