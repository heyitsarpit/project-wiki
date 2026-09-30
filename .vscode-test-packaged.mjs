import path from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.dirname(fileURLToPath(import.meta.url));

export default {
  tests: [
    {
      version: "1.139.1",
      files: "vscode/test/suite/extension.test.js",
      extensionDevelopmentPath: path.join(
        repositoryRoot,
        "vscode/test/harness",
      ),
      installExtensions: [
        path.join(
          repositoryRoot,
          ".vscode-test/workflow-language-support.vsix",
        ),
      ],
      workspaceFolder: "design/workflow-exercise",
      skipExtensionDependencies: true,
      mocha: { timeout: 30000 },
    },
  ],
};
