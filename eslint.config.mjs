import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Generated deployment output (OpenNext / Freebuff Sites) and local
    // preview captures. These are bundles, not source: linting them is
    // meaningless and exhausts the heap on a full `npm run lint`.
    ".open-next/**",
    "freebuff-sites-build/**",
    "artifacts/**",
  ]),
]);

export default eslintConfig;
