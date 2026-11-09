import assert from "node:assert/strict";
import { cp, mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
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
import { analyzePhaseTasksArtifact } from "../workflow-artifacts.js";
import { CodeSpecLSPModule } from "../vscode/lsp-module.js";
import { workflowDocumentAnalysisService } from "../vscode/document-analysis.js";

test("definition, hover, semantic tokens, and diagnostics consume shared analysis", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-vscode-analysis-"));
  const specPath = join(root, "specs", "Alpha.spec");
  const targetPath = join(root, "specs", "Beta.spec");
  await mkdir(join(root, "specs"), { recursive: true });
  await writeFile(
    join(root, "workflow/spec.index"),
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
  const fixtureSource = await readFile(taskPath, "utf8");
  const t3cStart = fixtureSource.indexOf("    T3C\n");
  assert.notEqual(t3cStart, -1, "the T3C fixture task exists");
  const t3cSource = fixtureSource
    .slice(t3cStart)
    .replace(
      "blocked_by  [@task.WorkflowSystem.T2B, @task.WorkflowSystem.T2C, @task.WorkflowSystem.T2F, @T3, @T3D]",
      [
        "blocked_by  [",
        "                    @task.WorkflowSystem.T2B,",
        "                    @task.WorkflowSystem.T2C,",
        "                    @task.WorkflowSystem.T2F,",
        "                    @T3,",
        "                    @T3D",
        "                    ]",
      ].join("\n"),
    )
    .replace(
      "                    @task.WorkflowSystem.T2B,\n                    @task.WorkflowSystem.T2C,",
      "                    @task.WorkflowSystem.{T2B,\n                    T2C},",
    );
  assert.notEqual(
    t3cSource,
    fixtureSource.slice(t3cStart),
    "T3C fixture entries were replaced",
  );
  const source = `${fixtureSource.slice(0, t3cStart)}${t3cSource}`;
  await writeFile(taskPath, source, "utf8");
  const uri = pathToFileURL(taskPath);
  const lines = source.split(/\r?\n/);
  const fixtureLines = fixtureSource.split(/\r?\n/);
  const fieldRange = (taskId: string, sourceLines = lines) => {
    const taskLine = sourceLines.findIndex((line) => line.trim() === taskId);
    assert.notEqual(taskLine, -1, `${taskId} declaration exists in P2.task`);
    const fieldLine = sourceLines.findIndex(
      (line, index) => index > taskLine && /^\s+blocked_by\s+/.test(line),
    );
    assert.notEqual(fieldLine, -1, `${taskId} has a blocked_by field`);
    const inline = sourceLines[fieldLine]!.includes("]");
    const closeLine = inline
      ? fieldLine
      : sourceLines.findIndex(
          (line, index) => index > fieldLine && line.includes("]"),
        );
    assert.notEqual(closeLine, -1, `${taskId} blocked_by field closes`);
    return { start: fieldLine, end: closeLine };
  };
  const referencePosition = (
    field: { start: number; end: number },
    value: string,
    token = value,
    sourceLines = lines,
  ) => {
    const line = sourceLines.findIndex(
      (candidate, index) =>
        index >= field.start &&
        index <= field.end &&
        (field.start === field.end
          ? candidate.includes(token)
          : token === value
            ? candidate.trim().replace(/,$/, "") === value
            : candidate.includes(token)),
    );
    assert.notEqual(line, -1, `${token} is in the selected blocked_by field`);
    const character = sourceLines[line]!.indexOf(token);
    return {
      line,
      character,
      range: {
        start: { line, character },
        end: { line, character: character + token.length },
      },
    };
  };

  const t3cField = fieldRange("T3C");
  const ordinaryT3cField = fieldRange("T3C", fixtureLines);
  const ordinaryT3cValues = [
    "@task.WorkflowSystem.T2B",
    "@task.WorkflowSystem.T2C",
    "@task.WorkflowSystem.T2F",
    "@T3",
    "@T3D",
  ];
  const t3cReferences = [
    ["@task.WorkflowSystem.T2B", "T2B"],
    ["@task.WorkflowSystem.T2C", "T2C"],
    ["@task.WorkflowSystem.T2F", "@task.WorkflowSystem.T2F"],
    ["@T3", "@T3"],
    ["@T3D", "@T3D"],
  ];
  const t3cValues = t3cReferences.map(([value]) => value);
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
  const ordinaryAnalysis = workflowDocumentAnalysisService(shared).analyze({
    uri: uri.toString(),
    path,
    version: 0,
    source: fixtureSource,
  });
  const codec = analyzePhaseTasksArtifact(source, path);
  assert.deepEqual(codec.diagnostics, [], "the multiline group is codec-valid");
  assert.deepEqual(
    codec.model.tasks
      .find(({ id }) => id === "T3C")
      ?.blockedBy.map(({ value }) => value),
    t3cValues,
    "the core codec expands both members of the multiline shared-prefix group",
  );
  assert.deepEqual(
    analysis.diagnostics,
    [],
    "P2.task analysis has no diagnostics",
  );
  const ordinaryReferences = ordinaryAnalysis.references.filter(
    ({ range }) =>
      range.start.line >= ordinaryT3cField.start &&
      range.start.line <= ordinaryT3cField.end,
  );
  assert.deepEqual(
    ordinaryReferences.map(({ value }) => value),
    ordinaryT3cValues,
    "ordinary T3C continuation references remain projected",
  );
  for (const value of ordinaryT3cValues) {
    const reference = ordinaryReferences.find(
      (candidate) => candidate.value === value,
    );
    assert.ok(reference, `ordinary T3C projects ${value}`);
    assert.deepEqual(
      reference.range,
      referencePosition(ordinaryT3cField, value, value, fixtureLines).range,
      `ordinary T3C ${value} range points to the authored token`,
    );
  }

  for (const [taskId, field, expectedReferences] of [
    ["T3C", t3cField, t3cReferences],
    ["T4", t4Field, t4Values.map((value) => [value, value])],
  ] as const) {
    const actual = analysis.references.filter(
      ({ range }) =>
        range.start.line >= field.start && range.start.line <= field.end,
    );
    assert.deepEqual(
      actual.map(({ value }) => value),
      expectedReferences.map(([value]) => value),
      `${taskId} blocked_by references are projected like their authored field`,
    );
    for (const [value, token] of expectedReferences) {
      const reference = actual.find((candidate) => candidate.value === value);
      assert.ok(reference, `${taskId} projects ${value}`);
      assert.deepEqual(
        reference.range,
        referencePosition(field, value, token).range,
        `${taskId} ${value} range points to the authored token`,
      );
    }
  }

  const splitGroupSegments = ["@task.WorkflowSystem.{T2B,", "T2C}"].map(
    (token) => {
      const line = lines.findIndex(
        (candidate, index) =>
          index >= t3cField.start &&
          index <= t3cField.end &&
          candidate.includes(token),
      );
      assert.notEqual(line, -1, `${token} is a T3C group segment`);
      const character = lines[line]!.indexOf(token);
      return {
        line,
        character,
        length: token.length,
        type: "workflowReference" as const,
        modifier: "readonly" as const,
      };
    },
  );
  assert.deepEqual(
    analysis.semanticTokens.filter(({ line }) =>
      splitGroupSegments.some((segment) => segment.line === line),
    ),
    splitGroupSegments,
    "split brace-group styling preserves one semantic span per source line",
  );

  for (const [value, field, token, targetPath, targetTask] of [
    [
      "@task.WorkflowSystem.T2B",
      t3cField,
      "T2B",
      "workflow/tasks/WorkflowSystem/P1.task",
      "T2B",
    ],
    [
      "@task.WorkflowSystem.T2C",
      t3cField,
      "T2C",
      "workflow/tasks/WorkflowSystem/P1.task",
      "T2C",
    ],
    ["@T3", t4Field, "@T3", path, "T3"],
  ] as const) {
    const position = referencePosition(field, value, token);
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
