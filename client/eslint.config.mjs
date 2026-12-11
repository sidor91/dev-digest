// ESLint for the client. Next.js rules plus a few structure rules that keep
// components readable. Existing structure violations are listed in
// eslint-suppressions.json; new ones fail `pnpm lint`. See README.md#code-style.
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { FlatCompat } from "@eslint/eslintrc";
import prettier from "eslint-config-prettier/flat";

const compat = new FlatCompat({ baseDirectory: dirname(fileURLToPath(import.meta.url)) });

const config = [
  { ignores: [".next/**", "node_modules/**", "next-env.d.ts"] },
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  // Turns off the rules that Prettier owns, such as line length and quotes.
  prettier,
  {
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", destructuredArrayIgnorePattern: "^_" },
      ],
      "react-hooks/exhaustive-deps": "error",
      "no-nested-ternary": "error",
      complexity: ["error", 15],
      "max-depth": ["error", 4],
      "max-lines-per-function": ["error", { max: 150, skipBlankLines: true, skipComments: true }],
    },
  },
  // A describe block is long by nature; size limits apply to product code.
  {
    files: ["**/*.test.ts", "**/*.test.tsx"],
    rules: { complexity: "off", "max-lines-per-function": "off" },
  },
];

export default config;
