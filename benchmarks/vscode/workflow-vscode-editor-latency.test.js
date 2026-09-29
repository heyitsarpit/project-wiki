import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";

import * as vscode from "vscode";

const missingCoverageCode = "REQUIREMENT_COVERAGE_MISSING";

function codeValue(code) {
  return typeof code === "object" && code !== null ? code.value : code;
}

function normalizedDiagnostics(diagnostics) {
  return diagnostics
    .map((diagnostic) => ({
      code: codeValue(diagnostic.code) ?? null,
      message: diagnostic.message,
      severity: diagnostic.severity,
      source: diagnostic.source ?? null,
      range: {
        start: {
          line: diagnostic.range.start.line,
          character: diagnostic.range.start.character,
        },
        end: {
          line: diagnostic.range.end.line,
          character: diagnostic.range.end.character,
        },
      },
    }))
    .sort((left, right) =>
      JSON.stringify(left).localeCompare(JSON.stringify(right)),
    );
}

function signature(value) {
  const json = JSON.stringify(value);
  return {
    sha256: createHash("sha256").update(json).digest("hex"),
    value,
  };
}

function diagnosticEvent(uri, predicate, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const subscription = vscode.languages.onDidChangeDiagnostics((event) => {
      if (
        !event.uris.some(
          (changedUri) => changedUri.toString() === uri.toString(),
        )
      )
        return;
      const diagnostics = vscode.languages.getDiagnostics(uri);
      if (!predicate(diagnostics)) return;
      settled = true;
      clearTimeout(timeout);
      subscription.dispose();
      resolve(diagnostics);
    });
    const timeout = setTimeout(() => {
      if (settled) return;
      subscription.dispose();
      reject(
        new Error(
          `Timed out waiting for diagnostic publication: ${uri}; current diagnostics: ${JSON.stringify(normalizedDiagnostics(vscode.languages.getDiagnostics(uri)))}`,
        ),
      );
    }, timeoutMs);
  });
}

async function diagnosticState(uri, predicate, timeoutMs = 15000) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    const diagnostics = vscode.languages.getDiagnostics(uri);
    if (predicate(diagnostics)) return diagnostics;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error(`Timed out waiting for diagnostic state: ${uri}`);
}

function textFromHoverContent(content) {
  if (typeof content === "string") return content;
  if (content && typeof content === "object" && "value" in content)
    return content.value;
  return String(content);
}

async function hoverAt(document, token) {
  const lines = document.getText().split(/\r?\n/);
  const lineNumber = lines.findIndex((line) => line.includes(token));
  assert.notEqual(lineNumber, -1, `fixture contains ${token}`);
  const lineText = lines[lineNumber];
  const start = lineText.indexOf(token);
  const hovers = await vscode.commands.executeCommand(
    "vscode.executeHoverProvider",
    document.uri,
    new vscode.Position(lineNumber, start + Math.floor(token.length / 2)),
  );
  assert.ok(Array.isArray(hovers) && hovers.length === 1);
  const hover = hovers[0];
  return {
    range: {
      start: {
        line: hover.range.start.line,
        character: hover.range.start.character,
      },
      end: {
        line: hover.range.end.line,
        character: hover.range.end.character,
      },
    },
    contents: hover.contents.map(textFromHoverContent),
  };
}

function definitionPosition(document, token) {
  const lines = document.getText().split(/\r?\n/);
  const lineNumber = lines.findIndex((line) => line.includes(token));
  assert.notEqual(lineNumber, -1, `fixture contains ${token}`);
  const lineText = lines[lineNumber];
  const start = lineText.indexOf(token);
  return new vscode.Position(lineNumber, start + 10);
}

async function definitionsAt(document, token) {
  return vscode.commands.executeCommand(
    "vscode.executeDefinitionProvider",
    document.uri,
    definitionPosition(document, token),
  );
}

function normalizeDefinition(definitions, fixtureRoot) {
  assert.ok(Array.isArray(definitions) && definitions.length === 1);
  const definition = definitions[0];
  const targetUri =
    "targetUri" in definition ? definition.targetUri : definition.uri;
  const targetRange =
    "targetSelectionRange" in definition
      ? definition.targetSelectionRange
      : definition.range;
  return {
    path: path
      .relative(fixtureRoot, targetUri.fsPath)
      .split(path.sep)
      .join("/"),
    range: {
      start: {
        line: targetRange.start.line,
        character: targetRange.start.character,
      },
      end: {
        line: targetRange.end.line,
        character: targetRange.end.character,
      },
    },
  };
}

async function definitionAt(document, token, fixtureRoot) {
  return normalizeDefinition(await definitionsAt(document, token), fixtureRoot);
}

suite("VS Code editor latency benchmark", () => {
  test("collects editor latency and parity signatures", async () => {
    const workspace = vscode.workspace.workspaceFolders?.[0];
    assert.ok(workspace, "fixture repository is the active workspace");
    const fixtureRoot = workspace.uri.fsPath;
    const extension = vscode.extensions.getExtension(
      "workflow-spec.workflow-language-support",
    );
    assert.ok(
      extension,
      "extension is installed in the Extension Development Host",
    );

    const sampleId = process.env.SPEC_VSCODE_BENCH_SAMPLE ?? "smoke";
    const safeSampleId = sampleId.replace(/[^A-Za-z0-9_-]/g, "_");
    const stem = `EditorLatency${safeSampleId}${process.pid}`;
    const resultPath = process.env.SPEC_VSCODE_BENCH_OUTPUT;
    assert.ok(resultPath, "benchmark result file path is configured");
    const scratchRoot = path.join(
      fixtureRoot,
      "test",
      "fixtures",
      `scratch-${safeSampleId}-${process.pid}`,
    );
    const coldUri = vscode.Uri.file(
      path.join(scratchRoot, "specs", `${stem}Cold.spec`),
    );
    const unchangedUri = vscode.Uri.file(
      path.join(scratchRoot, "specs", `${stem}Unchanged.spec`),
    );
    const invalidSpec = (id) =>
      [
        `spec ${id}`,
        "status proposed",
        "basis inferred",
        "location test fixture",
        "requirements",
        "    R1 Requirement title",
        "        source Observed behavior",
        "        must Preserve source positions",
        "",
      ].join("\n");
    const fixedSpec = (id) =>
      [
        ...invalidSpec(id).trimEnd().split("\n"),
        "coverage",
        "    @R1",
        "        enforced_by the source diagnostic provider",
        "        proven_by [@T1]",
        "tests",
        "    T1 proof",
        "",
      ].join("\n");
    const coldText = invalidSpec(`${stem}Cold`);
    const unchangedText = invalidSpec(`${stem}Unchanged`);
    const fixed = fixedSpec(`${stem}Unchanged`);
    try {
      await mkdir(path.join(scratchRoot, "specs"), { recursive: true });
      await writeFile(
        path.join(scratchRoot, "spec.index"),
        `specs/${path.basename(coldUri.fsPath)}\nspecs/${path.basename(unchangedUri.fsPath)}\n`,
      );
      await writeFile(coldUri.fsPath, coldText);
      await writeFile(unchangedUri.fsPath, unchangedText);
      const coldPublication = diagnosticEvent(coldUri, (diagnostics) =>
        diagnostics.some(
          (diagnostic) => codeValue(diagnostic.code) === missingCoverageCode,
        ),
      );
      const coldStart = performance.now();
      await extension.activate();
      await vscode.workspace.openTextDocument(coldUri);
      const coldDiagnostics = await coldPublication;
      const coldFirstDiagnosticsMs = performance.now() - coldStart;

      const unchangedStart = performance.now();
      await vscode.workspace.openTextDocument(unchangedUri);
      const unchangedDiagnostics = await diagnosticState(
        unchangedUri,
        (diagnostics) =>
          diagnostics.some(
            (diagnostic) => codeValue(diagnostic.code) === missingCoverageCode,
          ),
      );
      const unchangedDocumentDiagnosticsMs = performance.now() - unchangedStart;

      const clearedPublication = diagnosticEvent(
        unchangedUri,
        (diagnostics) => diagnostics.length === 0,
      );
      const edit = new vscode.WorkspaceEdit();
      const unchangedDocument = vscode.workspace.textDocuments.find(
        (document) => document.uri.toString() === unchangedUri.toString(),
      );
      assert.ok(unchangedDocument);
      edit.replace(
        unchangedUri,
        new vscode.Range(
          unchangedDocument.positionAt(0),
          unchangedDocument.positionAt(unchangedDocument.getText().length),
        ),
        fixed,
      );
      const editStart = performance.now();
      assert.equal(await vscode.workspace.applyEdit(edit), true);
      const clearedDiagnostics = await clearedPublication;
      const editToDiagnosticPublicationMs = performance.now() - editStart;

      const taskDocument = await vscode.workspace.openTextDocument(
        vscode.Uri.joinPath(
          workspace.uri,
          "workflow/tasks/RebuildWorkflow/P1.task",
        ),
      );
      await vscode.window.showTextDocument(taskDocument);
      const hoverParityCheck = await hoverAt(taskDocument, "high");
      assert.deepEqual(hoverParityCheck, {
        range: {
          start: { line: 6, character: 21 },
          end: { line: 6, character: 25 },
        },
        contents: [
          "Task priority (least to most urgent)\n\n`low` → `medium` → `high` → `max`",
        ],
      });
      const hoverStart = performance.now();
      const hover = await hoverAt(taskDocument, "high");
      const warmHoverMs = performance.now() - hoverStart;

      const sourceDocument = await vscode.workspace.openTextDocument(
        vscode.Uri.file(path.join(workspace.uri.fsPath, "specs/z/Shared.spec")),
      );
      await vscode.window.showTextDocument(sourceDocument);
      const sourceLines = sourceDocument.getText().split(/\r?\n/);
      const referenceLine = sourceLines.findIndex((line) =>
        line.includes("@spec.AlphaSpec.R1"),
      );
      const referenceCharacter =
        sourceLines[referenceLine].indexOf("@spec.AlphaSpec.R1") + 10;
      let definitionReady = false;
      let lastDefinitions;
      for (let attempt = 0; attempt < 40; attempt += 1) {
        lastDefinitions = await vscode.commands.executeCommand(
          "vscode.executeDefinitionProvider",
          sourceDocument.uri,
          new vscode.Position(referenceLine, referenceCharacter),
        );
        if (Array.isArray(lastDefinitions) && lastDefinitions.length === 1) {
          definitionReady = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.ok(
        definitionReady,
        `cross-file definition resolves before timing: ${JSON.stringify({
          languageId: sourceDocument.languageId,
          referenceLine,
          referenceCharacter,
          lastDefinitions,
          diagnostics: normalizedDiagnostics(
            vscode.languages.getDiagnostics(sourceDocument.uri),
          ),
        })}`,
      );
      const readyDefinition = await definitionAt(
        sourceDocument,
        "@spec.AlphaSpec.R1",
        fixtureRoot,
      );
      assert.deepEqual(readyDefinition, {
        path: "specs/a/Shared.spec",
        range: {
          start: { line: 17, character: 4 },
          end: { line: 17, character: 6 },
        },
      });
      const definitionStart = performance.now();
      const definition = await definitionAt(
        sourceDocument,
        "@spec.AlphaSpec.R1",
        fixtureRoot,
      );
      const crossFileDefinitionMs = performance.now() - definitionStart;
      assert.equal(definition.path, "specs/a/Shared.spec");
      assert.deepEqual(definition, readyDefinition);

      const output = {
        variant: process.env.SPEC_VSCODE_BENCH_VARIANT ?? "unknown",
        sampleId,
        metricsMs: {
          coldFirstDiagnostics: coldFirstDiagnosticsMs,
          warmHover: warmHoverMs,
          crossFileDefinition: crossFileDefinitionMs,
          unchangedDocumentDiagnostics: unchangedDocumentDiagnosticsMs,
          editToDiagnosticPublication: editToDiagnosticPublicationMs,
        },
        signatures: {
          coldFirstDiagnostics: signature(
            normalizedDiagnostics(coldDiagnostics),
          ),
          warmHover: signature(hover),
          crossFileDefinition: signature(definition),
          unchangedDocumentDiagnostics: signature(
            normalizedDiagnostics(unchangedDiagnostics),
          ),
          editToDiagnosticPublication: signature(
            normalizedDiagnostics(clearedDiagnostics),
          ),
        },
      };
      assert.ok(resultPath, "benchmark result file path is configured");
      await mkdir(path.dirname(resultPath), { recursive: true });
      await writeFile(resultPath, `${JSON.stringify(output, null, 2)}\n`);
    } finally {
      await rm(scratchRoot, { recursive: true, force: true });
    }
  });
});
