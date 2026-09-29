import path from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig } from "@vscode/test-cli";

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

export default defineConfig({
  version: "1.139.1",
  files:
    process.env.SPEC_VSCODE_BENCH_FILES ??
    "workflow-vscode-editor-latency.test.js",
  extensionDevelopmentPath: path.resolve(
    process.env.SPEC_VSCODE_BENCH_EXTENSION ??
      path.join(repositoryRoot, "vscode"),
  ),
  workspaceFolder: path.join(
    repositoryRoot,
    "test/fixtures/vscode/input/repository",
  ),
  launchArgs: process.env.SPEC_VSCODE_BENCH_USER_DATA
    ? ["--user-data-dir", path.resolve(process.env.SPEC_VSCODE_BENCH_USER_DATA)]
    : [],
  mocha: {
    timeout: 60000,
  },
});
