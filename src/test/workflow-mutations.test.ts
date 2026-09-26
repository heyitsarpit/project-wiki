import assert from "node:assert/strict";
import { chmod, lstat, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { renameLogicalId } from "../workflow-mutations.js";

async function writeFixture(root: string, path: string, source: string): Promise<void> {
  const absolutePath = join(root, path);
  await mkdir(join(absolutePath, ".."), { recursive: true });
  await writeFile(absolutePath, source);
}

test("task ID rename previews and atomically updates task and spec references", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-t2b-rename-"));
  t.after(async () => rm(root, { recursive: true, force: true }));

  await writeFixture(
    root,
    "workflow/tasks/Demo/epic.task",
    "epic Demo\n    title Demo\n    status active\n",
  );
  await writeFixture(
    root,
    "workflow/tasks/Demo/P1.task",
    "phase P1\n    title Build\n    tasks\n        T1\n            title First\n            status open\n            priority P1\n        T2\n            title Second\n            status open\n            priority P1\n            PARENT [@task.Demo.T1]\n",
  );
  await writeFixture(
    root,
    "workflow/plans/RebuildWorkflow.plan",
    "plan RebuildWorkflow\n    title Rebuild\n    goal\n        Rebuild the workflow.\n    outcomes\n        O1 Keep provenance intact.\n",
  );
  await writeFixture(
    root,
    "specs/demo.spec",
    "spec DemoSpec\nstatus proposed\nbasis inferred\nlocation tests\nDERIVES_FROM [@plan.RebuildWorkflow.O1, @task.Demo.T1]\n",
  );
  const markdownSource =
    "# Notes\r\n\r\n```spec\r\nspec MarkdownSpec\r\nstatus proposed\r\nbasis inferred\r\nlocation docs\r\nDERIVES_FROM [@task.Demo.T1]\r\n```\r\n\r\nKeep this suffix.\r\n";
  await writeFixture(root, "notes/trace.md", markdownSource);

  const phasePath = join(root, "workflow/tasks/Demo/P1.task");
  const specPath = join(root, "specs/demo.spec");
  const markdownPath = join(root, "notes/trace.md");
  const beforePhase = await readFile(phasePath, "utf8");
  const beforeSpec = await readFile(specPath, "utf8");

  const preview = await renameLogicalId(root, {
    kind: "task",
    epicId: "Demo",
    oldId: "T1",
    newId: "T1A",
    dryRun: true,
  });

  assert.equal(preview.written, false);
  assert.deepEqual(preview.diagnostics, []);
  assert.deepEqual(
    preview.preview.map(({ path }) => path),
    ["notes/trace.md", "specs/demo.spec", "workflow/tasks/Demo/P1.task"],
  );
  assert.match(
    preview.preview.find(({ path }) => path === "notes/trace.md")?.after ?? "",
    /DERIVES_FROM \[@task\.Demo\.T1A\]/,
  );
  assert.equal(await readFile(phasePath, "utf8"), beforePhase);
  assert.equal(await readFile(specPath, "utf8"), beforeSpec);
  assert.equal(await readFile(markdownPath, "utf8"), markdownSource);

  const result = await renameLogicalId(root, {
    kind: "task",
    epicId: "Demo",
    oldId: "T1",
    newId: "T1A",
  });

  assert.equal(result.written, true);
  assert.match(await readFile(phasePath, "utf8"), /\n        T1A\n/);
  assert.match(await readFile(phasePath, "utf8"), /PARENT \[@task\.Demo\.T1A\]/);
  assert.match(
    await readFile(specPath, "utf8"),
    /DERIVES_FROM \[@plan\.RebuildWorkflow\.O1, @task\.Demo\.T1A\]/,
  );
  assert.equal(
    await readFile(markdownPath, "utf8"),
    markdownSource.replace("@task.Demo.T1]", "@task.Demo.T1A]"),
  );
});

test("plan ID rename previews a path move and updates typed references without touching Markdown surroundings", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-t2b-plan-rename-"));
  t.after(async () => rm(root, { recursive: true, force: true }));

  const planSource =
    "plan OldPlan\n    title Old plan\n    goal\n        Keep IDs stable.\n    outcomes\n        O1 Preserve outcomes.\n    decisions\n        D1 Preserve decisions.\n    constraints\n        C1 Preserve constraints.\n    questions\n        Q1 Preserve questions.\n";
  await writeFixture(root, "workflow/plans/OldPlan.plan", planSource);
  await writeFixture(
    root,
    "workflow/tasks/Demo/epic.task",
    "epic Demo\n    title Demo\n    status active\n    DERIVES_FROM [@plan.OldPlan, @plan.OldPlan.O1]\n",
  );
  await writeFixture(
    root,
    "workflow/tasks/Demo/P1.task",
    "phase P1\n    title Build\n    tasks\n        T1\n            title First\n            status open\n            priority P1\n            DERIVES_FROM [@plan.OldPlan.D1]\n            SATISFIES [@plan.OldPlan.O1]\n",
  );
  await writeFixture(
    root,
    "specs/demo.spec",
    "spec DemoSpec\nstatus proposed\nbasis inferred\nlocation tests\nDERIVES_FROM [@plan.OldPlan.Q1]\n",
  );
  const markdownSource =
    "# Notes\r\n\r\n```spec\r\nspec MarkdownSpec\r\nstatus proposed\r\nbasis inferred\r\nlocation docs\r\nDERIVES_FROM [@plan.OldPlan.C1]\r\n```\r\n\r\nKeep this suffix.\r\n";
  await writeFixture(root, "notes/trace.md", markdownSource);

  const preview = await renameLogicalId(root, {
    kind: "plan",
    oldId: "OldPlan",
    newId: "NewPlan",
    dryRun: true,
  });

  assert.deepEqual(preview.diagnostics, []);
  assert.deepEqual(
    preview.preview.map(({ path, action }) => [path, action]),
    [
      ["notes/trace.md", "update"],
      ["specs/demo.spec", "update"],
      ["workflow/plans/NewPlan.plan", "create"],
      ["workflow/plans/OldPlan.plan", "delete"],
      ["workflow/tasks/Demo/P1.task", "update"],
      ["workflow/tasks/Demo/epic.task", "update"],
    ],
  );
  assert.equal(await readFile(join(root, "workflow/plans/OldPlan.plan"), "utf8"), planSource);
  assert.equal(await readFile(join(root, "notes/trace.md"), "utf8"), markdownSource);

  const result = await renameLogicalId(root, {
    kind: "plan",
    oldId: "OldPlan",
    newId: "NewPlan",
  });

  assert.equal(result.written, true);
  assert.equal(
    await readFile(join(root, "workflow/plans/NewPlan.plan"), "utf8"),
    planSource.replace("plan OldPlan", "plan NewPlan"),
  );
  await assert.rejects(readFile(join(root, "workflow/plans/OldPlan.plan"), "utf8"), {
    code: "ENOENT",
  });
  assert.match(
    await readFile(join(root, "workflow/tasks/Demo/epic.task"), "utf8"),
    /DERIVES_FROM \[@plan\.NewPlan, @plan\.NewPlan\.O1\]/,
  );
  assert.match(
    await readFile(join(root, "workflow/tasks/Demo/P1.task"), "utf8"),
    /@plan\.NewPlan\.D1/,
  );
  assert.match(
    await readFile(join(root, "workflow/tasks/Demo/P1.task"), "utf8"),
    /@plan\.NewPlan\.O1/,
  );
  assert.match(await readFile(join(root, "specs/demo.spec"), "utf8"), /@plan\.NewPlan\.Q1/);
  assert.equal(
    await readFile(join(root, "notes/trace.md"), "utf8"),
    markdownSource.replace("@plan.OldPlan.C1", "@plan.NewPlan.C1"),
  );
});

test("plan object ID rename preserves object kinds and updates every typed reference", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-t2b-plan-object-rename-"));
  t.after(async () => rm(root, { recursive: true, force: true }));

  const planSource =
    "plan OldPlan\n    title Old plan\n    goal\n        Keep stable object IDs.\n    outcomes\n        O1 Outcome.\n    decisions\n        D1 Decision.\n    constraints\n        C1 Constraint.\n    questions\n        Q1 Question.\n";
  await writeFixture(root, "workflow/plans/OldPlan.plan", planSource);
  await writeFixture(
    root,
    "workflow/tasks/Demo/epic.task",
    "epic Demo\n    title Demo\n    status active\n    DERIVES_FROM [@plan.OldPlan.O1, @plan.OldPlan.Q1]\n",
  );
  await writeFixture(
    root,
    "workflow/tasks/Demo/P1.task",
    "phase P1\n    title Build\n    tasks\n        T1\n            title First\n            status open\n            priority P1\n            DERIVES_FROM [@plan.OldPlan.D1, @plan.OldPlan.C1, @plan.OldPlan.Q1]\n            SATISFIES [@plan.OldPlan.O1]\n",
  );
  const specSource =
    "spec DemoSpec\nstatus proposed\nbasis inferred\nlocation tests\nDERIVES_FROM [@plan.OldPlan.O1, @plan.OldPlan.D1, @plan.OldPlan.C1, @plan.OldPlan.Q1]\n";
  await writeFixture(root, "specs/demo.spec", specSource);
  const markdownSource =
    "# Notes\r\n\r\n```spec\r\nspec MarkdownSpec\r\nstatus proposed\r\nbasis inferred\r\nlocation docs\r\nDERIVES_FROM [@plan.OldPlan.O1, @plan.OldPlan.D1, @plan.OldPlan.C1, @plan.OldPlan.Q1]\r\n```\r\n\r\nKeep this suffix.\r\n";
  await writeFixture(root, "notes/trace.md", markdownSource);

  const firstPreview = await renameLogicalId(root, {
    kind: "plan-object",
    planId: "OldPlan",
    oldId: "O1",
    newId: "O9",
    dryRun: true,
  });
  assert.deepEqual(firstPreview.diagnostics, []);
  assert.deepEqual(
    firstPreview.preview.map(({ path }) => path),
    [
      "notes/trace.md",
      "specs/demo.spec",
      "workflow/plans/OldPlan.plan",
      "workflow/tasks/Demo/P1.task",
      "workflow/tasks/Demo/epic.task",
    ],
  );
  assert.equal(await readFile(join(root, "specs/demo.spec"), "utf8"), specSource);
  assert.equal(await readFile(join(root, "notes/trace.md"), "utf8"), markdownSource);

  for (const [oldId, newId] of [
    ["O1", "O9"],
    ["D1", "D9"],
    ["C1", "C9"],
    ["Q1", "Q9"],
  ]) {
    const result = await renameLogicalId(root, {
      kind: "plan-object",
      planId: "OldPlan",
      oldId,
      newId,
    });
    assert.equal(result.written, true);
    assert.deepEqual(result.diagnostics, []);
  }

  const plan = await readFile(join(root, "workflow/plans/OldPlan.plan"), "utf8");
  assert.equal(
    plan,
    planSource
      .replace("O1 Outcome.", "O9 Outcome.")
      .replace("D1 Decision.", "D9 Decision.")
      .replace("C1 Constraint.", "C9 Constraint.")
      .replace("Q1 Question.", "Q9 Question."),
  );
  assert.match(plan, /O9 Outcome\./);
  assert.match(plan, /D9 Decision\./);
  assert.match(plan, /C9 Constraint\./);
  assert.match(plan, /Q9 Question\./);
  const phase = await readFile(join(root, "workflow/tasks/Demo/P1.task"), "utf8");
  assert.match(phase, /@plan\.OldPlan\.O9/);
  assert.match(phase, /@plan\.OldPlan\.D9/);
  assert.match(phase, /@plan\.OldPlan\.C9/);
  assert.match(phase, /@plan\.OldPlan\.Q9/);
  assert.match(await readFile(join(root, "specs/demo.spec"), "utf8"), /@plan\.OldPlan\.Q9/);
  assert.equal(
    await readFile(join(root, "notes/trace.md"), "utf8"),
    markdownSource
      .replace("@plan.OldPlan.O1", "@plan.OldPlan.O9")
      .replace("@plan.OldPlan.D1", "@plan.OldPlan.D9")
      .replace("@plan.OldPlan.C1", "@plan.OldPlan.C9")
      .replace("@plan.OldPlan.Q1", "@plan.OldPlan.Q9"),
  );
});

test("Plan and object dry runs preview edits while preserving source bytes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-t2b-plan-dry-run-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const source =
    "plan OldPlan\r\n    title Old plan  \r\n    goal\r\n        Preserve every unedited byte.\r\n    outcomes\r\n        O1 Outcome.\r\n";
  await writeFixture(root, "workflow/plans/OldPlan.plan", source);

  const planPreview = await renameLogicalId(root, {
    kind: "plan",
    oldId: "OldPlan",
    newId: "NewPlan",
    dryRun: true,
  });
  assert.equal(planPreview.written, false);
  assert.deepEqual(planPreview.diagnostics, []);
  assert.deepEqual(
    planPreview.preview.map(({ path, action }) => [path, action]),
    [
      ["workflow/plans/NewPlan.plan", "create"],
      ["workflow/plans/OldPlan.plan", "delete"],
    ],
  );
  assert.equal(await readFile(join(root, "workflow/plans/OldPlan.plan"), "utf8"), source);
  await assert.rejects(readFile(join(root, "workflow/plans/NewPlan.plan"), "utf8"), {
    code: "ENOENT",
  });

  const objectPreview = await renameLogicalId(root, {
    kind: "plan-object",
    planId: "OldPlan",
    oldId: "O1",
    newId: "O9",
    dryRun: true,
  });
  assert.equal(objectPreview.written, false);
  assert.deepEqual(objectPreview.diagnostics, []);
  assert.equal(objectPreview.preview[0]?.after, source.replace("O1 Outcome.", "O9 Outcome."));
  assert.equal(await readFile(join(root, "workflow/plans/OldPlan.plan"), "utf8"), source);
});

test("plan and plan object ID collisions fail without previewing or writing", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-t2b-plan-collision-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const oldPlan =
    "plan OldPlan\n    title Old plan\n    goal\n        Preserve IDs.\n    outcomes\n        O1 First outcome.\n        O2 Second outcome.\n";
  const newPlan =
    "plan NewPlan\n    title New plan\n    goal\n        Preserve IDs.\n    outcomes\n        O1 Other outcome.\n";
  await writeFixture(root, "workflow/plans/OldPlan.plan", oldPlan);
  await writeFixture(root, "workflow/plans/NewPlan.plan", newPlan);

  const planCollision = await renameLogicalId(root, {
    kind: "plan",
    oldId: "OldPlan",
    newId: "NewPlan",
  });
  assert.equal(planCollision.written, false);
  assert.deepEqual(planCollision.preview, []);
  assert.equal(planCollision.diagnostics[0]?.code, "PLAN_RENAME_COLLISION");

  const objectCollision = await renameLogicalId(root, {
    kind: "plan-object",
    planId: "OldPlan",
    oldId: "O1",
    newId: "O2",
  });
  assert.equal(objectCollision.written, false);
  assert.deepEqual(objectCollision.preview, []);
  assert.equal(objectCollision.diagnostics[0]?.code, "PLAN_OBJECT_RENAME_COLLISION");
  assert.equal(await readFile(join(root, "workflow/plans/OldPlan.plan"), "utf8"), oldPlan);
  assert.equal(await readFile(join(root, "workflow/plans/NewPlan.plan"), "utf8"), newPlan);
});

test("case-only plan renames fail with a stable diagnostic and preserve the original file", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-t2b-plan-case-rename-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const original =
    "plan OldPlan\n    title Old plan\n    goal\n        Preserve case-sensitive identity.\n";
  await writeFixture(root, "workflow/plans/OldPlan.plan", original);

  const result = await renameLogicalId(root, {
    kind: "plan",
    oldId: "OldPlan",
    newId: "oldplan",
    dryRun: true,
  });

  assert.equal(result.written, false);
  assert.deepEqual(result.preview, []);
  assert.equal(result.diagnostics[0]?.code, "CASE_ONLY_PLAN_RENAME");
  assert.equal(await readFile(join(root, "workflow/plans/OldPlan.plan"), "utf8"), original);

  const committedAttempt = await renameLogicalId(root, {
    kind: "plan",
    oldId: "OldPlan",
    newId: "oldplan",
  });
  assert.equal(committedAttempt.written, false);
  assert.deepEqual(committedAttempt.preview, []);
  assert.equal(committedAttempt.diagnostics[0]?.code, "CASE_ONLY_PLAN_RENAME");
  const originalPath = join(root, "workflow/plans/OldPlan.plan");
  assert.equal(await readFile(originalPath, "utf8"), original);
  const originalDetails = await lstat(originalPath);
  let lowercaseDetails;
  try {
    lowercaseDetails = await lstat(join(root, "workflow/plans/oldplan.plan"));
  } catch (error) {
    assert.ok(error instanceof Error && "code" in error && error.code === "ENOENT");
  }
  if (lowercaseDetails) {
    assert.equal(lowercaseDetails.dev, originalDetails.dev);
    assert.equal(lowercaseDetails.ino, originalDetails.ino);
  }
});

test("Plan ID rename preserves the source file mode at its new path", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-t2b-plan-mode-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFixture(
    root,
    "workflow/plans/OldPlan.plan",
    "plan OldPlan\n    title Old plan\n    goal\n        Preserve source permissions.\n    outcomes\n        O1 Keep the plan addressable.\n",
  );
  const sourcePath = join(root, "workflow/plans/OldPlan.plan");
  await chmod(sourcePath, 0o640);

  const result = await renameLogicalId(root, {
    kind: "plan",
    oldId: "OldPlan",
    newId: "NewPlan",
  });

  assert.equal(result.written, true);
  assert.equal((await lstat(join(root, "workflow/plans/NewPlan.plan"))).mode & 0o777, 0o640);
});
