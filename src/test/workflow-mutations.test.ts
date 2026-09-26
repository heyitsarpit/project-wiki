import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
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
