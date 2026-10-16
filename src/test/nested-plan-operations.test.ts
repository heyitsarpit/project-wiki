import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { writeFile } from "./helpers/index-file.js";
import { checkRepository } from "../repository-check.js";
import { renameLogicalId } from "../workflow-mutations.js";
import { executeWorkflowEditRequest } from "../workflow-edit-application.js";
import { executeWorkflowLinkRequest } from "../workflow-link-application.js";
import { exportWorkflowData, importWorkflowData } from "../workflow-data.js";

const path = "workflow/plans/releases/mobile/OldPlan.plan";
const plan =
  "plan OldPlan\r\n    title Old plan  \r\n    goal\r\n        Preserve nested paths.\r\n    outcomes\r\n        O1 Outcome.\r\n    verification\r\n        V1 Verification.\r\n";
async function fixture(t: { after: (fn: () => Promise<void>) => void }) {
  const root = await mkdtemp(join(tmpdir(), "nested-plan-operations-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const write = async (file: string, source: string) => {
    await mkdir(join(root, file, ".."), { recursive: true });
    await writeFile(join(root, file), source);
  };
  await write(path, plan);
  await write("workflow/spec.index", "");
  return { root, write };
}

test("nested Plan rename preserves its directory and updates Verification references", async (t) => {
  const { root, write } = await fixture(t);
  const epicPath = "workflow/tasks/Demo/epic.task";
  await write(
    epicPath,
    "epic Demo\n    title Demo\n    status active\n    derives_from [@plan.OldPlan.V1]\n",
  );
  await write(
    "workflow/tasks/Demo/P1.task",
    "phase P1\n    title Build\n    tasks\n        T1\n            title First\n            status open\n            priority high\n            derives_from [@plan.OldPlan.V1]\n            satisfies [@plan.OldPlan.O1]\n",
  );
  const nextPath = "workflow/plans/releases/mobile/NewPlan.plan";
  const preview = await renameLogicalId(root, {
    kind: "plan",
    oldId: "OldPlan",
    newId: "NewPlan",
    dryRun: true,
  });
  assert.deepEqual(preview.diagnostics, []);
  assert.equal(preview.written, false);
  assert.equal(
    preview.preview.find(({ path }) => path === nextPath)?.after,
    plan.replace("plan OldPlan", "plan NewPlan"),
  );
  assert.equal(await readFile(join(root, path), "utf8"), plan);
  const result = await renameLogicalId(root, {
    kind: "plan",
    oldId: "OldPlan",
    newId: "NewPlan",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.written, true);
  await assert.rejects(readFile(join(root, path)), { code: "ENOENT" });
  await assert.rejects(readFile(join(root, "workflow/plans/NewPlan.plan")), {
    code: "ENOENT",
  });
  assert.equal(
    await readFile(join(root, nextPath), "utf8"),
    plan.replace("plan OldPlan", "plan NewPlan"),
  );
  assert.match(
    await readFile(join(root, epicPath), "utf8"),
    /@plan\.NewPlan\.V1/,
  );
  assert.match(
    await readFile(join(root, "workflow/tasks/Demo/P1.task"), "utf8"),
    /@plan\.NewPlan\.V1/,
  );
  assert.equal((await checkRepository(root)).ok, true);
});

test("nested Plans use globally unique IDs when renaming", async (t) => {
  const { root, write } = await fixture(t);
  await write(
    "workflow/plans/other/NewPlan.plan",
    plan.replaceAll("OldPlan", "NewPlan"),
  );
  const result = await renameLogicalId(root, {
    kind: "plan",
    oldId: "OldPlan",
    newId: "NewPlan",
  });
  assert.equal(result.written, false);
  assert.deepEqual(result.preview, []);
  assert.equal(result.diagnostics[0]?.code, "PLAN_RENAME_COLLISION");
  assert.equal(await readFile(join(root, path), "utf8"), plan);
});

test("normal Plan edits, links, and object renames retain the discovered nested path", async (t) => {
  const { root, write } = await fixture(t);
  const edit = await executeWorkflowEditRequest({
    version: 1,
    op: "write.edit.plan",
    root,
    input: { planId: "OldPlan", fields: { title: "Updated title" } },
  });
  assert.equal(edit.ok, true);
  assert.match(await readFile(join(root, path), "utf8"), /title Updated title/);
  await write(
    "workflow/tasks/Demo/epic.task",
    "epic Demo\n    title Demo\n    status active\n",
  );
  const link = await executeWorkflowLinkRequest({
    version: 1,
    op: "write.link",
    root,
    input: {
      operation: "add",
      kind: "derives-from",
      source: { kind: "epic", epicId: "Demo" },
      target: { kind: "plan", planId: "OldPlan", objectId: "V1" },
    },
  });
  assert.equal(link.ok, true);
  const rename = await renameLogicalId(root, {
    kind: "plan-object",
    planId: "OldPlan",
    oldId: "V1",
    newId: "V9",
  });
  assert.equal(rename.written, true);
  assert.deepEqual(rename.diagnostics, []);
  assert.match(await readFile(join(root, path), "utf8"), /V9 Verification/);
  assert.match(
    await readFile(join(root, "workflow/tasks/Demo/epic.task"), "utf8"),
    /@plan\.OldPlan\.V9/,
  );
  await assert.rejects(readFile(join(root, "workflow/plans/OldPlan.plan")), {
    code: "ENOENT",
  });
});

test("workflow data round trip preserves nested paths and exact Plan bytes", async (t) => {
  const { root } = await fixture(t);
  const data = await exportWorkflowData(root);
  assert.deepEqual(data.files, [{ path, content: plan }]);
  const destination = await mkdtemp(join(tmpdir(), "nested-plan-import-"));
  t.after(() => rm(destination, { recursive: true, force: true }));
  const result = await importWorkflowData(destination, data);
  assert.equal(result.written, true);
  assert.deepEqual(result.diagnostics, []);
  assert.equal(await readFile(join(destination, path), "utf8"), plan);
  assert.deepEqual(await exportWorkflowData(destination), data);
});

test("nested Plan rename refuses source drift before moving either file", async (t) => {
  const { root } = await fixture(t);
  const changed = plan.replace("Old plan", "Concurrent title");
  await assert.rejects(
    renameLogicalId(
      root,
      { kind: "plan", oldId: "OldPlan", newId: "NewPlan" },
      {
        onStage(stage) {
          if (stage === "proposal-built")
            writeFileSync(join(root, path), changed);
        },
      },
    ),
    { message: `File changed after preflight: ${path}` },
  );
  assert.equal(await readFile(join(root, path), "utf8"), changed);
  await assert.rejects(
    readFile(join(root, "workflow/plans/releases/mobile/NewPlan.plan")),
    { code: "ENOENT" },
  );
});
