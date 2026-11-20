import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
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
    path: "wiki/specs/a/Shared.spec",
    version: 1,
    source: alphaSource,
  });

  assert.strictEqual(
    analyses.analyze({
      uri,
      path: "wiki/specs/a/Shared.spec",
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
    first.semanticTokens.find(
      ({ line, character }) => line === 3 && character === 4,
    ),
    {
      line: 3,
      character: 4,
      length: 2,
      type: "type",
      modifier: "declaration",
    },
  );
  assert.deepEqual(
    first.hoverAt({ line: 3, character: 4 })?.range,
    declaration?.range,
  );
  assert.ok(
    first.diagnostics.every(
      ({ range }) => range.start.line < alphaSource.split("\n").length,
    ),
  );

  const edited = analyses.analyze({
    uri,
    path: "wiki/specs/a/Shared.spec",
    version: 2,
    source: `\n${alphaSource}`,
  });
  assert.notStrictEqual(edited, first);
  assert.equal(layoutParses, 2);
  assert.equal(schemaDecodes, 2);
  assert.deepEqual(edited.declarations.find(({ id }) => id === "R1")?.range, {
    start: { line: 4, character: 4 },
    end: { line: 4, character: 6 },
  });

  const crlf = analyses.analyze({
    uri: "file:///repo/specs/z/Shared.spec",
    path: "wiki/specs/z/Shared.spec",
    version: 1,
    source: betaSource.replaceAll("\n", "\r\n"),
  });
  assert.equal(crlf.path, "wiki/specs/z/Shared.spec");
  assert.ok(crlf.artifactKind === "spec");
  assert.equal(crlf.model.name, "BetaSpec");
  assert.deepEqual(crlf.declarations.find(({ id }) => id === "R1")?.range, {
    start: { line: 3, character: 4 },
    end: { line: 3, character: 6 },
  });
  assert.equal(layoutParses, 3);
  assert.equal(schemaDecodes, 3);
});

test("version-only changes reuse the exact-source codec projection with a new wrapper", () => {
  let layoutParses = 0;
  let schemaDecodes = 0;
  let wrappers = 0;
  const analyses = new WorkflowDocumentAnalysisService({
    onLayoutParse: () => layoutParses++,
    onSchemaDecode: () => schemaDecodes++,
    onAnalysis: () => wrappers++,
  });
  const input = {
    uri: "file:///repo/specs/Versioned.spec",
    path: "wiki/specs/Versioned.spec",
    source: [
      "spec Versioned",
      "status proposed",
      "basis inferred",
      "location tests",
      "",
    ].join("\n"),
  };
  const versionOne = analyses.analyze({ ...input, version: 1 });
  const versionTwo = analyses.analyze({ ...input, version: 2 });

  assert.notStrictEqual(versionTwo, versionOne);
  assert.equal(versionOne.version, 1);
  assert.equal(versionTwo.version, 2);
  assert.equal(versionTwo.source, versionOne.source);
  assert.equal(wrappers, 2, "each document version receives its own wrapper");
  assert.equal(layoutParses, 1, "identical source reuses its codec layout");
  assert.equal(schemaDecodes, 1, "identical source reuses its codec model");
});

test("declaration ranges stay on the identifier when artifact text repeats its ID", () => {
  const analysis = new WorkflowDocumentAnalysisService().analyze({
    uri: "file:///repo/wiki/plans/R1.plan",
    path: "wiki/plans/R1.plan",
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
    uri: "file:///repo/wiki/plans/Broken.plan",
    path: "wiki/plans/Broken.plan",
    version: 1,
    source,
  });
  const crlf = service.analyze({
    uri: "file:///repo/wiki/plans/Broken-crlf.plan",
    path: "wiki/plans/Broken.plan",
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

test("reference styling includes prose mentions but excludes inline code", () => {
  const source = [
    "spec Styled",
    "status proposed",
    "basis inferred",
    "location tests",
    "requirements",
    "    R1 Requirement repeats R1 in its title",
    "        source The prior item @spec.Other.R2 is prose.",
    "        must Keep `@spec.Other.R2` out of styled prose.",
    "        supersedes [@spec.Other.R2]",
    "",
  ].join("\n");
  const analysis = new WorkflowDocumentAnalysisService().analyze({
    uri: "file:///repo/specs/Styled.spec",
    path: "wiki/specs/Styled.spec",
    version: 1,
    source,
  });

  assert.deepEqual(
    analysis.references.map(({ value, range }) => ({
      value,
      line: range.start.line,
      character: range.start.character,
    })),
    [
      { value: "@spec.Other.R2", line: 6, character: 30 },
      { value: "@spec.Other.R2", line: 8, character: 20 },
    ],
  );
  assert.deepEqual(
    analysis.semanticTokens
      .map(({ line, character, type }) => ({
        line,
        character,
        type,
      }))
      .filter(({ type }) => type === "workflowReference"),
    [
      { line: 6, character: 30, type: "workflowReference" },
      { line: 8, character: 20, type: "workflowReference" },
    ],
  );
});

test("Plan verification objects use declaration, hover, and token ranges", () => {
  const source = [
    "plan Verification",
    "title   Verification strategy",
    "goal",
    "    Keep a clear goal.",
    "verification",
    "    V1  Run the focused workflow checks.",
    "    V2  Confirm the generated workspace view.",
    "",
  ].join("\n");
  const analysis = new WorkflowDocumentAnalysisService().analyze({
    uri: "file:///repo/wiki/plans/Verification.plan",
    path: "wiki/plans/Verification.plan",
    version: 1,
    source,
  });

  assert.ok(analysis.artifactKind === "plan");
  assert.deepEqual(analysis.diagnostics, []);
  assert.deepEqual(
    analysis.model.verification.map(({ id, title }) => ({ id, title })),
    [
      { id: "V1", title: "Run the focused workflow checks." },
      { id: "V2", title: "Confirm the generated workspace view." },
    ],
  );
  assert.deepEqual(
    analysis.declarations.map(({ id, kind }) => ({ id, kind })),
    [
      { id: "Verification", kind: "plan" },
      { id: "V1", kind: "verification" },
      { id: "V2", kind: "verification" },
    ],
  );
  assert.deepEqual(analysis.references, []);
  assert.deepEqual(
    analysis.semanticTokens.map(({ line, character, length, modifier }) => ({
      line,
      character,
      length,
      modifier,
    })),
    [
      {
        line: 0,
        character: 5,
        length: "Verification".length,
        modifier: "declaration",
      },
      { line: 5, character: 4, length: 2, modifier: "declaration" },
      { line: 6, character: 4, length: 2, modifier: "declaration" },
    ],
  );
  const verification = analysis.declarations.find(({ id }) => id === "V1");
  assert.deepEqual(
    analysis.hoverAt({ line: 5, character: 4 })?.range,
    verification?.range,
  );
  assert.match(
    analysis.contentForDeclaration(verification!) ?? "",
    /V1  Run the focused workflow checks\./,
  );
});

test("qualified Plan verification groups retain V-member reference ranges", () => {
  const source = [
    "phase RebuildWorkflow",
    "title   Verification references",
    "tasks",
    "    T1",
    "        title Test a verification link",
    "        status open",
    "        priority high",
    "        derives_from [@plan.Verification.{V1, V2}]",
    "",
  ].join("\n");
  const analysis = new WorkflowDocumentAnalysisService().analyze({
    uri: "file:///repo/wiki/tasks/RebuildWorkflow/P1.task",
    path: "wiki/tasks/RebuildWorkflow/P1.task",
    version: 1,
    source,
  });
  const lineNumber = 7;
  const line = source.split("\n")[lineNumber]!;

  assert.deepEqual(
    analysis.references.map(({ value, range }) => ({
      value,
      start: range.start,
      end: range.end,
    })),
    [
      {
        value: "@plan.Verification.V1",
        start: { line: lineNumber, character: line.indexOf("V1") },
        end: { line: lineNumber, character: line.indexOf("V1") + 2 },
      },
      {
        value: "@plan.Verification.V2",
        start: { line: lineNumber, character: line.indexOf("V2") },
        end: { line: lineNumber, character: line.indexOf("V2") + 2 },
      },
    ],
  );
});

test("root and owner invariant declarations share editor ranges and reference styling", () => {
  const source = [
    "spec RootInvariants",
    "status proposed",
    "basis inferred",
    "location tests",
    "requirements",
    "    R1 Requirement one",
    "        source focused test",
    "        must preserve this behavior",
    "invariants",
    "    I1 module-wide invariant [@R1]",
    "owner Service",
    "    lifetime one service",
    "    invariants",
    "        I2 service invariant [@R1]",
    "coverage",
    "    @R1   enforced_by [@I1, @I2], through both invariants",
    "",
  ].join("\n");
  const analysis = new WorkflowDocumentAnalysisService().analyze({
    uri: "file:///repo/specs/RootInvariants.spec",
    path: "wiki/specs/RootInvariants.spec",
    version: 1,
    source,
  });
  const declarations = new Map(
    analysis.declarations.map((declaration) => [declaration.id, declaration]),
  );
  const moduleInvariant = declarations.get("I1");
  const ownerInvariant = declarations.get("I2");

  assert.deepEqual(moduleInvariant?.range, {
    start: { line: 9, character: 4 },
    end: { line: 9, character: 6 },
  });
  assert.deepEqual(ownerInvariant?.range, {
    start: { line: 13, character: 8 },
    end: { line: 13, character: 10 },
  });
  assert.deepEqual(
    analysis.semanticTokens
      .filter(({ modifier }) => modifier === "declaration")
      .map(({ line, character, length }) => ({ line, character, length })),
    [
      { line: 0, character: 5, length: "RootInvariants".length },
      { line: 5, character: 4, length: 2 },
      { line: 9, character: 4, length: 2 },
      { line: 13, character: 8, length: 2 },
    ],
  );
  assert.deepEqual(
    analysis.references
      .filter(({ value }) => value === "@I1" || value === "@I2")
      .map(({ value, range }) => ({
        value,
        start: range.start,
        end: range.end,
      })),
    [
      {
        value: "@I1",
        start: { line: 15, character: 23 },
        end: { line: 15, character: 26 },
      },
      {
        value: "@I2",
        start: { line: 15, character: 28 },
        end: { line: 15, character: 31 },
      },
    ],
  );
  assert.deepEqual(
    analysis.hoverAt({ line: 9, character: 4 })?.range,
    moduleInvariant?.range,
  );
  assert.deepEqual(
    analysis.semanticTokens
      .filter(({ type }) => type === "workflowReference")
      .map(({ line, character }) => ({ line, character })),
    [
      { line: 9, character: 30 },
      { line: 13, character: 30 },
      { line: 15, character: 4 },
      { line: 15, character: 23 },
      { line: 15, character: 28 },
    ],
  );
});

test("every field of a one-line coverage entry carries its own reference ranges", () => {
  const source = [
    "spec Fields",
    "status proposed",
    "basis inferred",
    "location tests",
    "requirements",
    "    R1 Requirement one",
    "        source focused test",
    "        must preserve this behavior",
    "open",
    "    Q1 still unproven",
    "invariants",
    "    I1 module-wide invariant [@R1]",
    "coverage",
    "    @R1   enforced_by [@I1], the I1 check    open_by [@Q1]",
    "",
  ].join("\n");
  const analysis = new WorkflowDocumentAnalysisService().analyze({
    uri: "file:///repo/specs/Fields.spec",
    path: "wiki/specs/Fields.spec",
    version: 1,
    source,
  });
  const line = source.split("\n")[13]!;
  assert.deepEqual(
    analysis.references
      .filter(({ range }) => range.start.line === 13)
      .map(({ value, range }) => [value, range.start.character]),
    [
      ["@R1", 4],
      ["@I1", line.indexOf("@I1")],
      ["@Q1", line.indexOf("@Q1")],
    ],
  );
});

test("Spec derives_from brace groups and prose mentions exclude inline code", () => {
  const source = [
    "spec Child",
    "status proposed",
    "basis inferred",
    "location tests",
    "derives_from [@spec.Parent.{R1,R2}]",
    "    Related text repeats @spec.Parent.R1 and `@spec.Parent.R2`.",
    "",
  ].join("\n");
  const analysis = new WorkflowDocumentAnalysisService().analyze({
    uri: "file:///repo/specs/Child.spec",
    path: "wiki/specs/Child.spec",
    version: 1,
    source,
  });
  const group = "@spec.Parent.{R1,R2}";
  const groupStart = source.split("\n")[4]!.indexOf(group);

  assert.deepEqual(
    analysis.references.map(({ target, range }) => ({
      target: target.target,
      start: range.start,
      end: range.end,
    })),
    [
      {
        target: "@spec.Parent.R1",
        start: { line: 4, character: groupStart + group.indexOf("R1") },
        end: { line: 4, character: groupStart + group.indexOf("R1") + 2 },
      },
      {
        target: "@spec.Parent.R2",
        start: { line: 4, character: groupStart + group.indexOf("R2") },
        end: { line: 4, character: groupStart + group.indexOf("R2") + 2 },
      },
      {
        target: "@spec.Parent.R1",
        start: { line: 5, character: 25 },
        end: { line: 5, character: 40 },
      },
    ],
  );
  assert.deepEqual(
    analysis.semanticTokens.filter(({ type }) => type === "workflowReference"),
    [
      {
        line: 4,
        character: groupStart,
        length: group.length,
        type: "workflowReference",
        modifier: "readonly",
      },
      {
        line: 5,
        character: 25,
        length: 15,
        type: "workflowReference",
        modifier: "readonly",
      },
    ],
  );
});

test("workflow brace groups keep member targets and source ranges distinct", () => {
  const group = "@task.RebuildWorkflow.{T1A,T1B}";
  const source = [
    "phase P1",
    "    title Core",
    "    tasks",
    "        T1A",
    "            title First",
    "            status open",
    "        T1B",
    "            title Second",
    "            status open",
    "        T1C",
    "            title Third",
    "            status open",
    `            blocked_by [${group}]`,
    "",
  ].join("\n");
  const line = source.split("\n")[12]!;
  const groupStart = line.indexOf(group);
  const analysis = new WorkflowDocumentAnalysisService().analyze({
    uri: "file:///repo/wiki/tasks/RebuildWorkflow/P1.task",
    path: "wiki/tasks/RebuildWorkflow/P1.task",
    version: 1,
    source,
  });

  assert.deepEqual(
    analysis.references.map(({ target, range }) => ({
      target: target.target,
      start: range.start,
      end: range.end,
    })),
    [
      {
        target: "@task.RebuildWorkflow.T1A",
        start: { line: 12, character: groupStart + group.indexOf("T1A") },
        end: { line: 12, character: groupStart + group.indexOf("T1A") + 3 },
      },
      {
        target: "@task.RebuildWorkflow.T1B",
        start: { line: 12, character: groupStart + group.indexOf("T1B") },
        end: { line: 12, character: groupStart + group.indexOf("T1B") + 3 },
      },
    ],
  );
  assert.deepEqual(
    analysis.semanticTokens.filter(({ type }) => type === "workflowReference"),
    [
      {
        line: 12,
        character: groupStart,
        length: group.length,
        type: "workflowReference",
        modifier: "readonly",
      },
    ],
  );
});

test("Plan derives_from brace groups retain decision and constraint member ranges", () => {
  const group = "@plan.RebuildWorkflow.{D1,C1}";
  const source = [
    "phase P1",
    "    title Plan group source",
    "    tasks",
    "        T1",
    "            title Source task",
    "            status open",
    "            priority high",
    `            derives_from ${group}`,
    "",
  ].join("\n");
  const line = source.split("\n")[7]!;
  const groupStart = line.indexOf(group);
  const analysis = new WorkflowDocumentAnalysisService().analyze({
    uri: "file:///repo/wiki/tasks/RebuildWorkflow/P1.task",
    path: "wiki/tasks/RebuildWorkflow/P1.task",
    version: 1,
    source,
  });

  assert.deepEqual(
    analysis.references.map(({ target, range }) => ({
      target: target.target,
      objectId: target.objectId,
      artifactKind: target.artifactKind,
      start: range.start,
      end: range.end,
    })),
    [
      {
        target: "@plan.RebuildWorkflow.D1",
        objectId: "D1",
        artifactKind: "plan",
        start: {
          line: 7,
          character: groupStart + group.indexOf("D1"),
        },
        end: {
          line: 7,
          character: groupStart + group.indexOf("D1") + 2,
        },
      },
      {
        target: "@plan.RebuildWorkflow.C1",
        objectId: "C1",
        artifactKind: "plan",
        start: {
          line: 7,
          character: groupStart + group.indexOf("C1"),
        },
        end: {
          line: 7,
          character: groupStart + group.indexOf("C1") + 2,
        },
      },
    ],
  );
});

test("all artifact codecs parse and decode once per document version", async () => {
  const fixtureRoot = fileURLToPath(
    new URL("../../test/fixtures/vscode/input/semantic/", import.meta.url),
  );
  const cases = [
    {
      path: "wiki/specs/Alpha.spec",
      sourcePath: "Alpha.spec",
      kind: "spec",
    },
    {
      path: "wiki/plans/RebuildWorkflow.plan",
      sourcePath: "RebuildWorkflow.plan",
      kind: "plan",
    },
    {
      path: "wiki/tasks/RebuildWorkflow/epic.task",
      sourcePath: "RebuildWorkflow/epic.task",
      kind: "epic",
    },
    {
      path: "wiki/tasks/RebuildWorkflow/P1.task",
      sourcePath: "RebuildWorkflow/P1.task",
      kind: "phase-tasks",
    },
  ] as const;
  const layouts = new Map<string, number>();
  const decodes = new Map<string, number>();
  const service = new WorkflowDocumentAnalysisService({
    onLayoutParse: (kind) => layouts.set(kind, (layouts.get(kind) ?? 0) + 1),
    onSchemaDecode: (kind) => decodes.set(kind, (decodes.get(kind) ?? 0) + 1),
  });

  for (const item of cases) {
    const source = await readFile(`${fixtureRoot}/${item.sourcePath}`, "utf8");
    const uri = `file:///repo/${item.path}`;
    const first = service.analyze({
      uri,
      path: item.path,
      version: 1,
      source,
    });
    assert.strictEqual(
      service.analyze({ uri, path: item.path, version: 1, source }),
      first,
    );
    service.analyze({
      uri,
      path: item.path,
      version: 2,
      source: `\n${source}`,
    });
  }

  assert.deepEqual(layouts, new Map(cases.map(({ kind }) => [kind, 2])));
  assert.deepEqual(decodes, new Map(cases.map(({ kind }) => [kind, 2])));
});
