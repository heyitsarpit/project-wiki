import assert from "node:assert/strict";
import test from "node:test";

import { WorkflowDocumentAnalysisService } from "../vscode/document-analysis.js";

const alphaSource = [
  "spec AlphaSpec",
  "status proposed",
  "requirements",
  "    R1  Alpha requirement",
  "        must preserve the shared source range",
  "        supersedes [@spec.BetaSpec.R1]",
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
    start: { line: 5, character: 20 },
    end: { line: 5, character: 37 },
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
  assert.ok(crlf.artifactKind === "spec");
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

test("declaration ranges stay on the identifier when artifact text repeats its ID", () => {
  const analysis = new WorkflowDocumentAnalysisService().analyze({
    uri: "file:///repo/workflow/plans/R1.plan",
    path: "workflow/plans/R1.plan",
    version: 1,
    source: [
      "plan R1",
      "    title R1 appears again here",
      "    status active",
      "    outcomes",
      "        O1 Outcome one",
      "",
    ].join("\n"),
  });

  assert.deepEqual(analysis.declarations.find(({ id }) => id === "R1")?.range, {
    start: { line: 0, character: 5 },
    end: { line: 0, character: 7 },
  });
  assert.deepEqual(analysis.semanticTokens[0], {
    line: 0,
    character: 5,
    length: 2,
    type: "type",
    modifier: "declaration",
  });
});

test("diagnostic ranges preserve exact LF and CRLF source positions", () => {
  const service = new WorkflowDocumentAnalysisService();
  const source = "plan Broken\n  title\n";
  const lf = service.analyze({
    uri: "file:///repo/workflow/plans/Broken.plan",
    path: "workflow/plans/Broken.plan",
    version: 1,
    source,
  });
  const crlf = service.analyze({
    uri: "file:///repo/workflow/plans/Broken-crlf.plan",
    path: "workflow/plans/Broken.plan",
    version: 1,
    source: source.replaceAll("\n", "\r\n"),
  });

  assert.ok(lf.diagnostics.length > 0);
  assert.deepEqual(
    crlf.diagnostics.map(({ range }) => range),
    lf.diagnostics.map(({ range }) => range),
  );
  assert.deepEqual(lf.diagnostics[0]?.range, {
    start: { line: 1, character: 0 },
    end: { line: 1, character: 7 },
  });
});

test("reference styling includes codec-admitted references but excludes prose mentions", () => {
  const source = [
    "spec Styled",
    "status proposed",
    "basis inferred",
    "location tests",
    "requirements",
    "    R1 Requirement repeats R1 in its title",
    "        source The prior item @spec.Other.R2 is prose.",
    "        must Keep stable requirement wording.",
    "        supersedes [@spec.Other.R2]",
    "",
  ].join("\n");
  const analysis = new WorkflowDocumentAnalysisService().analyze({
    uri: "file:///repo/specs/Styled.spec",
    path: "specs/Styled.spec",
    version: 1,
    source,
  });

  assert.deepEqual(
    analysis.references.map(({ value, range }) => ({
      value,
      line: range.start.line,
      character: range.start.character,
    })),
    [{ value: "@spec.Other.R2", line: 8, character: 20 }],
  );
  assert.deepEqual(
    analysis.semanticTokens.map(({ line, character, type }) => ({
      line,
      character,
      type,
    })).filter(({ type }) => type === "variable"),
    [{ line: 8, character: 20, type: "variable" }],
  );
});
