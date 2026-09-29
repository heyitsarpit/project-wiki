import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { checkRepositoryWithDiscovery } from "../checked-repository.js";
import { WorkflowWorkspace } from "../workflow-workspace.js";

const planSource = (objectId: "O1" | "O2") =>
  `plan Roadmap\n    title Project roadmap\n    goal\n        Keep workspace state current.\n    outcomes\n        ${objectId} A stable workspace index.\n`;

const specSource = `spec Workspace\nstatus proposed\nbasis inferred\nlocation tests\nderives_from [@plan.Roadmap.O1]\n`;

async function workspaceRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "spec-workspace-index-"));
  await mkdir(join(root, "specs"), { recursive: true });
  await mkdir(join(root, "workflow", "plans"), { recursive: true });
  await mkdir(join(root, "workflow", "tasks", "Build"), { recursive: true });
  await writeFile(join(root, "specs", "Workspace.spec"), specSource);
  await writeFile(
    join(root, "specs", "Unrelated.spec"),
    "spec Unrelated\nstatus proposed\nbasis inferred\nlocation tests\n",
  );
  await writeFile(
    join(root, "workflow", "plans", "Roadmap.plan"),
    planSource("O1"),
  );
  await writeFile(
    join(root, "workflow", "tasks", "Build", "epic.task"),
    "epic Build\n    title Build\n    status active\n",
  );
  await writeFile(
    join(root, "workflow", "tasks", "Build", "P1.task"),
    "phase P1\n    title Foundation\n\n    tasks\n        T1\n            title Parent\n            status open\n            priority medium\n            blocked_by [@task.Build.T2]\n        T2\n            title Child\n            status open\n            priority low\n",
  );
  await writeFile(
    join(root, "spec.index"),
    "specs/Unrelated.spec\nspecs/Workspace.spec\n",
  );
  return root;
}

test("workspace indexes references and updates changed artifacts plus dependents", async (t) => {
  const root = await workspaceRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  let layoutParses = 0;
  const workspace = await WorkflowWorkspace.open(root, {
    artifactObserver: { onLayoutParse: () => (layoutParses += 1) },
  });
  t.after(() => workspace.close());

  const initial = workspace.snapshot;
  assert.equal(initial.version, 1);
  assert.equal(initial.diagnostics.length, 0);
  assert.equal(
    initial.reverseReferences.get("@plan.Roadmap.O1")?.[0]?.sourcePath,
    "specs/Workspace.spec",
  );
  assert.deepEqual(
    initial.graph.edges.map(({ from, to, kind }) => ({ from, to, kind })),
    [
      {
        from: "@task.Build.T1",
        to: "@task.Build.T2",
        kind: "blockedBy",
      },
    ],
  );

  const beforeUpdateParses = layoutParses;
  await writeFile(
    join(root, "workflow", "plans", "Roadmap.plan"),
    planSource("O2"),
  );
  const update = await workspace.updateFiles(["workflow/plans/Roadmap.plan"]);
  assert.ok(update);
  assert.equal(layoutParses - beforeUpdateParses, 1);
  assert.deepEqual(update.changedPaths, ["workflow/plans/Roadmap.plan"]);
  assert.ok(update.affectedPaths.includes("specs/Workspace.spec"));
  assert.deepEqual(update.recomputed.artifactPaths, [
    "workflow/plans/Roadmap.plan",
  ]);
  assert.deepEqual(update.recomputed.referencePaths, [
    "specs/Workspace.spec",
    "workflow/plans/Roadmap.plan",
  ]);
  assert.deepEqual(update.recomputed.identityPaths, [
    "workflow/plans/Roadmap.plan",
  ]);
  assert.deepEqual(update.recomputed.cyclePaths, []);
  assert.deepEqual(
    [...update.view.referencesBySource.keys()],
    update.affectedPaths,
  );
  assert.deepEqual(
    [...update.view.diagnosticsByPath.keys()],
    update.affectedPaths,
  );
  assert.ok(!update.recomputed.referencePaths.includes("specs/Unrelated.spec"));
  assert.ok(
    workspace.snapshot.diagnostics.some(
      ({ code, filePath }) =>
        code === "UNRESOLVED_PLAN_OBJECT_REFERENCE" &&
        filePath === "specs/Workspace.spec",
    ),
  );
  assert.deepEqual(
    workspace.snapshot.result,
    (await checkRepositoryWithDiscovery(root)).result,
  );
});

test("workspace applies deletes, publishes changes, and rebuilds from disk after restart", async (t) => {
  const root = await workspaceRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = await WorkflowWorkspace.open(root);
  t.after(() => workspace.close());
  const events: {
    changedPaths: readonly string[];
    affectedPaths: readonly string[];
  }[] = [];
  const unsubscribe = workspace.subscribe((event) => events.push(event));
  t.after(unsubscribe);

  await rm(join(root, "workflow", "plans", "Roadmap.plan"));
  const deletion = await workspace.updateFiles(["workflow/plans/Roadmap.plan"]);
  assert.ok(deletion);
  assert.deepEqual(deletion.deletedPaths, ["workflow/plans/Roadmap.plan"]);
  assert.ok(deletion.affectedPaths.includes("specs/Workspace.spec"));
  assert.ok(
    events.some(({ changedPaths }) =>
      changedPaths.includes("workflow/plans/Roadmap.plan"),
    ),
  );

  const restarted = await WorkflowWorkspace.open(root);
  t.after(() => restarted.close());
  assert.equal(restarted.snapshot.discovery.plans.length, 0);
  assert.ok(
    restarted.snapshot.diagnostics.some(
      ({ code }) => code === "UNRESOLVED_PLAN_REFERENCE",
    ),
  );
  assert.deepEqual(
    workspace.snapshot.result,
    (await checkRepositoryWithDiscovery(root)).result,
  );
});

test("workspace recomputes duplicate identity groups without changing checker diagnostics", async (t) => {
  const root = await workspaceRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = await WorkflowWorkspace.open(root);
  t.after(() => workspace.close());

  const duplicatePath = "workflow/plans/Copy.plan";
  const duplicateSource = planSource("O2");
  await writeFile(join(root, ...duplicatePath.split("/")), duplicateSource);
  const created = await workspace.updateFiles([duplicatePath]);
  assert.ok(created);
  assert.ok(
    workspace.snapshot.diagnostics.some(
      ({ code, filePath }) =>
        code === "DUPLICATE_PLAN_ID" &&
        filePath === "workflow/plans/Roadmap.plan",
    ),
  );
  assert.deepEqual(
    workspace.snapshot.result,
    (await checkRepositoryWithDiscovery(root)).result,
  );

  await writeFile(
    join(root, ...duplicatePath.split("/")),
    duplicateSource.replace("plan Roadmap", "plan Copy"),
  );
  await workspace.updateFiles([duplicatePath]);
  assert.ok(
    !workspace.snapshot.diagnostics.some(
      ({ code }) => code === "DUPLICATE_PLAN_ID",
    ),
  );
  assert.deepEqual(
    workspace.snapshot.result,
    (await checkRepositoryWithDiscovery(root)).result,
  );
});

test("workspace rechecks only a changed task graph component and matches full cycle diagnostics", async (t) => {
  const root = await workspaceRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = "workflow/tasks/Build/P1.task";
  await writeFile(
    join(root, path),
    `${await readFile(join(root, path), "utf8")}        T3\n            title Other parent\n            status open\n            priority medium\n            blocked_by [@task.Build.T4]\n        T4\n            title Other child\n            status open\n            priority low\n            blocked_by [@task.Build.T3]\n`,
  );
  const workspace = await WorkflowWorkspace.open(root);
  t.after(() => workspace.close());
  const source = await readFile(join(root, path), "utf8");
  const cyclic = source.replace(
    "            priority low\n",
    "            priority low\n            blocked_by [@task.Build.T1]\n",
  );
  await writeFile(join(root, path), cyclic);
  const update = await workspace.updateFiles([path]);
  assert.ok(update);
  assert.deepEqual(update.recomputed.cycleTaskIds, [
    "@task.Build.T1",
    "@task.Build.T2",
    "@task.Build.T3",
    "@task.Build.T4",
  ]);
  assert.deepEqual(update.recomputed.cyclePaths, [
    path,
    "workflow/tasks/Build/epic.task",
  ]);
  assert.equal(
    workspace.snapshot.diagnostics.filter(
      ({ code }) => code === "TASK_BLOCKER_CYCLE",
    ).length,
    2,
  );
  assert.deepEqual(
    workspace.snapshot.result,
    (await checkRepositoryWithDiscovery(root)).result,
  );

  await writeFile(join(root, path), source);
  await workspace.updateFiles([path]);
  assert.equal(
    workspace.snapshot.diagnostics.filter(
      ({ code }) => code === "TASK_BLOCKER_CYCLE",
    ).length,
    1,
  );
  assert.deepEqual(
    workspace.snapshot.result,
    (await checkRepositoryWithDiscovery(root)).result,
  );
});

test("workspace watcher indexes a created specification file", async (t) => {
  const root = await workspaceRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = await WorkflowWorkspace.open(root);
  t.after(() => workspace.close());
  const waitFor = (path: string) =>
    new Promise<{
      readonly affectedPaths: readonly string[];
      readonly view: {
        readonly referencesBySource: ReadonlyMap<string, readonly unknown[]>;
      };
    }>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`workspace watch timed out for ${path}`)),
        3_000,
      );
      const unsubscribe = workspace.subscribe((event) => {
        if (!event.changedPaths.includes(path)) return;
        clearTimeout(timer);
        unsubscribe();
        resolve(event);
      });
    });
  await workspace.startWatching();
  const created = waitFor("specs/Created.spec");
  await writeFile(
    join(root, "specs", "Created.spec"),
    "spec Created\nstatus proposed\nbasis inferred\nlocation tests\n",
  );
  const createdChange = await created;
  assert.ok(createdChange.affectedPaths.includes("specs/Created.spec"));
  assert.ok(createdChange.view.referencesBySource.has("specs/Created.spec"));
  assert.equal(workspace.snapshot.discovery.specs.length, 3);

  const updated = waitFor("specs/Created.spec");
  await writeFile(
    join(root, "specs", "Created.spec"),
    "spec Created\nstatus accepted\nbasis inferred\nlocation tests\n",
  );
  await updated;
  assert.deepEqual(workspace.snapshot.discovery.specs[0]?.model.header.status, [
    "accepted",
  ]);
  assert.deepEqual(
    workspace.snapshot.result,
    (await checkRepositoryWithDiscovery(root)).result,
  );

  const deleted = waitFor("specs/Created.spec");
  await rm(join(root, "specs", "Created.spec"));
  const deletedChange = await deleted;
  assert.ok(deletedChange.affectedPaths.includes("specs/Created.spec"));
  assert.deepEqual(
    deletedChange.view.referencesBySource.get("specs/Created.spec"),
    [],
  );
  assert.equal(workspace.snapshot.discovery.specs.length, 2);
  assert.deepEqual(
    workspace.snapshot.result,
    (await checkRepositoryWithDiscovery(root)).result,
  );
});
