import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { checkRepository } from "../repository-check.js";

async function repository(
  t: test.TestContext,
  description: string,
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "workflow-planned-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  for (const [path, contents] of Object.entries({
    "wiki/tasks/E/epic.task": "epic E\ntitle E\nstatus active\n",
    "wiki/tasks/E/P1.task": [
      "phase P1",
      "title One",
      "tasks",
      "    T1",
      "        title     Build it",
      "        status    open",
      "        priority  high",
      "        description",
      `            ${description}`,
      "",
    ].join("\n"),
    "src/exists.ts": "export const a = 1;\n",
  })) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), contents);
  }
  return root;
}

const codes = async (root: string) =>
  (await checkRepository(root)).diagnostics.map(({ code }) => code);

test("code:PATH? names a file the Task will create and passes without it", async (t) => {
  const root = await repository(
    t,
    "Create code:src/new/thing.ts? and use code:src/exists.ts.",
  );
  assert.deepEqual(await codes(root), []);
});

test("a code link to a missing file still fails without the ? marker", async (t) => {
  const root = await repository(t, "Create code:src/new/thing.ts.");
  assert.deepEqual(await codes(root), ["UNRESOLVED_CODE_LINK"]);
});

test("a planned path may exist already, but must stay inside the repository", async (t) => {
  const root = await repository(
    t,
    "Edit code:src/exists.ts? and code:../outside.ts?.",
  );
  assert.deepEqual(await codes(root), ["UNRESOLVED_CODE_LINK"]);
});
