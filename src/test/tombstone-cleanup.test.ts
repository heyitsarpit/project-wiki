import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";

import { checkRepository } from "../repository-check.js";
import { listRepositoryFiles } from "../repository-discovery.js";
import { compareRepositoryText } from "../repository-order.js";
import { parseDocument } from "../document.js";
import { analyzeSpecDocument } from "../formatter.js";
import { analyzePhaseTasksArtifact } from "../workflow-artifacts.js";
import {
  buildTombstoneCleanupProposal,
  cleanupTombstones,
} from "../workflow-mutations.js";

const previousStateHome = process.env.XDG_STATE_HOME;
let isolatedStateHome: string | undefined;

before(async () => {
  isolatedStateHome = await mkdtemp(
    join(tmpdir(), "workflow-tombstone-cleanup-state-"),
  );
  process.env.XDG_STATE_HOME = isolatedStateHome;
});

after(async () => {
  if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME;
  else process.env.XDG_STATE_HOME = previousStateHome;
  if (isolatedStateHome)
    await rm(isolatedStateHome, { recursive: true, force: true });
});

async function writeFixture(
  root: string,
  path: string,
  source: string,
): Promise<void> {
  const absolutePath = join(root, path);
  await mkdir(join(absolutePath, ".."), { recursive: true });
  await writeFile(absolutePath, source);
  if (path !== "workflow/spec.index") {
    const specPaths = (await listRepositoryFiles(root))
      .map(({ path: candidate }) => candidate)
      .filter((candidate) => candidate.endsWith(".spec"))
      .sort(compareRepositoryText);
    await writeFile(
      join(root, "workflow/spec.index"),
      specPaths.length ? `${specPaths.join("\n")}\n` : "",
    );
  }
}

function pureCleanupInput(phases: readonly (readonly [string, string])[]) {
  const phaseArtifacts = phases.map(([path, source]) => ({
    path,
    model: analyzePhaseTasksArtifact(source, path).model,
    diagnostics: [],
  }));
  return {
    discovery: {
      plans: [],
      epics: [],
      logs: [],
      phases: phaseArtifacts,
      specs: [],
    },
    sources: {
      contents: new Map(phases),
      markdownSpecs: [],
    },
  };
}

const eligibleTombstone =
  "        T1\n            title Eligible tombstone\n            status tombstone\n            priority low\n            deletion_reason\n                No longer needed.\n            cleanup_when_unreferenced true\n";

test("pure cleanup merges same-file prior link removal and tombstone deletion", () => {
  const path = "workflow/tasks/Demo/P1.task";
  const original =
    "phase P1\n    title Cleanup\n    tasks\n" +
    eligibleTombstone +
    "        T2\n            title Former reference\n            status open\n            priority high\n            parent [@task.Demo.T1]\n";
  const afterLinkRemoval = original.replace(
    "            parent [@task.Demo.T1]\n",
    "",
  );
  const { discovery, sources } = pureCleanupInput([[path, original]]);

  const proposal = buildTombstoneCleanupProposal(discovery, sources, [
    { path, expected: original, content: afterLinkRemoval },
  ]);

  assert.equal(proposal.removedTaskCount, 1);
  assert.deepEqual(proposal.changes, [
    {
      path,
      expected: original,
      content:
        "phase P1\n    title Cleanup\n    tasks\n" +
        "        T2\n            title Former reference\n            status open\n            priority high\n",
    },
  ]);
});

test("pure cleanup removes a target when the prior change removes its last incoming reference", () => {
  const targetPath = "workflow/tasks/Demo/P1.task";
  const referencePath = "workflow/tasks/Demo/P2.task";
  const targetSource =
    "phase P1\n    title Target\n    tasks\n" + eligibleTombstone;
  const referenceSource =
    "phase P2\n    title Reference\n    tasks\n" +
    "        T2\n            title Reference task\n            status open\n            priority high\n            parent [@task.Demo.T1]\n";
  const afterLinkRemoval = referenceSource.replace(
    "            parent [@task.Demo.T1]\n",
    "",
  );
  const { discovery, sources } = pureCleanupInput([
    [targetPath, targetSource],
    [referencePath, referenceSource],
  ]);

  const proposal = buildTombstoneCleanupProposal(discovery, sources, [
    {
      path: referencePath,
      expected: referenceSource,
      content: afterLinkRemoval,
    },
  ]);

  assert.equal(proposal.removedTaskCount, 1);
  assert.deepEqual(proposal.changes, [
    {
      path: targetPath,
      expected: targetSource,
      content: "phase P1\n    title Target\n    tasks\n",
    },
    {
      path: referencePath,
      expected: referenceSource,
      content: afterLinkRemoval,
    },
  ]);
});

test("pure cleanup overlays a prior Markdown Spec reference removal", () => {
  const phasePath = "workflow/tasks/Demo/P1.task";
  const markdownPath = "notes.md";
  const phaseSource =
    "phase P1\n    title Target\n    tasks\n" + eligibleTombstone;
  const markdownSource =
    "# Notes\n\n```spec\nspec MarkdownSpec\nstatus proposed\nbasis inferred\nlocation docs\n" +
    "derives_from [@task.Demo.T1]\n```\n";
  const markdownModel = analyzeSpecDocument(
    parseDocument(markdownSource, "markdown"),
  ).model;
  const afterLinkRemoval = markdownSource.replace(
    "derives_from [@task.Demo.T1]\n",
    "",
  );
  const { discovery, sources: phaseSources } = pureCleanupInput([
    [phasePath, phaseSource],
  ]);
  const sources = {
    contents: new Map([
      ...phaseSources.contents,
      [markdownPath, markdownSource],
    ]),
    markdownSpecs: [
      { path: markdownPath, source: markdownSource, model: markdownModel },
    ],
  };

  const proposal = buildTombstoneCleanupProposal(discovery, sources, [
    {
      path: markdownPath,
      expected: markdownSource,
      content: afterLinkRemoval,
    },
  ]);

  assert.equal(proposal.removedTaskCount, 1);
  assert.deepEqual(proposal.changes, [
    { path: markdownPath, expected: markdownSource, content: afterLinkRemoval },
    {
      path: phasePath,
      expected: phaseSource,
      content: "phase P1\n    title Target\n    tasks\n",
    },
  ]);
});

test("pure cleanup parses captured Markdown Specs when models are omitted", () => {
  const phasePath = "workflow/tasks/Demo/P1.task";
  const markdownPath = "notes.md";
  const phaseSource =
    "phase P1\n    title Target\n    tasks\n" + eligibleTombstone;
  const markdownSource =
    "# Notes\n\n```spec\nspec MarkdownSpec\nstatus proposed\nbasis inferred\nlocation docs\n" +
    "derives_from [@task.Demo.T1]\n```\n";
  const { discovery, sources: phaseSources } = pureCleanupInput([
    [phasePath, phaseSource],
  ]);
  const sources = {
    contents: new Map([
      ...phaseSources.contents,
      [markdownPath, markdownSource],
    ]),
  };

  const proposal = buildTombstoneCleanupProposal(discovery, sources);

  assert.equal(proposal.removedTaskCount, 0);
  assert.deepEqual(proposal.changes, []);
});

test("pure cleanup preserves a tombstone while another incoming reference remains", () => {
  const targetPath = "workflow/tasks/Demo/P1.task";
  const removedReferencePath = "workflow/tasks/Demo/P2.task";
  const liveReferencePath = "workflow/tasks/Demo/P3.task";
  const targetSource =
    "phase P1\n    title Target\n    tasks\n" + eligibleTombstone;
  const reference = (phaseId: string, taskId: string) =>
    `phase ${phaseId}\n    title Reference\n    tasks\n` +
    `        ${taskId}\n            title Reference task\n            status open\n            priority high\n            parent [@task.Demo.T1]\n`;
  const removedSource = reference("P2", "T2");
  const liveSource = reference("P3", "T3");
  const afterLinkRemoval = removedSource.replace(
    "            parent [@task.Demo.T1]\n",
    "",
  );
  const { discovery, sources } = pureCleanupInput([
    [targetPath, targetSource],
    [removedReferencePath, removedSource],
    [liveReferencePath, liveSource],
  ]);

  const proposal = buildTombstoneCleanupProposal(discovery, sources, [
    {
      path: removedReferencePath,
      expected: removedSource,
      content: afterLinkRemoval,
    },
  ]);

  assert.equal(proposal.removedTaskCount, 0);
  assert.deepEqual(proposal.changes, [
    {
      path: removedReferencePath,
      expected: removedSource,
      content: afterLinkRemoval,
    },
  ]);
});

test("pure cleanup stops a cascade at a non-candidate task reference", () => {
  const path = "workflow/tasks/Demo/P1.task";
  const source =
    "phase P1\n    title Cascade boundary\n    tasks\n" +
    eligibleTombstone +
    "        T2\n            title Candidate child\n            status tombstone\n            priority low\n            parent [@task.Demo.T1]\n            deletion_reason\n                Candidate child.\n            cleanup_when_unreferenced true\n" +
    "        T3\n            title Live reference\n            status open\n            priority high\n            parent [@task.Demo.T1]\n";
  const { discovery, sources } = pureCleanupInput([[path, source]]);

  const proposal = buildTombstoneCleanupProposal(discovery, sources, []);

  assert.equal(proposal.removedTaskCount, 1);
  assert.deepEqual(proposal.changes, [
    {
      path,
      expected: source,
      content:
        "phase P1\n    title Cascade boundary\n    tasks\n" +
        eligibleTombstone +
        "        T3\n            title Live reference\n            status open\n            priority high\n            parent [@task.Demo.T1]\n",
    },
  ]);
});

test("cleanup returns a structured no-write result for source drift before transaction", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-cleanup-source-drift-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFixture(
    root,
    "workflow/tasks/Demo/epic.task",
    "epic Demo\n    title Demo\n    status active\n",
  );
  const targetPath = "workflow/tasks/Demo/P1.task";
  const targetSource =
    "phase P1\n    title Cleanup\n    tasks\n" +
    "        T1\n            title Eligible tombstone\n            status tombstone\n            priority low\n            deletion_reason\n                No longer needed.\n            cleanup_when_unreferenced true\n";
  const nonTargetPath = "workflow/tasks/Demo/P2.task";
  const nonTargetSource = "phase P2\n    title Other\n    tasks\n";
  await writeFixture(root, targetPath, targetSource);
  await writeFixture(root, nonTargetPath, nonTargetSource);

  let interfered = false;
  const result = await cleanupTombstones(root, {
    observer: {
      onLayoutParse: () => undefined,
      onStage(stage) {
        if (stage === "proposal-built" && !interfered) {
          interfered = true;
          writeFileSync(
            join(root, nonTargetPath),
            nonTargetSource.replace("Other", "Changed"),
          );
        }
      },
    },
  });

  assert.equal(interfered, true);
  assert.deepEqual(result.diagnostics, [
    {
      code: "REPOSITORY_SOURCE_CHANGED",
      filePath: nonTargetPath,
      line: 1,
      message: `Repository source changed after preflight: ${nonTargetPath}`,
    },
  ]);
  assert.deepEqual(result.preview, []);
  assert.equal(result.written, false);
  assert.equal(await readFile(join(root, targetPath), "utf8"), targetSource);
});

test("cleanup still rejects source drift after the transaction is applied", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-cleanup-post-drift-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFixture(
    root,
    "workflow/tasks/Demo/epic.task",
    "epic Demo\n    title Demo\n    status active\n",
  );
  const targetPath = "workflow/tasks/Demo/P1.task";
  const targetSource =
    "phase P1\n    title Cleanup\n    tasks\n" +
    "        T1\n            title Eligible tombstone\n            status tombstone\n            priority low\n            deletion_reason\n                No longer needed.\n            cleanup_when_unreferenced true\n";
  const nonTargetPath = "workflow/tasks/Demo/P2.task";
  const nonTargetSource = "phase P2\n    title Other\n    tasks\n";
  await writeFixture(root, targetPath, targetSource);
  await writeFixture(root, nonTargetPath, nonTargetSource);

  await assert.rejects(
    cleanupTombstones(root, {
      observer: {
        onLayoutParse: () => undefined,
        onStage(stage) {
          if (stage === "transaction-applied") {
            writeFileSync(
              join(root, nonTargetPath),
              nonTargetSource.replace("Other", "Changed"),
            );
          }
        },
      },
    }),
    /Repository source changed after preflight: workflow\/tasks\/Demo\/P2\.task/,
  );

  assert.equal(
    await readFile(join(root, targetPath), "utf8"),
    "phase P1\n    title Cleanup\n    tasks\n",
  );
});

test("cleanup validates a Markdown spec only once when removing a tombstone", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-markdown-tombstone-cleanup-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFixture(
    root,
    "workflow/tasks/Demo/epic.task",
    "epic Demo\n    title Demo\n    status active\n",
  );
  const phaseSource =
    "phase P1\n    title Cleanup\n    tasks\n" +
    "        T1\n            title Eligible tombstone\n            status tombstone\n            priority low\n            deletion_reason\n                No longer needed.\n            cleanup_when_unreferenced true\n";
  const expectedPhase = "phase P1\n    title Cleanup\n    tasks\n";
  await writeFixture(root, "workflow/tasks/Demo/P1.task", phaseSource);
  await writeFixture(
    root,
    "notes.md",
    "# Notes\n\n```spec\nspec MarkdownSpec\nstatus proposed\nbasis inferred\nlocation docs\n```\n",
  );
  await writeFixture(root, "workflow/spec.index", "");

  const repository = await checkRepository(root);
  const preview = await cleanupTombstones(root, { dryRun: true });
  const afterPreview = await readFile(
    join(root, "workflow/tasks/Demo/P1.task"),
    "utf8",
  );
  const result = await cleanupTombstones(root);
  const afterCleanup = await readFile(
    join(root, "workflow/tasks/Demo/P1.task"),
    "utf8",
  );

  assert.deepEqual(
    {
      repositoryOkay: repository.ok,
      previewDiagnostics: preview.diagnostics,
      previewWritten: preview.written,
      previewTargets: preview.preview.map(({ path, action }) => [path, action]),
      unchangedAfterPreview: afterPreview === phaseSource,
      resultDiagnostics: result.diagnostics,
      resultWritten: result.written,
      phaseAfterCleanup: afterCleanup,
    },
    {
      repositoryOkay: true,
      previewDiagnostics: [],
      previewWritten: false,
      previewTargets: [["workflow/tasks/Demo/P1.task", "update"]],
      unchangedAfterPreview: true,
      resultDiagnostics: [],
      resultWritten: true,
      phaseAfterCleanup: expectedPhase,
    },
  );
  assert.equal(preview.removedTaskCount, 1);
  assert.equal(result.removedTaskCount, 1);
});

test("cleanup previews eligible tombstone record removal and preserves all other phase bytes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-t2b-tombstone-cleanup-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFixture(
    root,
    "workflow/tasks/Demo/epic.task",
    "epic Demo\n    title Demo\n    status active\n",
  );
  const tombstoneRecord =
    "        T1\r\n            title Remove this task\r\n            status tombstone\r\n            priority low\r\n            deletion_reason\r\n                No longer needed.\r\n            cleanup_when_unreferenced true\r\n            comment 2026-09-26T12:00:00Z\r\n                First nested comment line.\r\n                Second nested comment line.\r\n";
  const completedRecord =
    "        T2\r\n            title Keep completed task\r\n            status done\r\n            priority medium\r\n            cleanup_when_unreferenced true\r\n";
  const unflaggedTombstoneRecord =
    "        T3\r\n            title Keep unflagged tombstone\r\n            status tombstone\r\n            priority low\r\n            deletion_reason\r\n                Retain unless explicitly cleanup marked.\r\n            cleanup_when_unreferenced false\r\n";
  const phaseSource =
    "phase P1\r\n    title Build\r\n    tasks\r\n" +
    tombstoneRecord +
    "\r\n" +
    completedRecord +
    unflaggedTombstoneRecord;
  const expectedPhase =
    "phase P1\r\n    title Build\r\n    tasks\r\n\r\n" +
    completedRecord +
    unflaggedTombstoneRecord;
  await writeFixture(root, "workflow/tasks/Demo/P1.task", phaseSource);

  const preview = await cleanupTombstones(root, { dryRun: true });

  assert.equal(preview.written, false);
  assert.equal(preview.removedTaskCount, 1);
  assert.deepEqual(preview.diagnostics, []);
  assert.deepEqual(
    preview.preview.map(({ path, action, after }) => [path, action, after]),
    [["workflow/tasks/Demo/P1.task", "update", expectedPhase]],
  );
  assert.equal(
    await readFile(join(root, "workflow/tasks/Demo/P1.task"), "utf8"),
    phaseSource,
  );

  const result = await cleanupTombstones(root);

  assert.equal(result.written, true);
  assert.equal(result.removedTaskCount, 1);
  assert.deepEqual(result.diagnostics, []);
  assert.equal(
    await readFile(join(root, "workflow/tasks/Demo/P1.task"), "utf8"),
    expectedPhase,
  );
});

test("cleanup cascades tombstones and keeps the now-empty phase file", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-t2b-tombstone-cascade-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFixture(
    root,
    "workflow/tasks/Demo/epic.task",
    "epic Demo\n    title Demo\n    status active\n",
  );
  const phaseSource =
    "phase P1\n    title Cascade\n    tasks\n" +
    "        T1\n            title Parent tombstone\n            status tombstone\n            priority low\n            deletion_reason\n                Parent can be removed after its child.\n            cleanup_when_unreferenced true\n" +
    "        T2\n            title Child tombstone\n            status tombstone\n            priority low\n            parent [@task.Demo.T1]\n            deletion_reason\n                Child is the first cascade leaf.\n            cleanup_when_unreferenced true\n";
  const expectedPhase = "phase P1\n    title Cascade\n    tasks\n";
  await writeFixture(root, "workflow/tasks/Demo/P1.task", phaseSource);

  const preview = await cleanupTombstones(root, { dryRun: true });

  assert.equal(preview.written, false);
  assert.equal(preview.removedTaskCount, 2);
  assert.deepEqual(preview.diagnostics, []);
  assert.deepEqual(
    preview.preview.map(({ path, action, after }) => [path, action, after]),
    [["workflow/tasks/Demo/P1.task", "update", expectedPhase]],
  );
  assert.equal(
    await readFile(join(root, "workflow/tasks/Demo/P1.task"), "utf8"),
    phaseSource,
  );

  const result = await cleanupTombstones(root);

  assert.equal(result.written, true);
  assert.equal(result.removedTaskCount, 2);
  assert.deepEqual(result.diagnostics, []);
  assert.equal(
    await readFile(join(root, "workflow/tasks/Demo/P1.task"), "utf8"),
    expectedPhase,
  );
});

test("cleanup keeps tombstones referenced by tasks, an Epic, Specs, or Markdown Specs", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-t2b-tombstone-references-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  const epicSource =
    "epic Outside\n    title Outside\n    status active\n    blocked_by [@task.Demo.T3]\n";
  const candidate = (id: string) =>
    `        ${id}\n            title Keep referenced ${id}\n            status tombstone\n            priority low\n            deletion_reason\n                Preserve this referenced tombstone.\n            cleanup_when_unreferenced true\n`;
  const phaseOne =
    "phase P1\n    title Cleanup targets\n    tasks\n" +
    candidate("T1") +
    candidate("T2") +
    candidate("T3") +
    candidate("T4") +
    candidate("T5");
  const phaseTwo =
    "phase P2\n    title Cross-phase references\n    tasks\n" +
    "        T10\n            title Child in another phase\n            status open\n            priority high\n            parent [@task.Demo.T1]\n" +
    "        T11\n            title Blocked task\n            status open\n            priority high\n            blocked_by [@task.Demo.T2]\n";
  const planSource =
    "plan Workflow\n    title Workflow\n    goal\n        Keep mixed provenance targets valid.\n    outcomes\n        O1 Preserve IDs.\n";
  const specSource =
    "spec CleanupSpec\nstatus proposed\nbasis inferred\nlocation tests\nderives_from [@plan.Workflow.O1, @task.Demo.T4]\n";
  const markdownSource =
    "# Cleanup notes\r\n\r\n```spec\r\nspec CleanupMarkdown\r\nstatus proposed\r\nbasis inferred\r\nlocation docs\r\nderives_from [@plan.Workflow.O1, @task.Demo.T5]\r\n```\r\n";
  await writeFixture(
    root,
    "workflow/tasks/Demo/epic.task",
    "epic Demo\n    title Demo\n    status active\n",
  );
  await writeFixture(root, "workflow/tasks/Outside/epic.task", epicSource);
  await writeFixture(root, "workflow/tasks/Demo/P1.task", phaseOne);
  await writeFixture(root, "workflow/tasks/Demo/P2.task", phaseTwo);
  await writeFixture(root, "workflow/plans/Workflow.plan", planSource);
  await writeFixture(root, "specs/cleanup.spec", specSource);
  await writeFixture(root, "notes/cleanup.md", markdownSource);

  const result = await cleanupTombstones(root);

  assert.equal(result.written, false);
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(result.preview, []);
  assert.equal(
    await readFile(join(root, "workflow/tasks/Outside/epic.task"), "utf8"),
    epicSource,
  );
  assert.equal(
    await readFile(join(root, "workflow/tasks/Demo/P1.task"), "utf8"),
    phaseOne,
  );
  assert.equal(
    await readFile(join(root, "workflow/tasks/Demo/P2.task"), "utf8"),
    phaseTwo,
  );
  assert.equal(
    await readFile(join(root, "specs/cleanup.spec"), "utf8"),
    specSource,
  );
  assert.equal(
    await readFile(join(root, "notes/cleanup.md"), "utf8"),
    markdownSource,
  );
});

test("malformed workflow, .spec, or fenced references refuse the entire cleanup", async (t) => {
  const malformedInputs = [
    {
      filePath: "workflow/tasks/Demo/P1.task",
      contents:
        "phase P1\n    title Cleanup\n    tasks\n" +
        "        T1\n            title Eligible\n            status tombstone\n            priority low\n            deletion_reason\n                Remove when unreferenced.\n            cleanup_when_unreferenced true\n" +
        "        T2\n            title Malformed task ref\n            status open\n            priority high\n            blocked_by [@task.Demo]\n",
    },
    {
      filePath: "workflow/tasks/Demo/P1.task",
      contents:
        "phase P1\n    title Cleanup\n    tasks\n" +
        "        T1\n            title Eligible\n            status tombstone\n            priority low\n            deletion_reason\n                Remove when unreferenced.\n            cleanup_when_unreferenced true\n" +
        "        T2\n            title Invalid provenance target\n            status open\n            priority high\n            derives_from [@task.Demo.T1]\n" +
        "        T3\n            title Invalid satisfaction target\n            status open\n            priority high\n            satisfies [@task.Demo.T1]\n",
    },
    {
      filePath: "specs/bad.spec",
      contents:
        "spec BadReference\nstatus proposed\nbasis inferred\nlocation tests\nderives_from [@task.Demo]\n",
    },
    {
      filePath: "notes/bad.md",
      contents:
        "# Notes\n\n```spec\nspec BadMarkdownReference\nstatus proposed\nbasis inferred\nlocation docs\nderives_from [@task.Demo]\n```\n",
    },
  ] as const;

  for (const malformed of malformedInputs) {
    const root = await mkdtemp(
      join(tmpdir(), "workflow-t2b-tombstone-malformed-"),
    );
    t.after(async () => rm(root, { recursive: true, force: true }));
    const phase =
      "phase P1\n    title Cleanup\n    tasks\n" +
      "        T1\n            title Eligible\n            status tombstone\n            priority low\n            deletion_reason\n                Remove when unreferenced.\n            cleanup_when_unreferenced true\n";
    await writeFixture(
      root,
      "workflow/tasks/Demo/epic.task",
      "epic Demo\n    title Demo\n    status active\n",
    );
    await writeFixture(root, "workflow/tasks/Demo/P1.task", phase);
    await writeFixture(root, malformed.filePath, malformed.contents);
    const phaseBefore = await readFile(
      join(root, "workflow/tasks/Demo/P1.task"),
      "utf8",
    );

    const result = await cleanupTombstones(root);

    assert.equal(result.written, false);
    assert.deepEqual(result.preview, []);
    assert.ok(result.diagnostics.length > 0);
    assert.equal(
      await readFile(join(root, "workflow/tasks/Demo/P1.task"), "utf8"),
      phaseBefore,
    );
  }
});

test("cleanup refuses unresolved typed references before selecting tombstones", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-t2b-tombstone-unresolved-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFixture(
    root,
    "workflow/tasks/Demo/epic.task",
    "epic Demo\n    title Demo\n    status active\n",
  );
  const phaseSource =
    "phase P1\n    title Cleanup\n    tasks\n" +
    "        T1\n            title Eligible\n            status tombstone\n            priority low\n            deletion_reason\n                Remove when unreferenced.\n            cleanup_when_unreferenced true\n" +
    "        T2\n            title Unresolved task edge\n            status open\n            priority high\n            blocked_by [@task.Demo.T404]\n";
  await writeFixture(root, "workflow/tasks/Demo/P1.task", phaseSource);

  const result = await cleanupTombstones(root);

  assert.equal(result.written, false);
  assert.deepEqual(result.preview, []);
  assert.ok(
    result.diagnostics.some(({ code }) => code === "UNRESOLVED_TASK_REFERENCE"),
  );
  assert.equal(
    await readFile(join(root, "workflow/tasks/Demo/P1.task"), "utf8"),
    phaseSource,
  );
});

test("cleanup refuses a cyclic tombstone component without writing", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-t2b-tombstone-cycle-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFixture(
    root,
    "workflow/tasks/Demo/epic.task",
    "epic Demo\n    title Demo\n    status active\n",
  );
  const phaseSource =
    "phase P1\n    title Cycle\n    tasks\n" +
    "        T1\n            title First tombstone\n            status tombstone\n            priority low\n            parent [@task.Demo.T2]\n            deletion_reason\n                In a parent cycle.\n            cleanup_when_unreferenced true\n" +
    "        T2\n            title Second tombstone\n            status tombstone\n            priority low\n            parent [@task.Demo.T1]\n            deletion_reason\n                In a parent cycle.\n            cleanup_when_unreferenced true\n";
  await writeFixture(root, "workflow/tasks/Demo/P1.task", phaseSource);

  const result = await cleanupTombstones(root);

  assert.equal(result.written, false);
  assert.deepEqual(result.preview, []);
  assert.ok(
    result.diagnostics.some(({ code }) => code === "TASK_PARENT_CYCLE"),
  );
  assert.equal(
    await readFile(join(root, "workflow/tasks/Demo/P1.task"), "utf8"),
    phaseSource,
  );
});
