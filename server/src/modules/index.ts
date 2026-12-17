import type { FastifyPluginAsync } from 'fastify';
import { conventions } from './conventions/composition.js';
import settings from './settings/routes.js';
import repos from './repos/routes.js';
import { pulls } from './pulls/composition.js';
import { polling } from './polling/composition.js';
import workspace from './workspace/routes.js';
import agents from './agents/composition.js';
import { skills } from './skills/composition.js';
import { reviews } from './reviews/composition.js';
import repoIntel from './repo-intel/routes.js';
import { projectContext } from './project-context/composition.js';
import { blast } from './blast/composition.js';
import { onboarding } from './onboarding/composition.js';
import { brief } from './brief/composition.js';
import { evals } from './eval/composition.js';
import { ci } from './ci/composition.js';

/**
 * Module registry. Each feature module is a Fastify plugin in
 * `modules/<name>/routes.ts`. Registered here in one place.
 *
 * ADD A MODULE: create `modules/<name>/routes.ts` exporting a default Fastify
 * plugin, then add one import + one entry below. (We register statically rather
 * than via filesystem autoload so the same code path works under tsx, the
 * bundler, and vitest — native dynamic import() of .ts files is not portable.)
 *
 * This is the starter set. Each later milestone adds its own module here
 * (skills, intent/smart-diff, blast, brief/context/onboarding, eval/ci/hooks,
 * memory, plugins, …) without touching any other module or the shared schema.
 */
export const modules: Record<string, FastifyPluginAsync> = {
  settings,
  repos,
  pulls,
  polling,
  workspace,
  agents,
  skills,
  reviews,
  repoIntel,
  conventions,
  projectContext,
  blast,
  onboarding,
  brief,
  eval: evals,
  ci,
};
