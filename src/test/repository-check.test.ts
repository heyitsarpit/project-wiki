import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { buildRepositoryCheckResult } from "../repository-check.js";
import { discoverRepository } from "../repository.js";

test("repository check result combines artifact, graph, and index diagnostics in stable order", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-repository-check-"));
  t.after(async () => rm(root, { recursive: true, force: true }));

  const taskDirectory = join(root, "workflow", "tasks", "Example");
  await mkdir(taskDirectory, { recursive: true });
  await writeFile(
    join(taskDirectory, "epic.task"),
    "epic Example\n    title Example\n    status active\n",
    "utf8",
  );
  await writeFile(
    join(taskDirectory, "P1.task"),
    [
      "phase P1",
      "    title First phase",
      "    tasks",
      "        T1",
      "            title First task",
      "            status open",
      "            priority P1",
      "            UNKNOWN value",
      "            DERIVES_FROM [@plan.Missing.O1]",
      "",
    ].join("\n"),
    "utf8",
  );

  const discovery = await discoverRepository(root);
  const result = buildRepositoryCheckResult(discovery, [
    {
      filePath: "spec.index",
      line: 1,
      code: "SPEC_INDEX_STALE",
      message: "spec.index does not match discovered .spec paths; run workflow repair index.",
    },
  ]);

  assert.deepEqual(result, {
    ok: false,
    diagnostics: [
      {
        filePath: "spec.index",
        line: 1,
        code: "SPEC_INDEX_STALE",
        message: "spec.index does not match discovered .spec paths; run workflow repair index.",
      },
      {
        filePath: "workflow/tasks/Example/P1.task",
        line: 8,
        code: "UNKNOWN_TASK_FIELD",
        message: "Unrecognized task field: UNKNOWN.",
      },
      {
        filePath: "workflow/tasks/Example/P1.task",
        line: 9,
        code: "UNRESOLVED_PLAN_REFERENCE",
        message: "Plan reference @plan.Missing.O1 does not resolve.",
      },
    ],
  });
});
