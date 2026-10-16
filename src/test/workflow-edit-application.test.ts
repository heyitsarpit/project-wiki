import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { Schema } from "effect";

import {
  executeWorkflowEditRequest,
  WorkflowEditRequestSchema,
  WorkflowEditResultSchema,
} from "../workflow-edit-application.js";

const planFixture = fileURLToPath(
  new URL(
    "../../test/fixtures/workflow/input/plans/RebuildWorkflow.plan",
    import.meta.url,
  ),
);
const specFixture = fileURLToPath(
  new URL(
    "../../test/fixtures/input/workflow-formatting.spec",
    import.meta.url,
  ),
);

const epicSource =
  "epic RebuildWorkflow\n" +
  "    title Original Epic\n" +
  "    status active\n";

const phaseSource =
  "phase P1\n" +
  "    title Initial phase\n\n" +
  "    tasks\n" +
  "        T1\n" +
  "            title Initial task\n" +
  "            status open\n" +
  "            priority low\n";

test("edit protocol schemas admit the five addressed operations", () => {
  const requests = [
    {
      version: 1,
      op: "write.edit.plan",
      root: "/repository",
      input: { planId: "Roadmap", fields: { goal: "A goal." } },
    },
    {
      version: 1,
      op: "write.edit.epic",
      root: "/repository",
      input: {
        epicId: "Build",
        fields: { derives_from: ["@plan.Roadmap.O1"] },
      },
    },
    {
      version: 1,
      op: "write.edit.phase",
      root: "/repository",
      input: { epicId: "Build", phaseId: "P1", fields: { title: "Build" } },
    },
    {
      version: 1,
      op: "write.edit.task",
      root: "/repository",
      input: {
        epicId: "Build",
        taskId: "T1",
        fields: {
          cleanup_when_unreferenced: true,
          deleted_at: "2026-09-28T00:00:00Z",
        },
      },
    },
    {
      version: 1,
      op: "write.edit.spec",
      root: "/repository",
      input: {
        specId: "BuildContract",
        fields: { realized_by: "src/build.ts" },
      },
    },
  ];

  const decoded = requests.map((request) =>
    Schema.decodeUnknownSync(WorkflowEditRequestSchema)(request),
  );
  assert.deepEqual(
    decoded.map(({ op }) => op),
    [
      "write.edit.plan",
      "write.edit.epic",
      "write.edit.phase",
      "write.edit.task",
      "write.edit.spec",
    ],
  );
  const result = Schema.decodeUnknownSync(WorkflowEditResultSchema)({
    version: 1,
    op: "write.edit.plan",
    root: "/repository",
    ok: false,
    error: { code: "WRITE_REFUSED", message: "Plan is missing." },
  });
  assert.equal(result.ok, false);
});

async function createRepository(t: test.TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "workflow-edit-repository-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "workflow", "plans"), { recursive: true });
  await mkdir(join(root, "workflow", "tasks", "RebuildWorkflow"), {
    recursive: true,
  });
  await writeFile(join(root, "workflow/spec.index"), "", "utf8");
  await writeFile(
    join(root, "workflow", "plans", "RebuildWorkflow.plan"),
    await readFile(planFixture, "utf8"),
    "utf8",
  );
  await writeFile(
    join(root, "workflow", "tasks", "RebuildWorkflow", "epic.task"),
    epicSource,
    "utf8",
  );
  await writeFile(
    join(root, "workflow", "tasks", "RebuildWorkflow", "P1.task"),
    phaseSource,
    "utf8",
  );
  return root;
}

test("plan edit changes only requested source bytes through the mutation coordinator", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-edit-plan-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "workflow", "plans"), { recursive: true });
  await writeFile(join(root, "workflow/spec.index"), "", "utf8");
  const original = await readFile(planFixture, "utf8");
  const path = join(root, "workflow", "plans", "RebuildWorkflow.plan");
  await writeFile(path, original, "utf8");

  const result = await executeWorkflowEditRequest({
    version: 1,
    op: "write.edit.plan",
    root,
    input: {
      planId: "RebuildWorkflow",
      fields: { title: "Edited without reformatting" },
    },
  });

  assert.equal(result.op, "write.edit.plan");
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.data.path, "workflow/plans/RebuildWorkflow.plan");
  assert.equal(result.data.written, true);
  assert.equal(
    await readFile(path, "utf8"),
    original.replace(
      "Rebuild the workflow and spec system",
      "Edited without reformatting",
    ),
  );
});

test("Epic edit changes its requested source span through the mutation coordinator", async (t) => {
  const root = await createRepository(t);
  const path = join(root, "workflow", "tasks", "RebuildWorkflow", "epic.task");

  const result = await executeWorkflowEditRequest({
    version: 1,
    op: "write.edit.epic",
    root,
    input: {
      epicId: "RebuildWorkflow",
      fields: { title: "Edited Epic" },
    },
  });

  assert.equal(result.op, "write.edit.epic");
  assert.equal(result.ok, true);
  assert.equal(
    await readFile(path, "utf8"),
    epicSource.replace("Original Epic", "Edited Epic"),
  );
});

test("Epic edit refuses unresolved proposed references without writing", async (t) => {
  const root = await createRepository(t);
  const path = join(root, "workflow", "tasks", "RebuildWorkflow", "epic.task");

  const result = await executeWorkflowEditRequest({
    version: 1,
    op: "write.edit.epic",
    root,
    input: {
      epicId: "RebuildWorkflow",
      fields: { blocked_by: ["@task.Missing.T9"] },
    },
  });

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.error.code, "WRITE_REFUSED");
  assert.ok(
    result.error.diagnostics?.some(
      ({ code }) => code === "UNRESOLVED_TASK_REFERENCE",
    ),
  );
  assert.equal(await readFile(path, "utf8"), epicSource);
});

test("Phase edit changes only the phase title and preserves its task bytes", async (t) => {
  const root = await createRepository(t);
  const path = join(root, "workflow", "tasks", "RebuildWorkflow", "P1.task");

  const result = await executeWorkflowEditRequest({
    version: 1,
    op: "write.edit.phase",
    root,
    input: {
      epicId: "RebuildWorkflow",
      phaseId: "P1",
      fields: { title: "Edited phase" },
    },
  });

  assert.equal(result.op, "write.edit.phase");
  assert.equal(result.ok, true);
  assert.equal(
    await readFile(path, "utf8"),
    phaseSource.replace("Initial phase", "Edited phase"),
  );
});

test("Task edit maps snake_case fields and appends an authored dated comment", async (t) => {
  const root = await createRepository(t);
  const path = join(root, "workflow", "tasks", "RebuildWorkflow", "P1.task");

  const result = await executeWorkflowEditRequest({
    version: 1,
    op: "write.edit.task",
    root,
    input: {
      epicId: "RebuildWorkflow",
      taskId: "T1",
      fields: {
        status: "in_progress",
        labels: ["feature", "urgent"],
        comment: {
          timestamp: "2026-09-28T10:00:00Z",
          text: "First line.\nSecond line.",
        },
      },
    },
  });

  assert.equal(result.op, "write.edit.task");
  assert.equal(result.ok, true);
  const updated = await readFile(path, "utf8");
  assert.match(updated, /            status in_progress\n/);
  assert.match(updated, /            labels \[feature, urgent\]\n/);
  assert.match(
    updated,
    /            comment 2026-09-28T10:00:00Z\n                First line\.\n                Second line\.\n/,
  );
  assert.equal(
    updated.slice(0, updated.indexOf("        T1")),
    "phase P1\n    title Initial phase\n\n    tasks\n",
  );
});

const taskFieldInjectionCases = [
  {
    name: "title",
    fields: { title: "Edited title\n            work_type secret" },
  },
  {
    name: "assignee",
    fields: { assignee: "owner\n            work_type secret" },
  },
  {
    name: "defer_until",
    fields: { defer_until: "2026-09-28\n            work_type secret" },
  },
  {
    name: "deleted_at",
    fields: {
      deleted_at: "2026-09-28T00:00:00Z\n            work_type secret",
    },
  },
  {
    name: "comment timestamp",
    fields: {
      comment: {
        timestamp: "2026-09-28T00:00:00Z\n            work_type secret",
        text: "",
      },
    },
  },
] as const;

for (const { name, fields } of taskFieldInjectionCases) {
  test(`Task edit refuses newline injection through ${name} without writing`, async (t) => {
    const root = await createRepository(t);
    const path = join(root, "workflow", "tasks", "RebuildWorkflow", "P1.task");

    const result = await executeWorkflowEditRequest({
      version: 1,
      op: "write.edit.task",
      root,
      input: { epicId: "RebuildWorkflow", taskId: "T1", fields },
    });

    assert.equal(result.ok, false, JSON.stringify(result));
    if (result.ok) return;
    assert.equal(result.error.code, "WRITE_REFUSED");
    assert.equal(await readFile(path, "utf8"), phaseSource);
  });
}

test("Task edit refuses a value that does not round-trip through the task model", async (t) => {
  const root = await createRepository(t);
  const path = join(root, "workflow", "tasks", "RebuildWorkflow", "P1.task");

  const result = await executeWorkflowEditRequest({
    version: 1,
    op: "write.edit.task",
    root,
    input: {
      epicId: "RebuildWorkflow",
      taskId: "T1",
      fields: { labels: ["alpha, beta"] },
    },
  });

  assert.equal(result.ok, false, JSON.stringify(result));
  if (result.ok) return;
  assert.equal(result.error.code, "WRITE_REFUSED");
  assert.ok(
    result.error.diagnostics?.some(
      ({ code }) => code === "EDIT_UNEXPECTED_MODEL_CHANGE",
    ),
  );
  assert.equal(await readFile(path, "utf8"), phaseSource);
});

test("Spec edit changes top-level metadata while preserving declaration bytes", async (t) => {
  const root = await createRepository(t);
  const specPath = join(root, "specs", "WorkflowFormatting.spec");
  await mkdir(join(root, "specs"));
  const original = await readFile(specFixture, "utf8");
  await writeFile(specPath, original, "utf8");
  await writeFile(
    join(root, "workflow/spec.index"),
    "specs/WorkflowFormatting.spec\n",
    "utf8",
  );

  const result = await executeWorkflowEditRequest({
    version: 1,
    op: "write.edit.spec",
    root,
    input: {
      specId: "WorkflowFormatting",
      fields: { basis: "Confirmed from repository behavior" },
    },
  });

  assert.equal(result.op, "write.edit.spec");
  assert.equal(result.ok, true);
  assert.equal(
    await readFile(specPath, "utf8"),
    original.replace(
      "basis T1L formatting example",
      "basis Confirmed from repository behavior",
    ),
  );
});

function eligibleTombstonePhase(children = ""): string {
  return (
    "phase P1\n    title Initial phase\n\n    tasks\n" +
    "        T1\n            title Retired target\n            status tombstone\n            priority low\n            deletion_reason\n                No longer needed.\n            cleanup_when_unreferenced true\n" +
    children
  );
}

test("Epic edit purges a tombstone after removing its last blocked_by and derives_from references", async (t) => {
  const root = await createRepository(t);
  const phasePath = join(
    root,
    "workflow",
    "tasks",
    "RetiredWorkflow",
    "P1.task",
  );
  const epicPath = join(
    root,
    "workflow",
    "tasks",
    "RebuildWorkflow",
    "epic.task",
  );
  const epicWithTaskReferences =
    "epic RebuildWorkflow\n    title Original Epic\n    status active\n" +
    "    blocked_by [@task.RetiredWorkflow.T1]\n" +
    "    derives_from [@plan.RebuildWorkflow.O1]\n";
  await mkdir(join(root, "workflow", "tasks", "RetiredWorkflow"), {
    recursive: true,
  });
  await writeFile(
    join(root, "workflow", "tasks", "RetiredWorkflow", "epic.task"),
    "epic RetiredWorkflow\n    title Retired Epic\n    status active\n",
    "utf8",
  );
  await writeFile(phasePath, eligibleTombstonePhase(), "utf8");
  await writeFile(epicPath, epicWithTaskReferences, "utf8");
  const stages: string[] = [];

  const result = await executeWorkflowEditRequest(
    {
      version: 1,
      op: "write.edit.epic",
      root,
      input: {
        epicId: "RebuildWorkflow",
        fields: { blocked_by: [], derives_from: [] },
      },
    },
    { mutationObserver: { onStage: (stage) => stages.push(stage) } },
  );

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.equal(result.data.written, true);
  assert.deepEqual(
    stages.filter((stage) => stage === "transaction-applied"),
    ["transaction-applied"],
  );
  assert.equal(
    await readFile(epicPath, "utf8"),
    "epic RebuildWorkflow\n    title Original Epic\n    status active\n" +
      "    blocked_by []\n    derives_from []\n",
  );
  assert.equal(
    await readFile(phasePath, "utf8"),
    "phase P1\n    title Initial phase\n\n    tasks\n",
  );
});

test("Spec edit purges a tombstone after removing its last derives_from reference", async (t) => {
  const root = await createRepository(t);
  const phasePath = join(
    root,
    "workflow",
    "tasks",
    "RebuildWorkflow",
    "P1.task",
  );
  const specPath = join(root, "specs", "CleanupSpec.spec");
  await writeFile(phasePath, eligibleTombstonePhase(), "utf8");
  await mkdir(join(root, "specs"), { recursive: true });
  await writeFile(
    specPath,
    "spec CleanupSpec\nstatus proposed\nbasis fixture\nlocation tests\nderives_from [@task.RebuildWorkflow.T1]\n",
    "utf8",
  );
  await writeFile(
    join(root, "workflow/spec.index"),
    "specs/CleanupSpec.spec\n",
    "utf8",
  );
  const stages: string[] = [];

  const result = await executeWorkflowEditRequest(
    {
      version: 1,
      op: "write.edit.spec",
      root,
      input: {
        specId: "CleanupSpec",
        fields: { derives_from: [] },
      },
    },
    { mutationObserver: { onStage: (stage) => stages.push(stage) } },
  );

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.equal(result.data.written, true);
  assert.deepEqual(
    stages.filter((stage) => stage === "transaction-applied"),
    ["transaction-applied"],
  );
  assert.equal(
    await readFile(specPath, "utf8"),
    "spec CleanupSpec\nstatus proposed\nbasis fixture\nlocation tests\nderives_from []\n",
  );
  assert.equal(
    await readFile(phasePath, "utf8"),
    "phase P1\n    title Initial phase\n\n    tasks\n",
  );
});

test("Task edit removes a newly cleanup-marked tombstone in the same phase proposal", async (t) => {
  const root = await createRepository(t);
  const phasePath = join(
    root,
    "workflow",
    "tasks",
    "RebuildWorkflow",
    "P1.task",
  );
  const source =
    "phase P1\n    title Initial phase\n\n    tasks\n" +
    "        T1\n            title Retired task\n            status open\n            priority low\n" +
    "        T2\n            title Keep sibling\n            status open\n            priority medium\n";
  await writeFile(phasePath, source, "utf8");
  const stages: string[] = [];

  const result = await executeWorkflowEditRequest(
    {
      version: 1,
      op: "write.edit.task",
      root,
      input: {
        epicId: "RebuildWorkflow",
        taskId: "T1",
        fields: {
          status: "tombstone",
          deleted_at: "2026-09-28T00:00:00Z",
          deletion_reason: "Retired after replacement.",
          cleanup_when_unreferenced: true,
        },
      },
    },
    { mutationObserver: { onStage: (stage) => stages.push(stage) } },
  );

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.equal(result.data.written, true);
  assert.deepEqual(
    stages.filter((stage) => stage === "transaction-applied"),
    ["transaction-applied"],
  );
  assert.equal(
    await readFile(phasePath, "utf8"),
    "phase P1\n    title Initial phase\n\n    tasks\n" +
      "        T2\n            title Keep sibling\n            status open\n            priority medium\n",
  );
});
