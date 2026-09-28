import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { checkRepositoryWithDiscovery } from "../checked-repository.js";
import { resolveWorkflowDefinitionFromAnalysis } from "../vscode/definition.js";
import { WorkflowDocumentAnalysisService } from "../vscode/document-analysis.js";

interface ExpectedDefinition {
  readonly reference: string;
  readonly path: string;
  readonly line: number;
  readonly startCharacter: number;
  readonly endCharacter: number;
}

const fixtureRoot = fileURLToPath(
  new URL("../../test/fixtures/vscode/input/repository/", import.meta.url),
);
const expectedFile = new URL(
  "../../test/fixtures/vscode/expected/definitions.json",
  import.meta.url,
);

async function fixtureRepository(t: test.TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "workflow-vscode-definition-"));
  await cp(fixtureRoot, root, { recursive: true });
  t.after(async () => rm(root, { recursive: true, force: true }));
  return root;
}

function referenceDocument(reference: string): {
  readonly path: string;
  readonly source: string;
} {
  if (reference.startsWith("@plan.")) {
    return {
      path: "workflow/tasks/DefinitionSource/epic.task",
      source: [
        "epic RebuildWorkflow",
        "    title Definition source",
        "    status active",
        `    derives_from [${reference}]`,
        "",
      ].join("\n"),
    };
  }
  if (reference.startsWith("@task.")) {
    return {
      path: "workflow/tasks/DefinitionSource/P9.task",
      source: [
        "phase P9",
        "    title Definition source",
        "    tasks",
        "        T9",
        "            title Reference source",
        "            status open",
        "            priority low",
        `            blocked_by [${reference}]`,
        "",
      ].join("\n"),
    };
  }
  return {
    path: "specs/Origin.spec",
    source: [
      "spec Origin",
      "status proposed",
      "basis inferred",
      "location tests",
      `derives_from [${reference}]`,
      "",
    ].join("\n"),
  };
}

test("definition resolution follows spec.index paths and exact model declaration ranges", async (t) => {
  const root = await fixtureRepository(t);
  const expected = JSON.parse(
    await readFile(expectedFile, "utf8"),
  ) as ExpectedDefinition[];
  const checked = await checkRepositoryWithDiscovery(root);

  for (const item of expected) {
    const { path, source } = referenceDocument(item.reference);
    const service = new WorkflowDocumentAnalysisService();
    const analysis = service.analyze({
      uri: `file:///repo/${path}`,
      path,
      version: 1,
      source,
    });
    const sourceReference = analysis.references.find(
      ({ value }) => value === item.reference,
    );
    assert.ok(sourceReference, `expected codec to admit ${item.reference}`);
    const referenceStart = sourceReference.range.start.character;
    const referenceLine = sourceReference.range.start.line;

    for (let offset = 0; offset < item.reference.length; offset += 1) {
      const result = await resolveWorkflowDefinitionFromAnalysis(
        root,
        analysis,
        {
          line: referenceLine,
          character: referenceStart + offset,
        },
        checked,
        service,
      );
      assert.ok(
        result,
        `expected ${item.reference} at offset ${offset} to resolve`,
      );
      assert.equal(result.path, item.path);
      assert.equal(result.line, item.line);
      assert.equal(result.startCharacter, item.startCharacter);
      assert.equal(result.endCharacter, item.endCharacter);
      assert.equal(result.originLine, referenceLine + 1);
      assert.equal(result.originStartCharacter, referenceStart);
      assert.equal(
        result.originEndCharacter,
        referenceStart + item.reference.length,
      );
    }
  }
});

test("definition resolution rejects unknown, out-of-range, and unindexed references", async (t) => {
  const root = await fixtureRepository(t);
  const service = new WorkflowDocumentAnalysisService();
  const checked = await checkRepositoryWithDiscovery(root);
  const unknown = referenceDocument("@spec.Missing.R1");
  const unknownAnalysis = service.analyze({
    uri: `file:///repo/${unknown.path}`,
    path: unknown.path,
    version: 1,
    source: unknown.source,
  });
  const unknownReference = unknownAnalysis.references[0]!;

  assert.equal(
    await resolveWorkflowDefinitionFromAnalysis(
      root,
      unknownAnalysis,
      unknownReference.range.start,
      checked,
      service,
    ),
    undefined,
  );
  const known = referenceDocument("@spec.AlphaSpec.R1");
  const knownAnalysis = service.analyze({
    uri: `file:///repo/${known.path}`,
    path: known.path,
    version: 2,
    source: known.source,
  });
  const knownReference = knownAnalysis.references[0]!;
  assert.equal(
    await resolveWorkflowDefinitionFromAnalysis(
      root,
      knownAnalysis,
      { line: 5, character: 20 },
      checked,
      service,
    ),
    undefined,
  );

  await writeFile(join(root, "spec.index"), "specs/a/Shared.spec\n", "utf8");
  const staleIndex = await checkRepositoryWithDiscovery(root);
  assert.equal(
    await resolveWorkflowDefinitionFromAnalysis(
      root,
      knownAnalysis,
      knownReference.range.start,
      staleIndex,
      service,
    ),
    undefined,
  );
});

test("definition reference ranges exclude the character before and after the token", async (t) => {
  const root = await fixtureRepository(t);
  const reference = "@spec.AlphaSpec.R1";
  const { path, source } = referenceDocument(reference);
  const service = new WorkflowDocumentAnalysisService();
  const analysis = service.analyze({
    uri: `file:///repo/${path}`,
    path,
    version: 1,
    source,
  });
  const referenceRange = analysis.references[0]!.range;
  const checked = await checkRepositoryWithDiscovery(root);

  assert.equal(
    await resolveWorkflowDefinitionFromAnalysis(
      root,
      analysis,
      {
        line: referenceRange.start.line,
        character: referenceRange.start.character - 1,
      },
      checked,
      service,
    ),
    undefined,
  );
  assert.equal(
    await resolveWorkflowDefinitionFromAnalysis(
      root,
      analysis,
      referenceRange.end,
      checked,
      service,
    ),
    undefined,
  );
});

test("CRLF target definitions keep the codec declaration range", async (t) => {
  const root = await fixtureRepository(t);
  const targetPath = join(root, "specs/a/Shared.spec");
  const targetSource = (await readFile(targetPath, "utf8")).replaceAll(
    "\n",
    "\r\n",
  );
  await writeFile(targetPath, targetSource, "utf8");
  const checked = await checkRepositoryWithDiscovery(root);
  const service = new WorkflowDocumentAnalysisService();
  const origin = referenceDocument("@spec.AlphaSpec.R1");
  const analysis = service.analyze({
    uri: `file:///repo/${origin.path}`,
    path: origin.path,
    version: 1,
    source: origin.source,
  });
  const reference = analysis.references[0]!;
  const target = await resolveWorkflowDefinitionFromAnalysis(
    root,
    analysis,
    reference.range.start,
    checked,
    service,
  );

  assert.deepEqual(target, {
    path: "specs/a/Shared.spec",
    line: 18,
    startCharacter: 4,
    endCharacter: 6,
    originLine: reference.range.start.line + 1,
    originStartCharacter: reference.range.start.character,
    originEndCharacter: reference.range.end.character,
  });
});
