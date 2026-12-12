import type { Db } from './client.js';
import { onboarding } from './schema.js';

/**
 * Demo onboarding tour for `acme/payments-api`, so the Onboarding Tour page shows
 * all five sections without a model call. The row mirrors the stored shape: the
 * header columns plus `json` with the five sections, which the store maps to the
 * shared `OnboardingTour`. Paths follow the seeded PR #482 files.
 */
const SEED_COMMIT_SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';

const ARCHITECTURE_SUMMARY = `**payments-api** is a small Fastify service that accepts payments and delivers webhooks.

- \`src/server.ts\` builds the app and registers the route modules under \`src/api/\`.
- \`src/middleware/ratelimit.ts\` applies a token-bucket limiter to the public endpoints.
- \`src/api/users.ts\` and \`src/api/public/webhooks.ts\` hold the request handlers.
- \`src/config.ts\` reads the environment once and is imported by most files.`;

const ARCHITECTURE_DIAGRAM = `flowchart LR
  client[Client] --> server[src/server.ts]
  server --> ratelimit[src/middleware/ratelimit.ts]
  ratelimit --> users[src/api/users.ts]
  ratelimit --> webhooks[src/api/public/webhooks.ts]
  server --> config[src/config.ts]
  users --> config
  webhooks --> config`;

export const SEED_TOUR_SECTIONS = {
  architecture: { summary_md: ARCHITECTURE_SUMMARY, diagram: ARCHITECTURE_DIAGRAM },
  critical_paths: [
    { path: 'src/config.ts', importers: 14, reason: 'Every module reads its settings from here.' },
    { path: 'src/server.ts', importers: 9, reason: 'Builds the app and registers all routes.' },
    {
      path: 'src/middleware/ratelimit.ts',
      importers: 6,
      reason: 'Guards the public endpoints against abuse.',
    },
    { path: 'src/api/users.ts', importers: 4, reason: 'Largest handler module, called on most requests.' },
    { path: 'src/api/public/webhooks.ts', importers: 3, reason: null },
  ],
  run_steps: [
    { folder: '', command: 'pnpm install', note: null, source_path: 'package.json' },
    {
      folder: '',
      command: 'cp .env.example .env',
      note: 'Fill in the Stripe test key before starting the API.',
      source_path: '.env.example',
    },
    {
      folder: '',
      command: 'docker compose up -d postgres redis',
      note: 'Starts the database and the rate-limit store.',
      source_path: 'docker-compose.yml',
    },
    { folder: '', command: 'pnpm dev', note: 'Serves the API on port 3000.', source_path: 'package.json' },
  ],
  reading_path: [
    { path: 'README.md', reason: 'Setup steps and the service overview.' },
    { path: 'src/config.ts', reason: 'Shows which settings the service needs.' },
    { path: 'src/server.ts', reason: 'The entry point that wires everything together.' },
    { path: 'src/middleware/ratelimit.ts', reason: 'The newest middleware and a short, self-contained read.' },
    { path: 'src/api/users.ts', reason: 'A typical handler with its database access.' },
    { path: 'src/api/public/webhooks.ts', reason: null },
  ],
  first_tasks: [
    {
      path: 'src/middleware/ratelimit.ts',
      line: 31,
      marker: 'TODO' as const,
      text: 'Move the bucket size and refill rate into config.',
    },
    {
      path: 'src/api/users.ts',
      line: 47,
      marker: 'FIXME' as const,
      text: 'The user list issues one query per user; load them with a single IN query.',
    },
    {
      path: 'src/api/public/webhooks.ts',
      line: 18,
      marker: 'TODO' as const,
      text: 'Retry failed deliveries with a backoff.',
    },
  ],
};

export async function seedOnboardingTour(db: Pick<Db, 'insert'>, repoId: string): Promise<void> {
  await db.insert(onboarding).values({
    repoId,
    commitSha: SEED_COMMIT_SHA,
    filesIndexed: 128,
    generatedAt: new Date('2026-12-01T09:00:00.000Z'),
    model: 'seed',
    tokensIn: 18240,
    tokensOut: 1130,
    costUsd: 0.0042,
    json: SEED_TOUR_SECTIONS,
  }).onConflictDoNothing({ target: onboarding.repoId });
}
