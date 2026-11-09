import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { chmod, lstat, mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";

import { checkRepository } from "../repository-check.js";
import { listRepositoryFiles } from "../repository-discovery.js";
import { compareRepositoryText } from "../repository-order.js";
import { cleanupTombstones, renameLogicalId } from "../workflow-mutations.js";

const previousStateHome = process.env.XDG_STATE_HOME;
let isolatedStateHome: string | undefined;

before(async () => {
  isolatedStateHome = await mkdtemp(
    join(tmpdir(), "workflow-mutations-state-"),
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

test("logical-ID rename families and tombstone cleanup use the mutation lifecycle", async (t) => {
  const expectedStages = [
    "lock-acquired",
    "snapshot-captured",
    "checked-admitted",
    "proposal-built",
    "validated",
    "transaction-applied",
    "postcondition-verified",
  ];
  const assertStages = async (
    root: string,
    run: (onStage: (stage: string) => void) => Promise<unknown>,
  ) => {
    const stages: string[] = [];
    await run((stage) => stages.push(stage));
    assert.deepEqual(stages, expectedStages);
  };
  const routeObserver = (onStage: (stage: string) => void) => ({
    onStage,
    onLayoutParse: () => undefined,
  });
  const createRoot = async (name: string) => {
    const root = await mkdtemp(join(tmpdir(), `workflow-t2f-${name}-`));
    t.after(async () => rm(root, { recursive: true, force: true }));
    return root;
  };

  const taskRoot = await createRoot("task-lifecycle");
  await writeFixture(
    taskRoot,
    "workflow/tasks/Demo/epic.task",
    "epic Demo\n    title Demo\n    status active\n",
  );
  await writeFixture(
    taskRoot,
    "workflow/tasks/Demo/P1.task",
    "phase P1\n    title Build\n    tasks\n        T1\n            title First\n            status open\n            priority high\n",
  );
  await assertStages(taskRoot, (onStage) =>
    renameLogicalId(
      taskRoot,
      { kind: "task", epicId: "Demo", oldId: "T1", newId: "T2", dryRun: true },
      routeObserver(onStage),
    ),
  );

  const planRoot = await createRoot("plan-lifecycle");
  await writeFixture(
    planRoot,
    "workflow/plans/OldPlan.plan",
    "plan OldPlan\n    title Plan\n    goal\n        Keep this plan.\n",
  );
  await assertStages(planRoot, (onStage) =>
    renameLogicalId(
      planRoot,
      { kind: "plan", oldId: "OldPlan", newId: "NewPlan", dryRun: true },
      routeObserver(onStage),
    ),
  );

  const planObjectRoot = await createRoot("plan-object-lifecycle");
  await writeFixture(
    planObjectRoot,
    "workflow/plans/Plan.plan",
    "plan Plan\n    title Plan\n    goal\n        Keep this plan.\n    outcomes\n        O1 Stable outcome.\n",
  );
  await assertStages(planObjectRoot, (onStage) =>
    renameLogicalId(
      planObjectRoot,
      {
        kind: "plan-object",
        planId: "Plan",
        oldId: "O1",
        newId: "O2",
        dryRun: true,
      },
      routeObserver(onStage),
    ),
  );

  const epicRoot = await createRoot("epic-lifecycle");
  await writeFixture(
    epicRoot,
    "workflow/tasks/OldEpic/epic.task",
    "epic OldEpic\n    title Epic\n    status active\n",
  );
  await writeFixture(
    epicRoot,
    "workflow/tasks/OldEpic/P1.task",
    "phase P1\n    title Build\n    tasks\n",
  );
  await assertStages(epicRoot, (onStage) =>
    renameLogicalId(
      epicRoot,
      { kind: "epic", oldId: "OldEpic", newId: "NewEpic", dryRun: true },
      routeObserver(onStage),
    ),
  );

  const phaseRoot = await createRoot("phase-lifecycle");
  await writeFixture(
    phaseRoot,
    "workflow/tasks/Demo/epic.task",
    "epic Demo\n    title Demo\n    status active\n",
  );
  await writeFixture(
    phaseRoot,
    "workflow/tasks/Demo/P1.task",
    "phase P1\n    title Build\n    tasks\n",
  );
  await assertStages(phaseRoot, (onStage) =>
    renameLogicalId(
      phaseRoot,
      { kind: "phase", epicId: "Demo", oldId: "P1", newId: "P2", dryRun: true },
      routeObserver(onStage),
    ),
  );

  const cleanupRoot = await createRoot("cleanup-lifecycle");
  await writeFixture(
    cleanupRoot,
    "workflow/tasks/Demo/epic.task",
    "epic Demo\n    title Demo\n    status active\n",
  );
  await writeFixture(
    cleanupRoot,
    "workflow/tasks/Demo/P1.task",
    "phase P1\n    title Cleanup\n    tasks\n" +
      "        T1\n            title Eligible tombstone\n            status tombstone\n            priority low\n" +
      "            deletion_reason\n                No longer needed.\n            cleanup_when_unreferenced true\n",
  );
  await assertStages(cleanupRoot, (onStage) => {
    const options = {
      dryRun: true,
      observer: routeObserver(onStage),
    };
    return cleanupTombstones(cleanupRoot, options);
  });
});

test("rename refuses stale non-target, source inventory, and workflow/spec.index changes before writes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-t2f-drift-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFixture(
    root,
    "workflow/tasks/Demo/epic.task",
    "epic Demo\n    title Demo\n    status active\n",
  );
  const targetSource =
    "phase P1\n    title Build\n    tasks\n        T1\n            title First\n            status open\n            priority high\n";
  const nonTargetSource = "phase P2\n    title Verify\n    tasks\n";
  await writeFixture(root, "workflow/tasks/Demo/P1.task", targetSource);
  await writeFixture(root, "workflow/tasks/Demo/P2.task", nonTargetSource);

  const cases = [
    {
      name: "non-target source bytes",
      expectedError:
        /Repository source changed after preflight: workflow\/tasks\/Demo\/P2\.task/,
      interfere: () =>
        writeFileSync(
          join(root, "workflow/tasks/Demo/P2.task"),
          nonTargetSource.replace("Verify", "Changed"),
        ),
    },
    {
      name: "source candidate inventory",
      expectedError: /Repository source inventory changed after preflight/,
      interfere: () =>
        writeFileSync(
          join(root, "workflow/tasks/Demo/P9.task"),
          "phase P9\n    title Unexpected\n    tasks\n",
        ),
    },
    {
      name: "workflow/spec.index bytes",
      expectedError:
        /Repository source changed after preflight: workflow\/spec\.index/,
      interfere: () =>
        writeFileSync(
          join(root, "workflow/spec.index"),
          "specs/Unexpected.spec\n",
        ),
    },
  ] as const;

  for (const drift of cases) {
    let interfered = false;
    const observer = {
      onLayoutParse: () => undefined,
      onStage(stage: string) {
        if (stage === "proposal-built" && !interfered) {
          interfered = true;
          drift.interfere();
        }
      },
    };
    await assert.rejects(
      renameLogicalId(
        root,
        { kind: "task", epicId: "Demo", oldId: "T1", newId: "T2" },
        observer,
      ),
      drift.expectedError,
      drift.name,
    );
    assert.equal(interfered, true);
    assert.equal(
      await readFile(join(root, "workflow/tasks/Demo/P1.task"), "utf8"),
      targetSource,
    );
  }
});

function sourceSpanAtLine(source: string, line: number) {
  const lines = source.split(/\r?\n/);
  const start = lines
    .slice(0, line - 1)
    .reduce((offset, content) => offset + content.length + 2, 0);
  return { start, end: start + lines[line - 1]!.length };
}

test("mutation diagnostics retain source spans from admitted artifact analyses", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-t2d-diagnostic-spans-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const specSource = "spec Broken\r\nstatus proposed\r\n";
  const planSource = "not a plan\r\n";
  await writeFixture(root, "specs/Broken.spec", specSource);
  await writeFixture(root, "workflow/plans/Broken.plan", planSource);

  const result = await renameLogicalId(root, {
    kind: "plan",
    oldId: "Missing",
    newId: "Replacement",
  });

  for (const [code, filePath, source] of [
    ["METADATA_CARDINALITY", "specs/Broken.spec", specSource],
    ["PLAN_HEADER", "workflow/plans/Broken.plan", planSource],
  ] as const) {
    const diagnostic = result.diagnostics.find(
      (candidate) => candidate.code === code,
    );
    assert.ok(diagnostic, `expected ${code}`);
    assert.equal(diagnostic.filePath, filePath);
    assert.deepEqual(
      {
        start: Reflect.get(diagnostic, "start"),
        end: Reflect.get(diagnostic, "end"),
      },
      sourceSpanAtLine(source, diagnostic.line),
    );
  }
});

test("Markdown cleanup diagnostics retain whole-document CRLF source spans", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-t2d-markdown-spans-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const source =
    "# Notes\r\n\r\n```spec\r\nspec Broken\r\nstatus proposed\r\n```\r\n";
  await writeFixture(root, "notes/trace.md", source);

  const result = await cleanupTombstones(root);
  const diagnostic = result.diagnostics.find(
    ({ code }) => code === "METADATA_CARDINALITY",
  );

  assert.ok(diagnostic);
  assert.equal(diagnostic.filePath, "notes/trace.md");
  assert.ok(
    diagnostic.line > 1,
    "the source line includes the Markdown prefix",
  );
  assert.deepEqual(
    {
      start: Reflect.get(diagnostic, "start"),
      end: Reflect.get(diagnostic, "end"),
    },
    sourceSpanAtLine(source, diagnostic.line),
  );
  const sourceLine = source.split(/\r?\n/)[diagnostic.line - 1];
  assert.equal(source.slice(diagnostic.start!, diagnostic.end!), sourceLine);
});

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
    "phase P1\n    title Build\n    tasks\n        T1\n            title First\n            status open\n            priority high\n        T2\n            title Second\n            status open\n            priority high\n            parent [@task.Demo.T1]\n",
  );
  await writeFixture(
    root,
    "workflow/plans/RebuildWorkflow.plan",
    "plan RebuildWorkflow\n    title Rebuild\n    goal\n        Rebuild the workflow.\n    outcomes\n        O1 Keep provenance intact.\n",
  );
  await writeFixture(
    root,
    "specs/demo.spec",
    "spec DemoSpec\nstatus proposed\nbasis inferred\nlocation tests\nderives_from [@plan.RebuildWorkflow.O1, @task.Demo.T1]\n",
  );
  const markdownSource =
    "# Notes\r\n\r\n```spec\r\nspec MarkdownSpec\r\nstatus proposed\r\nbasis inferred\r\nlocation docs\r\nderives_from [@task.Demo.T1]\r\n```\r\n\r\nKeep this suffix.\r\n";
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
    /derives_from \[@task\.Demo\.T1A\]/,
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
  assert.match(
    await readFile(phasePath, "utf8"),
    /parent \[@task\.Demo\.T1A\]/,
  );
  assert.match(
    await readFile(specPath, "utf8"),
    /derives_from \[@plan\.RebuildWorkflow\.O1, @task\.Demo\.T1A\]/,
  );
  assert.equal(
    await readFile(markdownPath, "utf8"),
    markdownSource.replace("@task.Demo.T1]", "@task.Demo.T1A]"),
  );
});

test("task rename admits each changed artifact through one observed codec analysis", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-t2d-task-codec-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFixture(
    root,
    "workflow/tasks/Demo/epic.task",
    "epic Demo\n    title Demo\n    status active\n",
  );
  await writeFixture(
    root,
    "workflow/tasks/Demo/P1.task",
    "phase P1\n    title Build\n    tasks\n        T1\n            title First\n            status open\n            priority high\n        T2\n            title Second\n            status open\n            priority medium\n            parent [@task.Demo.T1]\n",
  );
  await writeFixture(
    root,
    "workflow/tasks/Demo/P2.task",
    "phase P2\n    title Verify\n    tasks\n        T3\n            title Third\n            status open\n            priority low\n            blocked_by [@task.Demo.T1]\n",
  );
  await writeFixture(
    root,
    "workflow/tasks/Consumer/epic.task",
    "epic Consumer\n    title Consumer\n    status active\n    blocked_by [@task.Demo.T1]\n",
  );
  await writeFixture(
    root,
    "specs/demo.spec",
    "spec DemoSpec\nstatus proposed\nbasis inferred\nlocation tests\nderives_from [@task.Demo.T1]\n",
  );

  const layoutParses: string[] = [];
  const schemaAdmissions: string[] = [];
  const result = await renameLogicalId(
    root,
    { kind: "task", epicId: "Demo", oldId: "T1", newId: "T1A", dryRun: true },
    {
      onLayoutParse: (kind) => layoutParses.push(kind),
      onSchemaDecode: (kind) => schemaAdmissions.push(kind),
    },
  );

  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.written, false);
  assert.deepEqual(layoutParses, [
    "phase-tasks",
    "phase-tasks",
    "epic",
    "spec",
  ]);
  assert.deepEqual(schemaAdmissions, [
    "phase-tasks",
    "phase-tasks",
    "epic",
    "spec",
  ]);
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
    "epic Demo\n    title Demo\n    status active\n    derives_from [@plan.OldPlan, @plan.OldPlan.O1]\n",
  );
  await writeFixture(
    root,
    "workflow/tasks/Demo/P1.task",
    "phase P1\n    title Build\n    tasks\n        T1\n            title First\n            status open\n            priority high\n            derives_from [@plan.OldPlan.D1]\n            satisfies [@plan.OldPlan.O1]\n",
  );
  await writeFixture(
    root,
    "specs/demo.spec",
    "spec DemoSpec\nstatus proposed\nbasis inferred\nlocation tests\nderives_from [@plan.OldPlan.Q1]\n",
  );
  const markdownSource =
    "# Notes\r\n\r\n```spec\r\nspec MarkdownSpec\r\nstatus proposed\r\nbasis inferred\r\nlocation docs\r\nderives_from [@plan.OldPlan.C1]\r\n```\r\n\r\nKeep this suffix.\r\n";
  await writeFixture(root, "notes/trace.md", markdownSource);

  const layoutParses: string[] = [];
  const schemaAdmissions: string[] = [];
  const preview = await renameLogicalId(
    root,
    {
      kind: "plan",
      oldId: "OldPlan",
      newId: "NewPlan",
      dryRun: true,
    },
    {
      onLayoutParse: (kind) => layoutParses.push(kind),
      onSchemaDecode: (kind) => schemaAdmissions.push(kind),
    },
  );

  assert.deepEqual(preview.diagnostics, []);
  assert.deepEqual(layoutParses, [
    "spec",
    "plan",
    "phase-tasks",
    "epic",
    "spec",
    "spec",
  ]);
  assert.deepEqual(schemaAdmissions, layoutParses);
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
  assert.equal(
    preview.preview.find(({ path }) => path === "notes/trace.md")?.after,
    markdownSource.replace("@plan.OldPlan.C1", "@plan.NewPlan.C1"),
  );
  assert.equal(
    await readFile(join(root, "workflow/plans/OldPlan.plan"), "utf8"),
    planSource,
  );
  assert.equal(
    await readFile(join(root, "notes/trace.md"), "utf8"),
    markdownSource,
  );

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
  await assert.rejects(
    readFile(join(root, "workflow/plans/OldPlan.plan"), "utf8"),
    {
      code: "ENOENT",
    },
  );
  assert.match(
    await readFile(join(root, "workflow/tasks/Demo/epic.task"), "utf8"),
    /derives_from \[@plan\.NewPlan, @plan\.NewPlan\.O1\]/,
  );
  assert.match(
    await readFile(join(root, "workflow/tasks/Demo/P1.task"), "utf8"),
    /@plan\.NewPlan\.D1/,
  );
  assert.match(
    await readFile(join(root, "workflow/tasks/Demo/P1.task"), "utf8"),
    /@plan\.NewPlan\.O1/,
  );
  assert.match(
    await readFile(join(root, "specs/demo.spec"), "utf8"),
    /@plan\.NewPlan\.Q1/,
  );
  assert.equal(
    await readFile(join(root, "notes/trace.md"), "utf8"),
    markdownSource.replace("@plan.OldPlan.C1", "@plan.NewPlan.C1"),
  );
});

test("plan object ID rename preserves object kinds and updates every typed reference", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-t2b-plan-object-rename-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));

  const planSource =
    "plan OldPlan\n    title Old plan\n    goal\n        Keep stable object IDs.\n    outcomes\n        O1 Outcome.\n    decisions\n        D1 Decision.\n    constraints\n        C1 Constraint.\n    questions\n        Q1 Question.\n    verification\n        V1 Verification.\n";
  await writeFixture(root, "workflow/plans/OldPlan.plan", planSource);
  await writeFixture(
    root,
    "workflow/tasks/Demo/epic.task",
    "epic Demo\n    title Demo\n    status active\n    derives_from [@plan.OldPlan.O1, @plan.OldPlan.Q1, @plan.OldPlan.V1]\n",
  );
  await writeFixture(
    root,
    "workflow/tasks/Demo/P1.task",
    "phase P1\n    title Build\n    tasks\n        T1\n            title First\n            status open\n            priority high\n            derives_from [@plan.OldPlan.D1, @plan.OldPlan.C1, @plan.OldPlan.Q1, @plan.OldPlan.V1]\n            satisfies [@plan.OldPlan.O1]\n",
  );
  const specSource =
    "spec DemoSpec\nstatus proposed\nbasis inferred\nlocation tests\nderives_from [@plan.OldPlan.O1, @plan.OldPlan.D1, @plan.OldPlan.C1, @plan.OldPlan.Q1, @plan.OldPlan.V1]\n";
  await writeFixture(root, "specs/demo.spec", specSource);
  const markdownSource =
    "# Notes\r\n\r\n```spec\r\nspec MarkdownSpec\r\nstatus proposed\r\nbasis inferred\r\nlocation docs\r\nderives_from [@plan.OldPlan.O1, @plan.OldPlan.D1, @plan.OldPlan.C1, @plan.OldPlan.Q1, @plan.OldPlan.V1]\r\n```\r\n\r\nKeep this suffix.\r\n";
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
  assert.equal(
    await readFile(join(root, "specs/demo.spec"), "utf8"),
    specSource,
  );
  assert.equal(
    await readFile(join(root, "notes/trace.md"), "utf8"),
    markdownSource,
  );

  for (const [oldId, newId] of [
    ["O1", "O9"],
    ["D1", "D9"],
    ["C1", "C9"],
    ["Q1", "Q9"],
    ["V1", "V9"],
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

  const plan = await readFile(
    join(root, "workflow/plans/OldPlan.plan"),
    "utf8",
  );
  assert.equal(
    plan,
    planSource
      .replace("O1 Outcome.", "O9 Outcome.")
      .replace("D1 Decision.", "D9 Decision.")
      .replace("C1 Constraint.", "C9 Constraint.")
      .replace("Q1 Question.", "Q9 Question.")
      .replace("V1 Verification.", "V9 Verification."),
  );
  assert.match(plan, /O9 Outcome\./);
  assert.match(plan, /D9 Decision\./);
  assert.match(plan, /C9 Constraint\./);
  assert.match(plan, /Q9 Question\./);
  assert.match(plan, /V9 Verification\./);
  const phase = await readFile(
    join(root, "workflow/tasks/Demo/P1.task"),
    "utf8",
  );
  assert.match(phase, /@plan\.OldPlan\.O9/);
  assert.match(phase, /@plan\.OldPlan\.D9/);
  assert.match(phase, /@plan\.OldPlan\.C9/);
  assert.match(phase, /@plan\.OldPlan\.Q9/);
  assert.match(phase, /@plan\.OldPlan\.V9/);
  assert.match(
    await readFile(join(root, "specs/demo.spec"), "utf8"),
    /@plan\.OldPlan\.Q9/,
  );
  assert.equal(
    await readFile(join(root, "notes/trace.md"), "utf8"),
    markdownSource
      .replace("@plan.OldPlan.O1", "@plan.OldPlan.O9")
      .replace("@plan.OldPlan.D1", "@plan.OldPlan.D9")
      .replace("@plan.OldPlan.C1", "@plan.OldPlan.C9")
      .replace("@plan.OldPlan.Q1", "@plan.OldPlan.Q9")
      .replace("@plan.OldPlan.V1", "@plan.OldPlan.V9"),
  );
});

test("plan object rename previews and rewrites one grouped member, arrays and prose links", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-t1k-plan-object-group-rename-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));

  await writeFixture(
    root,
    "workflow/plans/Roadmap.plan",
    "plan Roadmap\n    title Roadmap\n    goal\n        Preserve grouped provenance.\n    decisions\n        D1 First decision.\n    constraints\n        C1 Stable constraint.\n",
  );
  await writeFixture(
    root,
    "workflow/tasks/Demo/epic.task",
    "epic Demo\n    title Demo\n    status active\n",
  );
  const phaseSource =
    "phase P1\n    title Build\n    tasks\n        T1\n            title Mentions @plan.Roadmap.D1 as prose.\n            status open\n            priority high\n            derives_from @plan.Roadmap.{D1,C1}\n        T2\n            title Direct array reference\n            status open\n            priority medium\n            derives_from [@plan.Roadmap.D1, @plan.Roadmap.C1]\n";
  await writeFixture(root, "workflow/tasks/Demo/P1.task", phaseSource);
  await writeFixture(root, "workflow/spec.index", "");
  assert.equal((await checkRepository(root)).ok, true);

  const preview = await renameLogicalId(root, {
    kind: "plan-object",
    planId: "Roadmap",
    oldId: "D1",
    newId: "D9",
    dryRun: true,
  });

  const expectedPhase = phaseSource
    .replace("Mentions @plan.Roadmap.D1", "Mentions @plan.Roadmap.D9")
    .replace("@plan.Roadmap.{D1,C1}", "@plan.Roadmap.{D9,C1}")
    .replace(
      "[@plan.Roadmap.D1, @plan.Roadmap.C1]",
      "[@plan.Roadmap.D9, @plan.Roadmap.C1]",
    );
  assert.deepEqual(preview.diagnostics, []);
  assert.equal(preview.written, false);
  assert.equal(
    preview.preview.find(({ path }) => path === "workflow/tasks/Demo/P1.task")
      ?.after,
    expectedPhase,
  );
  assert.equal(
    await readFile(join(root, "workflow/tasks/Demo/P1.task"), "utf8"),
    phaseSource,
  );

  const result = await renameLogicalId(root, {
    kind: "plan-object",
    planId: "Roadmap",
    oldId: "D1",
    newId: "D9",
  });

  assert.equal(result.written, true);
  assert.deepEqual(result.diagnostics, []);
  assert.equal(
    await readFile(join(root, "workflow/tasks/Demo/P1.task"), "utf8"),
    expectedPhase,
  );
  assert.match(expectedPhase, /title Mentions @plan\.Roadmap\.D9 as prose\./);
  assert.equal((await checkRepository(root)).ok, true);
});

test("task rename previews and rewrites one grouped blocker, arrays and prose links", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-t1k-task-group-rename-"));
  t.after(async () => rm(root, { recursive: true, force: true }));

  await writeFixture(
    root,
    "workflow/tasks/Demo/epic.task",
    "epic Demo\n    title Demo\n    status active\n",
  );
  const phaseSource =
    "phase P1\n    title Build\n    tasks\n        T1\n            title First blocker\n            status open\n            priority high\n        T2\n            title Second blocker\n            status open\n            priority medium\n        T3\n            title Mentions @task.Demo.T1 as prose.\n            status open\n            priority high\n            blocked_by @task.Demo.{T1,T2}\n            description\n                Code keeps `@task.Demo.T1` and `@T1`; prose @T1 moves.\n                ```\n                @task.Demo.T1 in a fence stays.\n                ```\n        T4\n            title Direct array blocker\n            status open\n            priority low\n            blocked_by [@task.Demo.T1, @task.Demo.T2]\n";
  await writeFixture(root, "workflow/tasks/Demo/P1.task", phaseSource);
  await writeFixture(root, "workflow/spec.index", "");
  assert.equal((await checkRepository(root)).ok, true);

  const preview = await renameLogicalId(root, {
    kind: "task",
    epicId: "Demo",
    oldId: "T1",
    newId: "T10",
    dryRun: true,
  });

  const expectedPhase = phaseSource
    .replace("Mentions @task.Demo.T1 ", "Mentions @task.Demo.T10 ")
    .replace("        T1\n", "        T10\n")
    .replace("@task.Demo.{T1,T2}", "@task.Demo.{T10,T2}")
    .replace("prose @T1 moves", "prose @T10 moves")
    .replace(
      "[@task.Demo.T1, @task.Demo.T2]",
      "[@task.Demo.T10, @task.Demo.T2]",
    );
  assert.match(expectedPhase, /`@task\.Demo\.T1` and `@T1`/);
  assert.match(expectedPhase, /\n {16}@task\.Demo\.T1 in a fence stays\./);
  assert.deepEqual(preview.diagnostics, []);
  assert.equal(preview.written, false);
  assert.equal(
    preview.preview.find(({ path }) => path === "workflow/tasks/Demo/P1.task")
      ?.after,
    expectedPhase,
  );
  assert.equal(
    await readFile(join(root, "workflow/tasks/Demo/P1.task"), "utf8"),
    phaseSource,
  );

  const result = await renameLogicalId(root, {
    kind: "task",
    epicId: "Demo",
    oldId: "T1",
    newId: "T10",
  });

  assert.equal(result.written, true);
  assert.deepEqual(result.diagnostics, []);
  assert.equal(
    await readFile(join(root, "workflow/tasks/Demo/P1.task"), "utf8"),
    expectedPhase,
  );
  assert.match(expectedPhase, /title Mentions @task\.Demo\.T10 as prose\./);
  assert.equal((await checkRepository(root)).ok, true);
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
  assert.equal(
    await readFile(join(root, "workflow/plans/OldPlan.plan"), "utf8"),
    source,
  );
  await assert.rejects(
    readFile(join(root, "workflow/plans/NewPlan.plan"), "utf8"),
    {
      code: "ENOENT",
    },
  );

  const objectPreview = await renameLogicalId(root, {
    kind: "plan-object",
    planId: "OldPlan",
    oldId: "O1",
    newId: "O9",
    dryRun: true,
  });
  assert.equal(objectPreview.written, false);
  assert.deepEqual(objectPreview.diagnostics, []);
  assert.equal(
    objectPreview.preview[0]?.after,
    source.replace("O1 Outcome.", "O9 Outcome."),
  );
  assert.equal(
    await readFile(join(root, "workflow/plans/OldPlan.plan"), "utf8"),
    source,
  );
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
  assert.equal(
    objectCollision.diagnostics[0]?.code,
    "PLAN_OBJECT_RENAME_COLLISION",
  );
  assert.equal(
    await readFile(join(root, "workflow/plans/OldPlan.plan"), "utf8"),
    oldPlan,
  );
  assert.equal(
    await readFile(join(root, "workflow/plans/NewPlan.plan"), "utf8"),
    newPlan,
  );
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
  assert.equal(
    await readFile(join(root, "workflow/plans/OldPlan.plan"), "utf8"),
    original,
  );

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
    assert.ok(
      error instanceof Error && "code" in error && error.code === "ENOENT",
    );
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
  assert.equal(
    (await lstat(join(root, "workflow/plans/NewPlan.plan"))).mode & 0o777,
    0o640,
  );
});

test("Epic rename previews and moves its files, rewrites typed task namespaces, and preserves modes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-t2b-epic-rename-"));
  t.after(async () => {
    for (const directory of ["OldEpic", "NewEpic"]) {
      try {
        await chmod(join(root, "workflow/tasks", directory), 0o700);
      } catch (error) {
        if (
          !(
            error instanceof Error &&
            "code" in error &&
            error.code === "ENOENT"
          )
        )
          throw error;
      }
    }
    await rm(root, { recursive: true, force: true });
  });
  await writeFixture(
    root,
    "workflow/tasks/OldEpic/epic.task",
    "epic OldEpic\n    title Old Epic\n    status active\n",
  );
  await writeFixture(
    root,
    "workflow/tasks/OldEpic/P1.task",
    "phase P1\n    title Build\n    tasks\n        T1\n            title First\n            status open\n            priority high\n        T2\n            title Second\n            status open\n            priority high\n            parent [@task.OldEpic.T1]\n            blocked_by [@task.OldEpic.T1]\n",
  );
  await writeFixture(
    root,
    "workflow/tasks/OldEpic/P2.task",
    "phase P2\n    title Verify\n    tasks\n        T3\n            title Third\n            status open\n            priority medium\n",
  );
  await writeFixture(
    root,
    "workflow/tasks/Consumer/epic.task",
    "epic Consumer\n    title Consumer\n    status active\n    blocked_by [@task.OldEpic.T1]\n",
  );
  await writeFixture(
    root,
    "workflow/tasks/Consumer/P1.task",
    "phase P1\n    title Consume\n    tasks\n        T9\n            title Consumer task\n            status open\n            priority medium\n            blocked_by [@task.OldEpic.T2]\n",
  );
  await writeFixture(
    root,
    "workflow/plans/Workflow.plan",
    "plan Workflow\n    title Workflow\n    goal\n        Preserve valid provenance.\n    outcomes\n        O1 Keep plan references stable.\n",
  );
  const specSource =
    "spec EpicMigrationSpec\nstatus proposed\nbasis inferred\nlocation tests\nderives_from [@plan.Workflow.O1, @task.OldEpic.T2]\n";
  await writeFixture(root, "specs/distributed.spec", specSource);
  const markdownSource =
    "# Notes\r\n\r\n```spec\r\nspec MarkdownSpec\r\nstatus proposed\r\nbasis inferred\r\nlocation docs\r\nderives_from [@task.OldEpic.T3]\r\n```\r\n\r\nKeep this suffix.\r\n";
  await writeFixture(root, "notes/trace.md", markdownSource);
  const indexSource = "specs/distributed.spec\n";
  await writeFixture(root, "workflow/spec.index", indexSource);

  const oldEpicPath = join(root, "workflow/tasks/OldEpic/epic.task");
  const oldEpicDirectory = join(root, "workflow/tasks/OldEpic");
  const oldPhaseOnePath = join(root, "workflow/tasks/OldEpic/P1.task");
  const oldPhaseTwoPath = join(root, "workflow/tasks/OldEpic/P2.task");
  const epicDirectoryMode = 0o555;
  await chmod(oldEpicDirectory, epicDirectoryMode);
  await chmod(oldEpicPath, 0o640);
  await chmod(oldPhaseOnePath, 0o604);
  await chmod(oldPhaseTwoPath, 0o600);
  const originalFiles = await Promise.all(
    [oldEpicPath, oldPhaseOnePath, oldPhaseTwoPath].map((path) =>
      readFile(path, "utf8"),
    ),
  );

  const preview = await renameLogicalId(root, {
    kind: "epic",
    oldId: "OldEpic",
    newId: "NewEpic",
    dryRun: true,
  });

  assert.deepEqual(preview.diagnostics, []);
  assert.equal(preview.written, false);
  assert.deepEqual(
    preview.preview
      .filter(({ path }) => path.startsWith("workflow/tasks/"))
      .map(({ path, action }) => [path, action]),
    [
      ["workflow/tasks/Consumer/P1.task", "update"],
      ["workflow/tasks/Consumer/epic.task", "update"],
      ["workflow/tasks/NewEpic/P1.task", "create"],
      ["workflow/tasks/NewEpic/P2.task", "create"],
      ["workflow/tasks/NewEpic/epic.task", "create"],
      ["workflow/tasks/OldEpic/P1.task", "delete"],
      ["workflow/tasks/OldEpic/P2.task", "delete"],
      ["workflow/tasks/OldEpic/epic.task", "delete"],
    ],
  );
  await assert.rejects(lstat(join(root, "workflow/tasks/NewEpic")), {
    code: "ENOENT",
  });
  assert.deepEqual(
    await Promise.all(
      [oldEpicPath, oldPhaseOnePath, oldPhaseTwoPath].map((path) =>
        readFile(path, "utf8"),
      ),
    ),
    originalFiles,
  );
  assert.equal(
    await readFile(join(root, "specs/distributed.spec"), "utf8"),
    specSource,
  );
  assert.equal(
    await readFile(join(root, "notes/trace.md"), "utf8"),
    markdownSource,
  );
  assert.equal(
    await readFile(join(root, "workflow/spec.index"), "utf8"),
    indexSource,
  );

  const result = await renameLogicalId(root, {
    kind: "epic",
    oldId: "OldEpic",
    newId: "NewEpic",
  });

  assert.equal(result.written, true);
  assert.equal(
    await readFile(join(root, "workflow/tasks/NewEpic/epic.task"), "utf8"),
    "epic NewEpic\n    title Old Epic\n    status active\n",
  );
  const movedPhaseOne = await readFile(
    join(root, "workflow/tasks/NewEpic/P1.task"),
    "utf8",
  );
  assert.match(movedPhaseOne, /phase P1/);
  assert.match(movedPhaseOne, /parent \[@task\.NewEpic\.T1\]/);
  assert.match(movedPhaseOne, /blocked_by \[@task\.NewEpic\.T1\]/);
  assert.match(
    await readFile(join(root, "workflow/tasks/Consumer/epic.task"), "utf8"),
    /blocked_by \[@task\.NewEpic\.T1\]/,
  );
  assert.match(
    await readFile(join(root, "workflow/tasks/Consumer/P1.task"), "utf8"),
    /blocked_by \[@task\.NewEpic\.T2\]/,
  );
  assert.equal(
    await readFile(join(root, "specs/distributed.spec"), "utf8"),
    specSource.replace("@task.OldEpic.T2", "@task.NewEpic.T2"),
  );
  assert.equal(
    await readFile(join(root, "notes/trace.md"), "utf8"),
    markdownSource.replace("@task.OldEpic.T3", "@task.NewEpic.T3"),
  );
  assert.equal(
    await readFile(join(root, "workflow/spec.index"), "utf8"),
    indexSource,
  );
  assert.deepEqual(
    await Promise.all(
      ["epic.task", "P1.task", "P2.task"].map(
        async (name) =>
          (await lstat(join(root, "workflow/tasks/NewEpic", name))).mode &
          0o777,
      ),
    ),
    [0o640, 0o604, 0o600],
  );
  assert.equal(
    (await lstat(join(root, "workflow/tasks/NewEpic"))).mode & 0o777,
    epicDirectoryMode,
  );
  await assert.rejects(lstat(join(root, "workflow/tasks/OldEpic")), {
    code: "ENOENT",
  });
});

test("Epic rename collision and invalid repository preflight leave every source untouched", async (t) => {
  const collisionRoot = await mkdtemp(
    join(tmpdir(), "workflow-t2b-epic-collision-"),
  );
  t.after(async () => rm(collisionRoot, { recursive: true, force: true }));
  const oldEpic = "epic OldEpic\n    title Old Epic\n    status active\n";
  const newEpic = "epic NewEpic\n    title New Epic\n    status active\n";
  const oldPhase =
    "phase P1\n    title Build\n    tasks\n        T1\n            title First\n            status open\n            priority high\n";
  const newPhase =
    "phase P1\n    title Build\n    tasks\n        T9\n            title Other\n            status open\n            priority high\n";
  await writeFixture(
    collisionRoot,
    "workflow/tasks/OldEpic/epic.task",
    oldEpic,
  );
  await writeFixture(collisionRoot, "workflow/tasks/OldEpic/P1.task", oldPhase);
  await writeFixture(
    collisionRoot,
    "workflow/tasks/NewEpic/epic.task",
    newEpic,
  );
  await writeFixture(collisionRoot, "workflow/tasks/NewEpic/P1.task", newPhase);

  const collision = await renameLogicalId(collisionRoot, {
    kind: "epic",
    oldId: "OldEpic",
    newId: "NewEpic",
  });
  assert.equal(collision.written, false);
  assert.deepEqual(collision.preview, []);
  assert.equal(collision.diagnostics[0]?.code, "EPIC_RENAME_COLLISION");
  assert.equal(
    await readFile(
      join(collisionRoot, "workflow/tasks/OldEpic/epic.task"),
      "utf8",
    ),
    oldEpic,
  );
  assert.equal(
    await readFile(
      join(collisionRoot, "workflow/tasks/OldEpic/P1.task"),
      "utf8",
    ),
    oldPhase,
  );
  assert.equal(
    await readFile(
      join(collisionRoot, "workflow/tasks/NewEpic/epic.task"),
      "utf8",
    ),
    newEpic,
  );
  assert.equal(
    await readFile(
      join(collisionRoot, "workflow/tasks/NewEpic/P1.task"),
      "utf8",
    ),
    newPhase,
  );

  const invalidRoot = await mkdtemp(
    join(tmpdir(), "workflow-t2b-epic-invalid-"),
  );
  t.after(async () => rm(invalidRoot, { recursive: true, force: true }));
  await writeFixture(invalidRoot, "workflow/tasks/OldEpic/epic.task", oldEpic);
  await writeFixture(invalidRoot, "workflow/tasks/OldEpic/P1.task", oldPhase);
  const invalidConsumer =
    "epic Consumer\n    title Consumer\n    status active\n    blocked_by [@task.OldEpic.T99]\n";
  await writeFixture(
    invalidRoot,
    "workflow/tasks/Consumer/epic.task",
    invalidConsumer,
  );

  const invalid = await renameLogicalId(invalidRoot, {
    kind: "epic",
    oldId: "OldEpic",
    newId: "NewEpic",
  });
  assert.equal(invalid.written, false);
  assert.deepEqual(invalid.preview, []);
  assert.ok(invalid.diagnostics.length > 0);
  assert.equal(
    await readFile(
      join(invalidRoot, "workflow/tasks/OldEpic/epic.task"),
      "utf8",
    ),
    oldEpic,
  );
  assert.equal(
    await readFile(join(invalidRoot, "workflow/tasks/OldEpic/P1.task"), "utf8"),
    oldPhase,
  );
  assert.equal(
    await readFile(
      join(invalidRoot, "workflow/tasks/Consumer/epic.task"),
      "utf8",
    ),
    invalidConsumer,
  );
  await assert.rejects(lstat(join(invalidRoot, "workflow/tasks/NewEpic")), {
    code: "ENOENT",
  });
});

test("phase ID rename previews a path move and preserves its tasks, siblings, and file mode", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-t2b-phase-rename-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFixture(
    root,
    "workflow/tasks/Demo/epic.task",
    "epic Demo\n    title Demo\n    status active\n",
  );
  const source =
    "phase P1\n    title Build\n    tasks\n        T1\n            title Preserve this task\n            status open\n            priority high\n            description Keep these authored bytes.\n";
  const sibling =
    "phase P2\n    title Verify\n    tasks\n        T2\n            title Keep this sibling stable\n            status open\n            priority medium\n";
  await writeFixture(root, "workflow/tasks/Demo/P1.task", source);
  await writeFixture(root, "workflow/tasks/Demo/P2.task", sibling);
  const oldPath = join(root, "workflow/tasks/Demo/P1.task");
  const newPath = join(root, "workflow/tasks/Demo/P1A.task");
  const siblingPath = join(root, "workflow/tasks/Demo/P2.task");
  await chmod(oldPath, 0o640);
  const siblingMode = (await lstat(siblingPath)).mode & 0o777;
  const updated = source.replace("phase P1\n", "phase P1A\n");

  const preview = await renameLogicalId(root, {
    kind: "phase",
    epicId: "Demo",
    oldId: "P1",
    newId: "P1A",
    dryRun: true,
  });

  assert.deepEqual(preview.diagnostics, []);
  assert.equal(preview.written, false);
  assert.deepEqual(
    preview.preview.map(({ path, action }) => [path, action]),
    [
      ["workflow/tasks/Demo/P1.task", "delete"],
      ["workflow/tasks/Demo/P1A.task", "create"],
    ],
  );
  assert.equal(
    preview.preview.find(({ path }) => path === "workflow/tasks/Demo/P1A.task")
      ?.after,
    updated,
  );
  assert.equal(await readFile(oldPath, "utf8"), source);
  await assert.rejects(lstat(newPath), { code: "ENOENT" });
  assert.equal(await readFile(siblingPath, "utf8"), sibling);

  const result = await renameLogicalId(root, {
    kind: "phase",
    epicId: "Demo",
    oldId: "P1",
    newId: "P1A",
  });

  assert.equal(result.written, true);
  assert.deepEqual(result.diagnostics, []);
  assert.equal(await readFile(newPath, "utf8"), updated);
  await assert.rejects(lstat(oldPath), { code: "ENOENT" });
  assert.equal((await lstat(newPath)).mode & 0o777, 0o640);
  assert.equal(await readFile(siblingPath, "utf8"), sibling);
  assert.equal((await lstat(siblingPath)).mode & 0o777, siblingMode);
});

test("phase rename rejects invalid, missing, same, colliding, and case-only IDs without writes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-t2b-phase-preflight-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFixture(
    root,
    "workflow/tasks/Demo/epic.task",
    "epic Demo\n    title Demo\n    status active\n",
  );
  const phases = new Map([
    ["P1", "phase P1\n    title First\n    tasks\n"],
    ["P2", "phase P2\n    title Second\n    tasks\n"],
    ["P1A", "phase P1A\n    title Case source\n    tasks\n"],
  ]);
  for (const [id, source] of phases) {
    await writeFixture(root, `workflow/tasks/Demo/${id}.task`, source);
  }

  const attempts = [
    { oldId: "P1", newId: "Pbad", code: "INVALID_PHASE_RENAME" },
    { oldId: "P9", newId: "P3", code: "INVALID_PHASE_RENAME" },
    { oldId: "P1", newId: "P1", code: "INVALID_PHASE_RENAME" },
    { oldId: "P1", newId: "P2", code: "PHASE_RENAME_COLLISION" },
    { oldId: "P1A", newId: "P1a", code: "CASE_ONLY_PHASE_RENAME" },
  ] as const;
  for (const attempt of attempts) {
    const result = await renameLogicalId(root, {
      kind: "phase",
      epicId: "Demo",
      oldId: attempt.oldId,
      newId: attempt.newId,
    });
    assert.equal(result.written, false);
    assert.deepEqual(result.preview, []);
    assert.equal(result.diagnostics[0]?.code, attempt.code);
  }

  for (const [id, source] of phases) {
    assert.equal(
      await readFile(join(root, `workflow/tasks/Demo/${id}.task`), "utf8"),
      source,
    );
  }
  await assert.rejects(lstat(join(root, "workflow/tasks/Demo/P3.task")), {
    code: "ENOENT",
  });
  const originalCasePath = join(root, "workflow/tasks/Demo/P1A.task");
  const originalCaseDetails = await lstat(originalCasePath);
  let lowercaseCaseDetails;
  try {
    lowercaseCaseDetails = await lstat(
      join(root, "workflow/tasks/Demo/P1a.task"),
    );
  } catch (error) {
    assert.ok(
      error instanceof Error && "code" in error && error.code === "ENOENT",
    );
  }
  if (lowercaseCaseDetails) {
    assert.equal(lowercaseCaseDetails.dev, originalCaseDetails.dev);
    assert.equal(lowercaseCaseDetails.ino, originalCaseDetails.ino);
  }
});

test("phase rename validates the full repository before writing", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-t2b-phase-invalid-repository-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFixture(
    root,
    "workflow/tasks/Demo/epic.task",
    "epic Demo\n    title Demo\n    status active\n",
  );
  const source = "phase P1\n    title First\n    tasks\n";
  const malformed = "phase P2\n    title Missing tasks section\n";
  await writeFixture(root, "workflow/tasks/Demo/P1.task", source);
  await writeFixture(root, "workflow/tasks/Demo/P2.task", malformed);

  const result = await renameLogicalId(root, {
    kind: "phase",
    epicId: "Demo",
    oldId: "P1",
    newId: "P1A",
  });

  assert.equal(result.written, false);
  assert.deepEqual(result.preview, []);
  assert.ok(result.diagnostics.length > 0);
  assert.equal(
    await readFile(join(root, "workflow/tasks/Demo/P1.task"), "utf8"),
    source,
  );
  assert.equal(
    await readFile(join(root, "workflow/tasks/Demo/P2.task"), "utf8"),
    malformed,
  );
  await assert.rejects(lstat(join(root, "workflow/tasks/Demo/P1A.task")), {
    code: "ENOENT",
  });
});
