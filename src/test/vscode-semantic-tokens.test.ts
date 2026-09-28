import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

import type { DocumentSemanticToken } from "../vscode/document-analysis.js";
import { WorkflowDocumentAnalysisService } from "../vscode/document-analysis.js";

interface ExpectedSemanticTokenCase {
  readonly source: string;
  readonly artifactPath: string;
  readonly tokens: readonly DocumentSemanticToken[];
}

const fixtureRoot = fileURLToPath(
  new URL("../../test/fixtures/vscode/input/semantic/", import.meta.url),
);
const expectedPath = new URL(
  "../../test/fixtures/vscode/expected/semantic-tokens.json",
  import.meta.url,
);

test("semantic token fixtures match exact declaration and reference spans", async () => {
  const expected = JSON.parse(
    await readFile(expectedPath, "utf8"),
  ) as ExpectedSemanticTokenCase[];
  const analyses = new WorkflowDocumentAnalysisService();

  for (const item of expected) {
    const source = await readFile(`${fixtureRoot}/${item.source}`, "utf8");
    const tokens = analyses.analyze({
      uri: `semantic-fixture:${encodeURIComponent(item.artifactPath)}`,
      path: item.artifactPath,
      version: 1,
      source,
    }).semanticTokens;
    assert.deepEqual(
      tokens,
      item.tokens,
      item.source,
    );
  }
});
