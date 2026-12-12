// Vitest config for the unit-testing skill evals. It runs a test that an eval
// run wrote next to its fixture, outside any package, with the server's
// dependencies. run.sh sets the paths below.
import path from 'node:path';

const nodeModules = process.env.EVAL_NODE_MODULES;
const repoRoot = process.env.EVAL_REPO_ROOT;

if (!nodeModules || !repoRoot) {
  throw new Error('Start the evals through eval-harness/run.sh');
}

export default {
  resolve: {
    alias: {
      vitest: path.join(nodeModules, 'vitest'),
      zod: path.join(nodeModules, 'zod'),
      '@devdigest/shared': path.join(repoRoot, 'server/src/vendor/shared'),
    },
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['**/*.test.ts'],
    exclude: ['**/node_modules/**'],
  },
};
