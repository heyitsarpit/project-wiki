import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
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
