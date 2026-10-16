import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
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

test("definition resolution follows workflow/spec.index paths and exact model declaration ranges", async (t) => {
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

  await writeFile(
    join(root, "workflow/spec.index"),
    "specs/a/Shared.spec\n",
    "utf8",
  );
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

test("bare references resolve only to declarations in the source analysis", async (t) => {
  const root = await fixtureRepository(t);
  const taskPath = "workflow/tasks/RebuildWorkflow/P9.task";
  const taskSource = [
    "phase P9",
    "    title Local navigation",
    "    tasks",
    "        T1",
    "            title Local target",
    "            status open",
    "            priority low",
    "        T2",
    "            title Reference source",
    "            status open",
    "            priority low",
    "            parent [@T1]",
    "            blocked_by [@T1A, @task.RebuildWorkflow.T1]",
    "            derives_from [@plan.NavigationPlan.D2]",
    "",
  ].join("\n");
  const planPath = "workflow/plans/NavigationPlan.plan";
  const planSource = [
    "plan NavigationPlan",
    "    title Navigation target",
    "    status active",
    "    goal",
    "        Provide a declaration target.",
    "    decisions",
    "        D2  Retain exact target ranges",
    "",
  ].join("\n");
  await mkdir(join(root, "workflow/tasks/RebuildWorkflow"), {
    recursive: true,
  });
  await writeFile(join(root, taskPath), taskSource, "utf8");
  await writeFile(join(root, planPath), planSource, "utf8");

  const checked = await checkRepositoryWithDiscovery(root);
  const service = new WorkflowDocumentAnalysisService();
  const analysis = service.analyze({
    uri: pathToFileURL(join(root, taskPath)).toString(),
    path: taskPath,
    version: 1,
    source: taskSource,
  });
  const reference = (value: string) => {
    const result = analysis.references.find((item) => item.value === value);
    assert.ok(result, `expected the codec to admit ${value}`);
    return result;
  };

  const localTask = reference("@T1");
  for (
    let offset = 0;
    offset < localTask.range.end.character - localTask.range.start.character;
    offset += 1
  ) {
    const target = await resolveWorkflowDefinitionFromAnalysis(
      root,
      analysis,
      {
        line: localTask.range.start.line,
        character: localTask.range.start.character + offset,
      },
      checked,
      service,
    );
    assert.deepEqual(target, {
      path: taskPath,
      line: 4,
      startCharacter: 8,
      endCharacter: 10,
      originLine: 12,
      originStartCharacter: localTask.range.start.character,
      originEndCharacter: localTask.range.end.character,
    });
  }

  const qualifiedSameFile = reference("@task.RebuildWorkflow.T1");
  for (
    let offset = 0;
    offset <
    qualifiedSameFile.range.end.character -
      qualifiedSameFile.range.start.character;
    offset += 1
  ) {
    const target = await resolveWorkflowDefinitionFromAnalysis(
      root,
      analysis,
      {
        line: qualifiedSameFile.range.start.line,
        character: qualifiedSameFile.range.start.character + offset,
      },
      checked,
      service,
    );
    assert.deepEqual(
      {
        path: target?.path,
        line: target?.line,
        startCharacter: target?.startCharacter,
        endCharacter: target?.endCharacter,
      },
      { path: taskPath, line: 4, startCharacter: 8, endCharacter: 10 },
    );
  }

  const missingLocal = reference("@T1A");
  assert.equal(
    await resolveWorkflowDefinitionFromAnalysis(
      root,
      analysis,
      missingLocal.range.start,
      checked,
      service,
    ),
    undefined,
    "a task with this ID in another phase must not satisfy a bare local reference",
  );

  const staleSource = taskSource.replace("Local target", "Stale target");
  const staleAnalysis = service.analyze({
    uri: pathToFileURL(join(root, taskPath)).toString(),
    path: taskPath,
    version: 2,
    source: staleSource,
  });
  const staleReference = staleAnalysis.references.find(
    (item) => item.value === "@T1",
  );
  assert.ok(staleReference);
  assert.equal(
    await resolveWorkflowDefinitionFromAnalysis(
      root,
      staleAnalysis,
      staleReference.range.start,
      checked,
      service,
    ),
    undefined,
    "local navigation must reject source text that differs from its checked snapshot",
  );

  const crossFilePlan = reference("@plan.NavigationPlan.D2");
  for (
    let offset = 0;
    offset <
    crossFilePlan.range.end.character - crossFilePlan.range.start.character;
    offset += 1
  ) {
    const target = await resolveWorkflowDefinitionFromAnalysis(
      root,
      analysis,
      {
        line: crossFilePlan.range.start.line,
        character: crossFilePlan.range.start.character + offset,
      },
      checked,
      service,
    );
    assert.deepEqual(
      {
        path: target?.path,
        line: target?.line,
        startCharacter: target?.startCharacter,
        endCharacter: target?.endCharacter,
        originLine: target?.originLine,
        originStartCharacter: target?.originStartCharacter,
        originEndCharacter: target?.originEndCharacter,
      },
      {
        path: planPath,
        line: 7,
        startCharacter: 8,
        endCharacter: 10,
        originLine: 14,
        originStartCharacter: crossFilePlan.range.start.character,
        originEndCharacter: crossFilePlan.range.end.character,
      },
    );
  }
});

test("bare @R1 navigates to the exact local spec declaration range", async (t) => {
  const root = await fixtureRepository(t);
  const specPath = "specs/a/Shared.spec";
  const source = [
    "spec AlphaSpec",
    "status proposed",
    "basis inferred",
    "location tests",
    "requirements",
    "    R1 First requirement",
    "        source first evidence",
    "        must retain the first behavior",
    "    R2 Second requirement",
    "        source second evidence",
    "        must supersede the first requirement",
    "        supersedes [@R1]",
    "",
  ].join("\n");
  await writeFile(join(root, specPath), source, "utf8");

  const checked = await checkRepositoryWithDiscovery(root);
  const service = new WorkflowDocumentAnalysisService();
  const analysis = service.analyze({
    uri: pathToFileURL(join(root, specPath)).toString(),
    path: specPath,
    version: 1,
    source,
  });
  const localReference = analysis.references.find(
    (reference) => reference.value === "@R1",
  );
  assert.ok(localReference, "expected the codec to admit bare @R1");

  for (
    let offset = 0;
    offset <
    localReference.range.end.character - localReference.range.start.character;
    offset += 1
  ) {
    const target = await resolveWorkflowDefinitionFromAnalysis(
      root,
      analysis,
      {
        line: localReference.range.start.line,
        character: localReference.range.start.character + offset,
      },
      checked,
      service,
    );
    assert.deepEqual(target, {
      path: specPath,
      line: 6,
      startCharacter: 4,
      endCharacter: 6,
      originLine: 12,
      originStartCharacter: localReference.range.start.character,
      originEndCharacter: localReference.range.end.character,
    });
  }
});

test("module invariant references navigate to the root declaration", async (t) => {
  const root = await fixtureRepository(t);
  const specPath = "specs/a/Shared.spec";
  const fixtureSource = await readFile(join(root, specPath), "utf8");
  const source = fixtureSource
    .replace(
      "owner ActorLease",
      "invariants\n    I6 module-wide invariant [@spec.AlphaSpec.R1]\n\nowner ActorLease",
    )
    .replace(
      "        enforced-by  [@spec.ActorLeaseDisposal.{I2,I3}], and the single shared settlement",
      "        enforced_by [@spec.AlphaSpec.I6]",
    );
  assert.notEqual(source, fixtureSource);
  await writeFile(join(root, specPath), source, "utf8");

  const checked = await checkRepositoryWithDiscovery(root);
  const service = new WorkflowDocumentAnalysisService();
  const analysis = service.analyze({
    uri: pathToFileURL(join(root, specPath)).toString(),
    path: specPath,
    version: 1,
    source,
  });
  const localReference = analysis.references.find(
    ({ value }) => value === "@spec.AlphaSpec.I6",
  );
  assert.ok(
    localReference,
    "expected the codec to admit the root invariant reference",
  );
  const declarationLine = source
    .split("\n")
    .findIndex((line) => line.includes("I6 module-wide invariant"));

  for (
    let offset = 0;
    offset <
    localReference.range.end.character - localReference.range.start.character;
    offset += 1
  ) {
    const target = await resolveWorkflowDefinitionFromAnalysis(
      root,
      analysis,
      {
        line: localReference.range.start.line,
        character: localReference.range.start.character + offset,
      },
      checked,
      service,
    );
    assert.deepEqual(target, {
      path: specPath,
      line: declarationLine + 1,
      startCharacter: 4,
      endCharacter: 6,
      originLine: localReference.range.start.line + 1,
      originStartCharacter: localReference.range.start.character,
      originEndCharacter: localReference.range.end.character,
    });
  }
});

test("qualified Plan verification references navigate to their declaration", async (t) => {
  const root = await fixtureRepository(t);
  const planPath = "workflow/plans/RebuildWorkflow.plan";
  const planSource =
    (await readFile(join(root, planPath), "utf8")) +
    "    verification\n        V1  Retain exact verification ranges\n";
  await writeFile(join(root, planPath), planSource, "utf8");

  const checked = await checkRepositoryWithDiscovery(root);
  const service = new WorkflowDocumentAnalysisService();
  const origin = referenceDocument("@plan.RebuildWorkflow.V1");
  const analysis = service.analyze({
    uri: pathToFileURL(join(root, origin.path)).toString(),
    path: origin.path,
    version: 1,
    source: origin.source,
  });
  const reference = analysis.references.find(
    ({ value }) => value === "@plan.RebuildWorkflow.V1",
  );
  assert.ok(reference, "expected the codec to admit the verification target");
  const declarationLine = planSource
    .split("\n")
    .findIndex((line) => line.includes("V1  Retain exact verification ranges"));

  for (
    let offset = 0;
    offset < reference.range.end.character - reference.range.start.character;
    offset += 1
  ) {
    const target = await resolveWorkflowDefinitionFromAnalysis(
      root,
      analysis,
      {
        line: reference.range.start.line,
        character: reference.range.start.character + offset,
      },
      checked,
      service,
    );
    assert.deepEqual(target, {
      path: planPath,
      line: declarationLine + 1,
      startCharacter: 8,
      endCharacter: 10,
      originLine: reference.range.start.line + 1,
      originStartCharacter: reference.range.start.character,
      originEndCharacter: reference.range.end.character,
    });
  }
});
