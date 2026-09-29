import assert from "node:assert/strict";
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

import { inject, URI } from "langium";
import { NodeFileSystem } from "langium/node";
import { createDefaultModule, createDefaultSharedModule } from "langium/lsp";

import {
  CodeSpecGeneratedModule,
  CodeSpecGeneratedSharedModule,
} from "../language/generated/module.js";
import { CodeSpecLSPModule } from "../vscode/lsp-module.js";
import { workflowDocumentAnalysisService } from "../vscode/document-analysis.js";

test("definition, hover, semantic tokens, and diagnostics consume shared analysis", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-vscode-analysis-"));
  const specPath = join(root, "specs", "Alpha.spec");
  const targetPath = join(root, "specs", "Beta.spec");
  await mkdir(join(root, "specs"), { recursive: true });
  await writeFile(
    join(root, "spec.index"),
    "specs/Alpha.spec\nspecs/Beta.spec\n",
  );
  t.after(async () => rm(root, { recursive: true, force: true }));

  const source = [
    "spec Alpha",
    "status proposed",
    "basis inferred",
    "location tests",
    "derives_from [@spec.Beta.R1]",
    "requirements",
    "    R1 Requirement title",
    "        source Observed behavior",
    "        must Preserve the symbol source range.",
    "",
  ].join("\n");
  await writeFile(specPath, source, "utf8");
  await writeFile(
    targetPath,
    [
      "spec Beta",
      "status proposed",
      "basis inferred",
      "location tests",
      "requirements",
      "    R1 Target requirement",
      "",
    ].join("\n"),
    "utf8",
  );
  const shared = inject(
    createDefaultSharedModule({
      fileSystemProvider: NodeFileSystem.fileSystemProvider,
    }),
    CodeSpecGeneratedSharedModule,
  );
  const services = inject(
    createDefaultModule({ shared }),
    CodeSpecGeneratedModule,
    CodeSpecLSPModule,
  );
  shared.ServiceRegistry.register(services);

  const uri = pathToFileURL(specPath);
  const document = shared.workspace.LangiumDocumentFactory.fromString(
    source,
    URI.parse(uri.toString()),
  );
  const analysisService = workflowDocumentAnalysisService(shared);
  const originalAnalyze = analysisService.analyze.bind(analysisService);
  const analyses: ReturnType<typeof originalAnalyze>[] = [];
  analysisService.analyze = (input) => {
    const analysis = originalAnalyze(input);
    analyses.push(analysis);
    return analysis;
  };

  const hover = await services.lsp.HoverProvider?.getHoverContent(document, {
    textDocument: { uri: uri.toString() },
    position: { line: 6, character: 4 },
  });
  const tokens = await services.lsp.SemanticTokenProvider?.semanticHighlight(
    document,
    { textDocument: { uri: uri.toString() } },
  );
  const diagnostics =
    await services.validation.DocumentValidator.validateDocument(document);
  const definition = await services.lsp.DefinitionProvider?.getDefinition(
    document,
    {
      textDocument: { uri: uri.toString() },
      position: { line: 4, character: 24 },
    },
  );

  assert.deepEqual(hover?.range, {
    start: { line: 6, character: 4 },
    end: { line: 6, character: 6 },
  });
  assert.ok(tokens);
  assert.deepEqual(tokens.data.slice(10, 15), [2, 4, 2, 19, 4]);
  assert.equal(
    definition?.[0]?.targetUri,
    pathToFileURL(targetPath).toString(),
  );
  assert.deepEqual(definition?.[0]?.originSelectionRange, {
    start: { line: 4, character: 14 },
    end: { line: 4, character: 27 },
  });
  const missingCoverage = diagnostics.find(
    ({ code }) => code === "REQUIREMENT_COVERAGE_MISSING",
  );
  assert.deepEqual(missingCoverage?.range, {
    start: { line: 6, character: 0 },
    end: { line: 6, character: 24 },
  });
  assert.equal(analyses[0], analyses[1]);
  assert.equal(analyses[0], analyses[2]);
  assert.equal(analyses[0], analyses[3]);
});

test("multiline T3C references keep their ranges and LSP hover/definition behavior", async (t) => {
  const temporaryRoot = await mkdtemp(
    join(tmpdir(), "workflow-vscode-multiline-reference-"),
  );
  const root = join(temporaryRoot, "repository");
  const fixtureRoot = fileURLToPath(
    new URL("../../design/workflow-exercise", import.meta.url),
  );
  await cp(fixtureRoot, root, { recursive: true });
  t.after(async () => rm(temporaryRoot, { recursive: true, force: true }));

  const path = "workflow/tasks/WorkflowSystem/P2.task";
  const taskPath = join(root, path);
  const source = await readFile(taskPath, "utf8");
  const uri = pathToFileURL(taskPath);
  const lines = source.split(/\r?\n/);
  const fieldRange = (taskId: string) => {
    const taskLine = lines.findIndex((line) => line.trim() === taskId);
    assert.notEqual(taskLine, -1, `${taskId} declaration exists in P2.task`);
    const fieldLine = lines.findIndex(
      (line, index) => index > taskLine && /^\s+blocked_by\s+/.test(line),
    );
    assert.notEqual(fieldLine, -1, `${taskId} has a blocked_by field`);
    const inline = lines[fieldLine]!.includes("]");
    const closeLine = inline
      ? fieldLine
      : lines.findIndex(
          (line, index) => index > fieldLine && line.includes("]"),
        );
    assert.notEqual(closeLine, -1, `${taskId} blocked_by field closes`);
    return { start: fieldLine, end: closeLine };
  };
  const referencePosition = (
    field: { start: number; end: number },
    value: string,
  ) => {
    const line = lines.findIndex(
      (candidate, index) =>
        index >= field.start &&
        index <= field.end &&
        (field.start === field.end
          ? candidate.includes(value)
          : candidate.trim().replace(/,$/, "") === value),
    );
    assert.notEqual(line, -1, `${value} is in the selected blocked_by field`);
    const character = lines[line]!.indexOf(value);
    return {
      line,
      character,
      range: {
        start: { line, character },
        end: { line, character: character + value.length },
      },
    };
  };

  const t3cField = fieldRange("T3C");
  const t3cValues = [
    "@task.WorkflowSystem.T2B",
    "@task.WorkflowSystem.T2C",
    "@task.WorkflowSystem.T2F",
    "@T3",
    "@T3D",
  ];
  const t4Field = fieldRange("T4");
  const t4Values = ["@T3", "@T3A", "@T3B", "@T3C", "@T3D"];

  const shared = inject(
    createDefaultSharedModule({
      fileSystemProvider: NodeFileSystem.fileSystemProvider,
    }),
    CodeSpecGeneratedSharedModule,
  );
  const services = inject(
    createDefaultModule({ shared }),
    CodeSpecGeneratedModule,
    CodeSpecLSPModule,
  );
  shared.ServiceRegistry.register(services);
  const document = shared.workspace.LangiumDocumentFactory.fromString(
    source,
    URI.parse(uri.toString()),
  );
  const analysis = workflowDocumentAnalysisService(shared).analyze({
    uri: uri.toString(),
    path,
    version: 1,
    source,
  });
  assert.deepEqual(
    analysis.diagnostics,
    [],
    "P2.task parses without diagnostics",
  );

  for (const [taskId, field, values] of [
    ["T3C", t3cField, t3cValues],
    ["T4", t4Field, t4Values],
  ] as const) {
    const actual = analysis.references.filter(
      ({ range }) =>
        range.start.line >= field.start && range.start.line <= field.end,
    );
    assert.deepEqual(
      actual.map(({ value }) => value),
      values,
      `${taskId} blocked_by references are projected like their authored field`,
    );
    for (const value of values) {
      const reference = actual.find((candidate) => candidate.value === value);
      assert.ok(reference, `${taskId} projects ${value}`);
      assert.deepEqual(
        reference.range,
        referencePosition(field, value).range,
        `${taskId} ${value} range points to the authored token`,
      );
    }
  }

  for (const [value, targetPath, targetTask] of [
    [
      "@task.WorkflowSystem.T2B",
      "workflow/tasks/WorkflowSystem/P1.task",
      "T2B",
    ],
    ["@T3", path, "T3"],
  ] as const) {
    const field = value === "@task.WorkflowSystem.T2B" ? t3cField : t4Field;
    const position = referencePosition(field, value);
    const hover = await services.lsp.HoverProvider?.getHoverContent(document, {
      textDocument: { uri: uri.toString() },
      position: { line: position.line, character: position.character + 1 },
    });
    assert.deepEqual(hover?.range, position.range, `${value} hover range`);
    assert.ok(
      typeof hover?.contents === "object" &&
        hover.contents !== null &&
        "value" in hover.contents &&
        hover.contents.value.includes(targetTask),
      `${value} hover resolves its task content`,
    );

    const definitions = await services.lsp.DefinitionProvider?.getDefinition(
      document,
      {
        textDocument: { uri: uri.toString() },
        position: { line: position.line, character: position.character + 1 },
      },
    );
    assert.equal(definitions?.length, 1, `${value} has one definition`);
    assert.equal(
      definitions?.[0]?.targetUri,
      pathToFileURL(join(root, targetPath)).toString(),
      `${value} definition targets ${targetPath}`,
    );
    assert.deepEqual(
      definitions?.[0]?.originSelectionRange,
      position.range,
      `${value} definition retains the authored reference range`,
    );
  }
});
