import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/node_modules/**", "**/dist/**", "**/.next/**", "**/.next-*/**", "**/next-env.d.ts", "test-results/**", "playwright-report/**", ".dev/**", ".superpowers/**", ".taste-skill/**", "docs/design/**/mockups/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  // jadectl (Task 35) ships as plain Node JavaScript.
  { files: ["packages/jadectl/**/*.js"], languageOptions: { globals: { process: "readonly", setTimeout: "readonly", URL: "readonly", fetch: "readonly", Response: "readonly", Headers: "readonly", console: "readonly" } } },
);
