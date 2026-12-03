import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const SELF = fileURLToPath(import.meta.url);
const SERVER_CONTRACTS = fileURLToPath(new URL('../server/src/vendor/shared/', import.meta.url));

export default defineConfig({
  plugins: [
    {
      // The contract drift test loads the server's Zod 3 contracts. Their `zod` is this
      // package's `zod3`, so the test also runs without server/node_modules. Every other
      // import of `zod` is untouched: a global alias would downgrade the MCP schemas too.
      name: 'server-contracts-use-zod3',
      enforce: 'pre',
      resolveId(source, importer) {
        if (source !== 'zod' || !importer?.startsWith(SERVER_CONTRACTS)) return null;
        return this.resolve('zod3', SELF, { skipSelf: true });
      },
    },
  ],
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
  },
});
