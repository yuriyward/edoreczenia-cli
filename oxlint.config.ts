import { defineConfig } from "oxlint";
import antiSlop from "ultracite/oxlint/anti-slop";
import core from "ultracite/oxlint/core";

export default defineConfig({
  extends: [core, antiSlop],
  ignorePatterns: core.ignorePatterns ?? [],
  jsPlugins: ["oxlint-plugin-complexity"],
  overrides: [
    {
      files: ["src/protocol.ts"],
      // Keep JSON boundary parsing in this module.
      rules: {
        "anti-slop/no-runtime-typeof": "off",
        "anti-slop/no-unknown-parameters": "off",
      },
    },
    {
      files: ["src/protocol.ts"],
      rules: {
        "anti-slop/no-unknown-returns": "off",
        "anti-slop/no-unsafe-dictionary-type": "off",
      },
    },
    {
      files: ["tests/auth.test.ts", "tests/letters.test.ts"],
      // Keep assertions next to the command they exercise.
      rules: {
        "eslint/no-bitwise": "off",
        "unicorn/no-await-expression-member": "off",
      },
    },
  ],
  rules: {
    "complexity/complexity": ["error", { cognitive: 15 }],
  },
});
