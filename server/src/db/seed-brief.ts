import type { PrBrief } from '@devdigest/shared';
import type { Db } from './client.js';
import { prBrief } from './schema.js';

/**
 * Demo PR Brief for `acme/payments-api` #482, so the Overview tab shows a
 * summary, Risk areas, and Review focus without a model call (AC-50, plan D15).
 * `head_sha` is the seeded head, so the brief is not out of date. The seeded
 * files have no patch, so the only lines a generation could keep are the start
 * lines of the seeded findings (`src/config.ts:12`, `src/api/users.ts:45`); the
 * Review focus sits on exactly those, and every risk cites seeded files only.
 */
export const SEED_PR_BRIEF: PrBrief = {
  summary:
    'Adds a token-bucket rate limiter to the public API endpoints. The middleware approach is sound, but a Stripe secret key is committed in plaintext in src/config.ts and the user list endpoint runs an N+1 query that the new limiter makes more costly. Fix both before merge.',
  risks: {
    risks: [
      {
        kind: 'security',
        title: 'Secret key committed in config',
        explanation:
          'src/config.ts holds a literal live Stripe secret key. Anyone with read access to the repository can use it; move it to an environment variable and rotate the key.',
        severity: 'high',
        file_refs: ['src/config.ts'],
      },
      {
        kind: 'auth',
        title: 'Public endpoint access rules changed',
        explanation:
          'The new middleware decides which unauthenticated requests reach the public endpoints, including the webhook receiver. Check that a rejected request never runs the handler.',
        severity: 'medium',
        file_refs: ['src/middleware/ratelimit.ts', 'src/api/public/webhooks.ts'],
      },
      {
        kind: 'performance',
        title: 'N+1 query under the new limiter',
        explanation:
          'The user list endpoint issues one query per user, so every allowed request costs more database round trips than before.',
        severity: 'medium',
        file_refs: ['src/api/users.ts'],
      },
    ],
  },
  review_focus: [
    { file: 'src/config.ts', line: 12, reason: 'live Stripe key (sk_live_…) committed in plaintext' },
    { file: 'src/api/users.ts', line: 45, reason: 'N+1 query, one lookup per user, hit harder under the new limiter' },
  ],
  intent: null,
  // A degraded, empty map: the seeded repository has no index, so a real generation
  // records it exactly so, as used and also missing `degraded:no_data` (plan Q3).
  blast: {
    changed_symbols: [],
    downstream: [],
    summary: '0 symbols \u00b7 0 callers \u00b7 0 endpoints \u00b7 0 crons',
    degraded: true,
    reason: 'no_data',
    link_sha: 'a1b2c3d4e5f6',
  },
  history: { history: [] },
  inputs: {
    used: [
      { input: 'diff_stats', cut: false },
      { input: 'blast_radius', cut: false },
      { input: 'description', cut: false },
      { input: 'findings', cut: false },
    ],
    missing: [
      { input: 'intent', reason: 'not_generated' },
      { input: 'blast_radius', reason: 'degraded:no_data' },
      { input: 'linked_issue', reason: 'none' },
      { input: 'documents', reason: 'none' },
    ],
  },
  head_sha: 'a1b2c3d4e5f6',
  generated_at: '2026-12-08T09:00:00.000Z',
  model: 'seed',
  tokens_in: 8200,
  tokens_out: 1300,
  cost_usd: 0.014,
};

/** Stores the demo brief unless the pull request already has one, so a generated brief survives a reseed. */
export async function seedPrBrief(db: Pick<Db, 'insert'>, prId: string): Promise<void> {
  await db.insert(prBrief).values({ prId, json: SEED_PR_BRIEF }).onConflictDoNothing({ target: prBrief.prId });
}
