import assert from "node:assert/strict";
import test from "node:test";

import { WorkflowDocumentAnalysisService } from "../vscode/document-analysis.js";

const alphaSource = [
  "spec AlphaSpec",
  "status proposed",
  "requirements",
  "    R1  Alpha requirement",
  "        must preserve the shared source range",
  "        supersedes @spec.BetaSpec.R1",
  "",
].join("\n");

const betaSource = [
  "spec BetaSpec",
  "status proposed",
  "requirements",
  "    R1  Beta requirement",
  "        must retain its own distributed path",
  "",
].join("\n");

test("document features reuse one versioned codec analysis and source ranges", () => {
  let layoutParses = 0;
  let schemaDecodes = 0;
  const analyses = new WorkflowDocumentAnalysisService({
    onLayoutParse: () => layoutParses++,
    onSchemaDecode: () => schemaDecodes++,
  });
  const uri = "file:///repo/specs/a/Shared.spec";
  const first = analyses.analyze({
    uri,
    path: "specs/a/Shared.spec",
    version: 1,
    source: alphaSource,
  });

  assert.strictEqual(
    analyses.analyze({
      uri,
      path: "specs/a/Shared.spec",
      version: 1,
      source: alphaSource,
    }),
    first,
    "definition, hover, diagnostics, and tokens should share one analysis",
  );
  assert.equal(layoutParses, 1);
  assert.equal(schemaDecodes, 1);

  const declaration = first.declarations.find(({ id }) => id === "R1");
  const reference = first.references.find(
    ({ value }) => value === "@spec.BetaSpec.R1",
  );
  assert.deepEqual(declaration?.range, {
    start: { line: 3, character: 4 },
    end: { line: 3, character: 6 },
  });
  assert.deepEqual(reference?.range, {
    start: { line: 5, character: 19 },
    end: { line: 5, character: 36 },
  });
  assert.deepEqual(
    first.semanticTokens.find(({ line, character }) => line === 3 && character === 4),
    {
      line: 3,
      character: 4,
      length: 2,
      type: "type",
      modifier: "declaration",
    },
  );
  assert.deepEqual(first.hoverAt({ line: 3, character: 4 })?.range, declaration?.range);
  assert.ok(
    first.diagnostics.every(({ range }) => range.start.line < alphaSource.split("\n").length),
  );

  const edited = analyses.analyze({
    uri,
    path: "specs/a/Shared.spec",
    version: 2,
    source: `\n${alphaSource}`,
  });
  assert.notStrictEqual(edited, first);
  assert.equal(layoutParses, 2);
  assert.equal(schemaDecodes, 2);
  assert.deepEqual(
    edited.declarations.find(({ id }) => id === "R1")?.range,
    {
      start: { line: 4, character: 4 },
      end: { line: 4, character: 6 },
    },
  );

  const crlf = analyses.analyze({
    uri: "file:///repo/specs/z/Shared.spec",
    path: "specs/z/Shared.spec",
    version: 1,
    source: betaSource.replaceAll("\n", "\r\n"),
  });
  assert.equal(crlf.path, "specs/z/Shared.spec");
  assert.equal(crlf.model.name, "BetaSpec");
  assert.deepEqual(
    crlf.declarations.find(({ id }) => id === "R1")?.range,
    {
      start: { line: 3, character: 4 },
      end: { line: 3, character: 6 },
    },
  );
  assert.equal(layoutParses, 3);
  assert.equal(schemaDecodes, 3);
});
