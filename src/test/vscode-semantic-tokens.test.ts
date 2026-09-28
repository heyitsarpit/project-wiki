import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { workflowSemanticTokenSpans } from "../vscode/semantic-tokens.js";

interface ExpectedSemanticTokenCase {
  readonly source: string;
  readonly artifactPath: string;
  readonly tokens: ReturnType<typeof workflowSemanticTokenSpans>;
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

  for (const item of expected) {
    const source = await readFile(`${fixtureRoot}/${item.source}`, "utf8");
    assert.deepEqual(
      workflowSemanticTokenSpans(source, item.artifactPath),
      item.tokens,
      item.source,
    );
  }
});
