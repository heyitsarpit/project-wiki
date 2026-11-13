import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

import { createArtifact } from "../workflow-cli/commands/write-create-plan-epic.js";
import { runWorkflowCli } from "../workflow-cli.js";
import { runWorkflowJsonProtocol } from "../workflow-application.js";
import { validRepositoryPlanPath } from "../workflow-create-validation.js";

const source =
  "plan Demo\n    title Demo\n    goal\n        Create a nested plan.\n";
async function repository(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "nested-plan-create-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "wiki/plans"), { recursive: true });
  await mkdir(join(root, "wiki/tasks"), { recursive: true });
  return root;
}

test("nested Plan paths accept ordinary directory names and reject unsafe locations", () => {
  assert.equal(
    validRepositoryPlanPath("wiki/plans/project 1/v1.0/Demo.plan", "Demo"),
    true,
  );
  for (const path of [
    "/wiki/plans/Demo.plan",
    "C:/wiki/plans/Demo.plan",
    "workflow\\plans\\Demo.plan",
    "wiki/plans/../Demo.plan",
    "wiki/plans/./Demo.plan",
    "wiki/plans//Demo.plan",
    "wiki/tasks/Demo.plan",
    "wiki/plans/.git/Demo.plan",
    "wiki/plans/node_modules/Demo.plan",
    "wiki/plans/dist/Demo.plan",
    "wiki/plans/Other.plan",
    "wiki/plans/Demo.plan/",
    "wiki/plans/a\0/Demo.plan",
  ]) {
    assert.equal(validRepositoryPlanPath(path, "Demo"), false, path);
  }
});

test("typed create preserves nested path through protocol and creates multiple missing ancestors", async (t) => {
  const root = await repository(t);
  const path = "wiki/plans/project 1/v1.0/Demo.plan";
  const outcome = await runWorkflowJsonProtocol(
    JSON.stringify({
      version: 1,
      op: "write.create.plan",
      root,
      input: { id: "Demo", source, path },
    }),
  );
  assert.equal(outcome.exitCode, 0, JSON.stringify(outcome.response));
  assert.equal(
    (outcome.response as unknown as { data: { path: string } }).data.path,
    path,
  );
  assert.match(await readFile(join(root, path), "utf8"), /plan Demo/);
});

test("omitted path retains flat creation and global ID collision refuses nested duplicate", async (t) => {
  const root = await repository(t);
  assert.equal(
    (await createArtifact("plan", "Demo", source, root)).path,
    "wiki/plans/Demo.plan",
  );
  await assert.rejects(
    createArtifact(
      "plan",
      "Demo",
      source,
      root,
      undefined,
      "wiki/plans/project/Demo.plan",
    ),
    /already exists/,
  );
  assert.deepEqual(await readdir(join(root, "wiki/plans")), ["Demo.plan"]);
});

test("invalid identity, unsafe path, invalid source and existing target leave no new directories", async (t) => {
  const root = await repository(t);
  await assert.rejects(
    createArtifact(
      "plan",
      "Demo",
      source,
      root,
      undefined,
      "wiki/plans/new/Other.plan",
    ),
    /Invalid plan path/,
  );
  await assert.rejects(
    createArtifact(
      "plan",
      "Demo",
      source,
      root,
      undefined,
      "wiki/plans/../Demo.plan",
    ),
    /Invalid plan path/,
  );
  await assert.rejects(
    createArtifact(
      "plan",
      "Demo",
      "plan Demo\n",
      root,
      undefined,
      "wiki/plans/new/deep/Demo.plan",
    ),
  );
  assert.deepEqual(await readdir(join(root, "wiki/plans")), []);
  await mkdir(join(root, "wiki/plans/project/Demo.plan"), {
    recursive: true,
  });
  await assert.rejects(
    createArtifact(
      "plan",
      "Demo",
      source,
      root,
      undefined,
      "wiki/plans/project/Demo.plan",
    ),
    /already exists/,
  );
});

test("symlink ancestors cannot redirect Plan writes outside the repository", async (t) => {
  const root = await repository(t);
  const outside = await mkdtemp(join(tmpdir(), "nested-plan-outside-"));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await symlink(outside, join(root, "wiki/plans/project"));
  await assert.rejects(
    createArtifact(
      "plan",
      "Demo",
      source,
      root,
      undefined,
      "wiki/plans/project/new/Demo.plan",
    ),
  );
  assert.deepEqual(await readdir(outside), []);
});

test("argv --path creates a nested Plan through the application service", async (t) => {
  const root = await repository(t);
  await writeFile(join(root, "goal.md"), "Create from argv.\n");
  const status = await runWorkflowCli([
    "create",
    "plan",
    "--root",
    root,
    "--id",
    "Demo",
    "--path",
    "wiki/plans/argv/deep/Demo.plan",
    "--set",
    "title=Demo",
    "--file",
    `goal=${join(root, "goal.md")}`,
  ]);
  assert.equal(status, 0);
  assert.match(
    await readFile(join(root, "wiki/plans/argv/deep/Demo.plan"), "utf8"),
    /Create from argv/,
  );
});
