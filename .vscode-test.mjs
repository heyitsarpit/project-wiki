import path from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig } from "@vscode/test-cli";

const repositoryRoot = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  version: "1.139.1",
  files: "vscode/test/**/*.test.js",
  extensionDevelopmentPath: path.join(repositoryRoot, "vscode"),
  workspaceFolder: path.join(
    repositoryRoot,
    "test/fixtures/vscode/input/repository",
  ),
  mocha: {
    timeout: 30000,
  },
});
