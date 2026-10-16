import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, symlink } from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { checkRepositoryWithDiscovery } from "../checked-repository.js";
import {
  WorkflowWorkspace,
  type WorkflowWorkspaceChange,
} from "../workflow-workspace.js";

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
    join(root, "workflow/spec.index"),
    "specs/Unrelated.spec\nspecs/Workspace.spec\n",
  );
  return root;
}

test("checked workspace queries reject semantic errors after an invalidating update", async (t) => {
  const root = await workspaceRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = await WorkflowWorkspace.open(root);
  t.after(() => workspace.close());
  assert.equal(workspace.getCheckedRepositorySnapshot().result.ok, true);

  await writeFile(
    join(root, "workflow", "plans", "Roadmap.plan"),
    planSource("O2"),
  );
  await workspace.updateFiles(["workflow/plans/Roadmap.plan"]);
  const fresh = await checkRepositoryWithDiscovery(root);
  assert.equal(fresh.result.ok, false);
  assert.deepEqual(
    workspace.getCheckedRepositorySnapshot().result,
    fresh.result,
  );
  assert.deepEqual(workspace.snapshot.result, fresh.result);
});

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

test("incremental identity validation skips empty parsed spec IDs", async (t) => {
  const root = await workspaceRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const firstPath = "specs/Empty.spec";
  const emptyIdentitySpec = "status proposed\nbasis inferred\nlocation tests\n";
  await writeFile(join(root, firstPath), emptyIdentitySpec);
  const workspace = await WorkflowWorkspace.open(root);
  t.after(() => workspace.close());
  assert.ok(
    !workspace.snapshot.diagnostics.some(
      ({ code }) => code === "DUPLICATE_SPEC_ID",
    ),
  );

  const secondPath = "specs/AlsoEmpty.spec";
  await writeFile(join(root, secondPath), emptyIdentitySpec);
  const update = await workspace.updateFiles([secondPath]);
  assert.ok(update);
  const fullCheck = await checkRepositoryWithDiscovery(root);

  assert.deepEqual(
    workspace.snapshot.diagnostics,
    fullCheck.result.diagnostics,
  );
  assert.ok(
    !workspace.snapshot.diagnostics.some(
      ({ code }) => code === "DUPLICATE_SPEC_ID",
    ),
  );
});

test("incremental identity validation skips empty parsed plan IDs", async (t) => {
  const root = await workspaceRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const firstPath = "workflow/plans/_A.plan";
  const secondPath = "workflow/plans/_B.plan";
  await writeFile(join(root, firstPath), "plan\n");
  await writeFile(join(root, secondPath), "plan Before\n");
  const workspace = await WorkflowWorkspace.open(root);
  t.after(() => workspace.close());

  await writeFile(join(root, secondPath), "plan\n");
  const update = await workspace.updateFiles([secondPath]);
  assert.ok(update);
  const fullCheck = await checkRepositoryWithDiscovery(root);

  assert.deepEqual(
    workspace.snapshot.diagnostics,
    fullCheck.result.diagnostics,
  );
  assert.ok(
    !workspace.snapshot.diagnostics.some(
      ({ code }) => code === "DUPLICATE_PLAN_ID",
    ),
  );
});

test("incremental identity validation skips empty parsed Epic IDs but retains their ownership", async (t) => {
  const root = await workspaceRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const firstEpicPath = "workflow/tasks/_A/epic.task";
  const secondEpicPath = "workflow/tasks/_B/epic.task";
  const emptyPhasePath = "workflow/tasks/_A/P1.task";
  await mkdir(join(root, "workflow/tasks/_A"), { recursive: true });
  await mkdir(join(root, "workflow/tasks/_B"), { recursive: true });
  await writeFile(join(root, firstEpicPath), "epic\n");
  await writeFile(join(root, secondEpicPath), "epic Before\n");
  await writeFile(join(root, emptyPhasePath), "phase\n");
  const workspace = await WorkflowWorkspace.open(root);
  t.after(() => workspace.close());

  assert.ok(
    workspace.snapshot.discovery.epics.some(
      ({ path, model }) => path === firstEpicPath && model.id === "",
    ),
  );
  assert.ok(
    workspace.snapshot.discovery.phases.some(
      ({ path, model }) => path === emptyPhasePath && model.epicId === "",
    ),
  );
  assert.ok(
    !workspace.snapshot.diagnostics.some(
      ({ code, filePath }) =>
        code === "UNRESOLVED_EPIC" && filePath === emptyPhasePath,
    ),
  );

  await writeFile(join(root, secondEpicPath), "epic\n");
  const update = await workspace.updateFiles([secondEpicPath]);
  assert.ok(update);
  const fullCheck = await checkRepositoryWithDiscovery(root);

  assert.deepEqual(
    workspace.snapshot.diagnostics,
    fullCheck.result.diagnostics,
  );
  assert.ok(
    !workspace.snapshot.diagnostics.some(
      ({ code }) => code === "DUPLICATE_EPIC_ID",
    ),
  );
  assert.ok(
    !workspace.snapshot.diagnostics.some(
      ({ code, filePath }) =>
        code === "UNRESOLVED_EPIC" && filePath === emptyPhasePath,
    ),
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

test("workspace removes an artifact replaced by a directory", async (t) => {
  const root = await workspaceRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = await WorkflowWorkspace.open(root);
  t.after(() => workspace.close());
  const path = "workflow/plans/Roadmap.plan";

  await rm(join(root, path));
  await mkdir(join(root, path));
  const change = await workspace.updateFiles([path]);

  assert.ok(change);
  assert.deepEqual(change.deletedPaths, [path]);
  assert.deepEqual(workspace.snapshot.discovery.plans, []);
  assert.deepEqual(
    workspace.snapshot.result,
    (await checkRepositoryWithDiscovery(root)).result,
  );
});

test("workspace watcher removes an artifact replaced by a directory", async (t) => {
  const root = await workspaceRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = await WorkflowWorkspace.open(root);
  t.after(() => workspace.close());
  const path = "workflow/plans/Roadmap.plan";
  await workspace.startWatching();
  const update = new Promise<WorkflowWorkspaceChange>((resolve, reject) => {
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

  await rm(join(root, path));
  await mkdir(join(root, path));
  const change = await update;

  assert.deepEqual(change.deletedPaths, [path]);
  assert.deepEqual(workspace.snapshot.discovery.plans, []);
  assert.deepEqual(
    workspace.snapshot.result,
    (await checkRepositoryWithDiscovery(root)).result,
  );
});

test("workspace removes an artifact replaced by a symlink to a directory", async (t) => {
  const root = await workspaceRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = await WorkflowWorkspace.open(root);
  t.after(() => workspace.close());
  const path = "workflow/plans/Roadmap.plan";
  const linkPath = join(root, path);
  const targetPath = join(root, "plan-target-directory");
  await mkdir(targetPath);
  await rm(linkPath);
  try {
    await symlink(targetPath, linkPath, "dir");
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : "";
    if (["EACCES", "EPERM", "ENOTSUP", "UNKNOWN"].includes(String(code))) {
      t.skip(`directory symlinks are unavailable: ${String(code)}`);
      return;
    }
    throw error;
  }

  const change = await workspace.updateFiles([path]);

  assert.ok(change);
  assert.deepEqual(change.deletedPaths, [path]);
  assert.deepEqual(workspace.snapshot.discovery.plans, []);
  assert.deepEqual(
    workspace.snapshot.result,
    (await checkRepositoryWithDiscovery(root)).result,
  );
});

test("workspace update does not traverse a symlinked parent directory", async (t) => {
  const root = await workspaceRoot();
  const external = await mkdtemp(join(tmpdir(), "spec-workspace-external-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  t.after(() => rm(external, { recursive: true, force: true }));
  const outsideSpec = join(external, "Outside.spec");
  await writeFile(
    outsideSpec,
    "spec Outside\nstatus proposed\nbasis inferred\nlocation external\n",
  );
  try {
    await symlink(external, join(root, "specs", "linked-directory"), "dir");
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : "";
    if (["EACCES", "EPERM", "ENOTSUP", "UNKNOWN"].includes(String(code))) {
      t.skip(`directory symlinks are unavailable: ${String(code)}`);
      return;
    }
    throw error;
  }
  const workspace = await WorkflowWorkspace.open(root);
  t.after(() => workspace.close());

  const change = await workspace.updateFiles([
    "specs/linked-directory/Outside.spec",
  ]);

  assert.equal(change, undefined);
  assert.equal(workspace.snapshot.discovery.specs.length, 2);
  assert.deepEqual(
    workspace.snapshot.result,
    (await checkRepositoryWithDiscovery(root)).result,
  );
});

test("incremental duplicate diagnostics use repository path ordering", async (t) => {
  const root = await workspaceRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  await rm(join(root, "workflow/plans/Roadmap.plan"));
  await writeFile(join(root, "workflow/plans/A.plan"), planSource("O1"));
  const copyPath = "workflow/plans/_copy.plan";
  const copySource = planSource("O2").replace("plan Roadmap", "plan Copy");
  await writeFile(join(root, copyPath), copySource);
  const workspace = await WorkflowWorkspace.open(root);
  t.after(() => workspace.close());

  await writeFile(
    join(root, copyPath),
    copySource.replace("plan Copy", "plan Roadmap"),
  );
  await workspace.updateFiles([copyPath]);

  assert.deepEqual(
    workspace.snapshot.result,
    (await checkRepositoryWithDiscovery(root)).result,
  );
  assert.deepEqual(
    workspace.snapshot.diagnostics.filter(
      ({ code }) => code === "DUPLICATE_PLAN_ID",
    ),
    [
      {
        code: "DUPLICATE_PLAN_ID",
        filePath: copyPath,
        line: 1,
        message:
          "Plan ID Roadmap is already declared in workflow/plans/A.plan.",
      },
    ],
  );
});

test("workspace refreshes a plan target bucket after its final reference moves", async (t) => {
  const root = await workspaceRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = "specs/Workspace.spec";
  const workspace = await WorkflowWorkspace.open(root);
  t.after(() => workspace.close());

  await writeFile(
    join(root, path),
    specSource.replace("@plan.Roadmap.O1", "@plan.Roadmap.O2"),
  );
  const change = await workspace.updateFiles([path]);

  assert.ok(change);
  assert.deepEqual(
    workspace.snapshot.result,
    (await checkRepositoryWithDiscovery(root)).result,
  );
  assert.equal(
    workspace.snapshot.referencesBySource.get(path)?.[0]?.target,
    "@plan.Roadmap.O2",
  );
});

test("workspace publishes workflow/spec.index diagnostics when spec membership changes", async (t) => {
  const root = await workspaceRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = await WorkflowWorkspace.open(root);
  t.after(() => workspace.close());
  const path = "specs/Created.spec";
  const indexPath = join(root, "workflow/spec.index");
  const specPath = join(root, path);
  const stale = (change: WorkflowWorkspaceChange | undefined) =>
    change?.view.diagnosticsByPath
      .get("workflow/spec.index")
      ?.some(({ code }) => code === "SPEC_INDEX_STALE") ?? false;

  await writeFile(
    specPath,
    "spec Created\nstatus proposed\nbasis inferred\nlocation tests\n",
  );
  const created = await workspace.updateFiles([path]);
  assert.ok(created?.affectedPaths.includes("workflow/spec.index"));
  assert.equal(stale(created), true);
  assert.deepEqual(
    workspace.snapshot.result,
    (await checkRepositoryWithDiscovery(root)).result,
  );

  await writeFile(
    indexPath,
    "specs/Created.spec\nspecs/Unrelated.spec\nspecs/Workspace.spec\n",
  );
  const repaired = await workspace.updateFiles(["workflow/spec.index"]);
  assert.equal(stale(repaired), false);
  assert.deepEqual(
    workspace.snapshot.result,
    (await checkRepositoryWithDiscovery(root)).result,
  );

  await rm(specPath);
  const deleted = await workspace.updateFiles([path]);
  assert.ok(deleted?.affectedPaths.includes("workflow/spec.index"));
  assert.equal(stale(deleted), true);
  assert.deepEqual(
    workspace.snapshot.result,
    (await checkRepositoryWithDiscovery(root)).result,
  );

  await writeFile(indexPath, "specs/Unrelated.spec\nspecs/Workspace.spec\n");
  const repairedAgain = await workspace.updateFiles(["workflow/spec.index"]);
  assert.equal(stale(repairedAgain), false);
  assert.deepEqual(
    workspace.snapshot.result,
    (await checkRepositoryWithDiscovery(root)).result,
  );
});

test("workspace change views cannot mutate maintained indexes", async (t) => {
  const root = await workspaceRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = await WorkflowWorkspace.open(root);
  t.after(() => workspace.close());
  const specPath = "specs/Workspace.spec";
  const taskPath = "workflow/tasks/Build/P1.task";
  const taskFile = join(root, taskPath);
  await writeFile(
    taskFile,
    (await readFile(taskFile, "utf8")).replace(
      "blocked_by [@task.Build.T2]",
      "blocked_by [@task.Build.T1]",
    ),
  );
  await writeFile(
    join(root, specPath),
    specSource.replace("@plan.Roadmap.O1", "@plan.Roadmap.O2"),
  );
  const change = await workspace.updateFiles([specPath, taskPath]);
  assert.ok(change);

  const references = change.view.referencesBySource.get(specPath) as unknown[];
  assert.throws(() => references.push({}), TypeError);
  assert.throws(
    () =>
      (change.view.referencesBySource as Map<string, readonly unknown[]>).set(
        "fake.spec",
        [],
      ),
    TypeError,
  );
  const diagnostics = change.view.diagnosticsByPath.get(specPath) as unknown[];
  assert.throws(() => diagnostics.push({}), TypeError);
  const graph = change.view.graphBySource.get(taskPath)!;
  assert.throws(() => (graph.edges as unknown[]).push({}), TypeError);
  assert.throws(
    () =>
      (change.view.graphBySource as Map<string, unknown>).set("fake.task", {
        nodes: [],
        edges: [],
      }),
    TypeError,
  );
  assert.deepEqual(
    workspace.snapshot.result,
    (await checkRepositoryWithDiscovery(root)).result,
  );
  assert.equal(
    workspace.snapshot.referencesBySource.get(specPath)?.[0]?.target,
    "@plan.Roadmap.O2",
  );
  assert.ok(workspace.snapshot.graph.edges.some(({ from, to }) => from === to));
});

test("workspace reports watcher update IO errors instead of accepting them", async (t) => {
  const root = await workspaceRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = await WorkflowWorkspace.open(root, { watchDebounceMs: 1 });
  t.after(() => workspace.close());
  const path = "specs/Loop.spec";
  const errorEvent = new Promise<{
    readonly paths: readonly string[];
    readonly error: Error;
  }>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`watcher error timed out for ${path}`)),
      3_000,
    );
    const unsubscribe = workspace.subscribeErrors((event) => {
      if (!event.paths.includes(path)) return;
      clearTimeout(timer);
      unsubscribe();
      resolve(event);
    });
  });
  const accepted = new Promise<void>((resolve) => {
    const unsubscribe = workspace.subscribe((event) => {
      if (!event.changedPaths.includes(path)) return;
      unsubscribe();
      resolve();
    });
  });
  await workspace.startWatching();
  try {
    await symlink("Loop.spec", join(root, path));
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : "";
    if (["EACCES", "EPERM", "ENOTSUP", "UNKNOWN"].includes(String(code))) {
      t.skip(`symlinks are unavailable: ${String(code)}`);
      return;
    }
    throw error;
  }

  const event = await errorEvent;
  assert.match(event.error.message, /ELOOP/);
  await Promise.race([
    accepted.then(() => assert.fail("invalid symlink was accepted")),
    new Promise<void>((resolve) => setTimeout(resolve, 50)),
  ]);
  assert.equal(workspace.snapshot.discovery.specs.length, 2);
});

test("workspace snapshots sort indexes independently of update order", async (t) => {
  const root = await workspaceRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const first = await WorkflowWorkspace.open(root);
  const second = await WorkflowWorkspace.open(root);
  t.after(() => first.close());
  t.after(() => second.close());
  const planPath = "workflow/plans/Roadmap.plan";
  const specPath = "specs/Workspace.spec";
  const taskPath = "workflow/tasks/Build/P1.task";
  const taskFile = join(root, taskPath);
  await writeFile(join(root, planPath), planSource("O2"));
  await writeFile(
    join(root, specPath),
    specSource.replace("@plan.Roadmap.O1", "@plan.Roadmap.O2"),
  );
  await writeFile(
    taskFile,
    (await readFile(taskFile, "utf8")).replace(
      "blocked_by [@task.Build.T2]",
      "blocked_by [@task.Build.T1]",
    ),
  );
  await first.updateFiles([planPath, specPath, taskPath]);
  await second.updateFiles([taskPath, specPath, planPath]);
  const firstSnapshot = first.snapshot;
  const secondSnapshot = second.snapshot;
  const fresh = await WorkflowWorkspace.open(root);
  t.after(() => fresh.close());
  const freshSnapshot = fresh.snapshot;

  for (const snapshot of [firstSnapshot, secondSnapshot]) {
    assert.deepEqual(
      [...snapshot.referencesBySource],
      [...freshSnapshot.referencesBySource],
    );
    assert.deepEqual(
      [...snapshot.reverseReferences],
      [...freshSnapshot.reverseReferences],
    );
    assert.deepEqual(snapshot.references, freshSnapshot.references);
    assert.deepEqual(snapshot.graph, freshSnapshot.graph);
  }
  assert.deepEqual(
    [...firstSnapshot.referencesBySource],
    [...secondSnapshot.referencesBySource],
  );
  assert.deepEqual(
    [...firstSnapshot.reverseReferences],
    [...secondSnapshot.reverseReferences],
  );
});

test("workspace close cancels watcher scans and queued updates", async (t) => {
  const root = await workspaceRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  let releaseScan!: (directories: readonly string[]) => void;
  let startedScan!: () => void;
  const scanStarted = new Promise<void>((resolve) => (startedScan = resolve));
  const workspace = await WorkflowWorkspace.open(root, {
    watchDirectoryScanner: async () => {
      startedScan();
      return new Promise((resolve) => (releaseScan = resolve));
    },
  });
  const starting = workspace.startWatching();
  await scanStarted;
  const queued = workspace.updateFiles(["workflow/plans/Roadmap.plan"]);
  workspace.close();
  releaseScan([root]);
  await assert.rejects(starting, /Workflow workspace is closed/);
  await assert.rejects(queued, /Workflow workspace is closed/);
  assert.equal(workspace.activeWatcherCount, 0);
  assert.equal(workspace.snapshot.version, 1);
});

test("workspace compacts delta indexes after bounded update generations", async (t) => {
  const root = await workspaceRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = await WorkflowWorkspace.open(root);
  t.after(() => workspace.close());
  const path = "workflow/plans/Roadmap.plan";
  const absolute = join(root, path);
  let compactions = 0;
  let compactedEntries = 0;

  for (let index = 0; index < 65; index += 1) {
    await writeFile(absolute, planSource(index % 2 === 0 ? "O2" : "O1"));
    const change = await workspace.updateFiles([path]);
    assert.ok(change);
    compactions += change.recomputed.indexMapCompactions;
    compactedEntries += change.recomputed.indexMapCompactionEntries;
  }

  assert.ok(compactions >= 16);
  assert.ok(compactedEntries > 0);
  assert.deepEqual(
    workspace.snapshot.result,
    (await checkRepositoryWithDiscovery(root)).result,
  );
});

test("workspace updates ignore installed skill examples", async (t) => {
  const root = await workspaceRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = ".agents/skills/to-spec/references/example.spec";
  await mkdir(join(root, path, ".."), { recursive: true });
  await writeFile(join(root, path), "not a project Spec\n");
  const workspace = await WorkflowWorkspace.open(root);
  t.after(() => workspace.close());
  assert.equal(workspace.snapshot.result.ok, true);
  const version = workspace.snapshot.version;
  await writeFile(join(root, path), "changed installed example\n");
  const change = await workspace.updateFiles([path]);
  assert.equal(change, undefined);
  assert.equal(workspace.snapshot.version, version);
  assert.equal(workspace.snapshot.result.ok, true);
});
