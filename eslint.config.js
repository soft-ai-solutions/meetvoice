import js from "@eslint/js";
import globals from "globals";

export default [
  {
    ignores: ["builds/", "node_modules/", "dist/", "release/", "vendor/", ".archive/"],
  },
  js.configs.recommended,
  {
    files: ["src/**/*.mjs", "extension/*.{js,mjs}"],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "module",
      globals: { ...globals.browser, ...globals.webextensions },
    },
    rules: {
      "no-console": ["error", { allow: ["warn", "error"] }],
      "no-debugger": "error",
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-new-func": "error",
      "no-restricted-properties": [
        "error",
        { property: "innerHTML", message: "Use textContent / DOM nodes." },
        { property: "outerHTML", message: "Use textContent / DOM nodes." },
        { property: "insertAdjacentHTML", message: "Use DOM nodes." },
      ],
      eqeqeq: "error",
      "prefer-const": "error",
    },
  },
  {
    files: ["extension/capture-worklet-entry.mjs"],
    languageOptions: { globals: { ...globals.audioWorklet } },
  },
  {
    files: ["scripts/**/*.mjs", "test/**/*.mjs", "*.config.{js,mjs}", "eslint.config.js"],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: "module",
      globals: { ...globals.node },
    },
  },
  {
    // Bodies of page.evaluate run in the extension page, and unit tests put browser objects in place.
    files: ["test/**/*.mjs"],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser, ...globals.webextensions },
    },
  },
  {
    files: ["playwright.silent.cjs"],
    languageOptions: { sourceType: "commonjs", globals: { ...globals.node, ...globals.browser } },
  },
];
