import { defineConfig } from "vite-plus";

export default defineConfig({
  fmt: {
    printWidth: 80,
    // Preserve the proposal table layout and byte-exact Markdown round-trip fixtures.
    ignorePatterns: [
      "design/grammar-and-cli-proposal.md",
      "src/language/generated/**",
      "test/fixtures/expected/markdown-preservation.md",
      "test/fixtures/input/markdown-preservation.md",
    ],
  },
  lint: {
    ignorePatterns: ["src/language/generated/**"],
    plugins: ["typescript"],
    options: {
      typeAware: true,
      typeCheck: true,
    },
    overrides: [
      {
        files: ["src/**/*.test.ts"],
        rules: {
          "typescript/no-floating-promises": "off",
        },
      },
    ],
  },
});
