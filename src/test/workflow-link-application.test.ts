import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { Result, Schema } from "effect";

import {
  executeWorkflowLinkRequest,
  WorkflowLinkRequestSchema,
} from "../workflow-link-application.js";

async function makeRepository(): Promise<{
  readonly root: string;
  readonly cleanup: () => Promise<void>;
}> {
  const root = await mkdtemp(join(tmpdir(), "workflow-link-application-"));
  await mkdir(join(root, "workflow", "plans"), { recursive: true });
  await mkdir(join(root, "workflow", "tasks", "Demo"), { recursive: true });
  await mkdir(join(root, "workflow", "tasks", "Other"), { recursive: true });
  await mkdir(join(root, "specs"), { recursive: true });
  await writeFile(
    join(root, "workflow", "plans", "Roadmap.plan"),
    "plan Roadmap\n    title Roadmap\n    goal\n        Keep links checked.\n    outcomes\n        O1 Stable links\n    decisions\n        D1 Preserve rationale\n",
    "utf8",
  );
  await writeFile(
    join(root, "workflow", "tasks", "Demo", "epic.task"),
    "epic Demo\n    title Demo\n    status active\n",
    "utf8",
  );
  await writeFile(
    join(root, "workflow", "tasks", "Demo", "P1.task"),
    "phase P1\n    title First phase\n    tasks\n        T1\n            title First\n            status open\n            priority high\n        T2\n            title Second\n            status open\n            priority medium\n        T3\n            title Third\n            status open\n            priority low\n",
    "utf8",
  );
  await writeFile(
    join(root, "workflow", "tasks", "Other", "epic.task"),
    "epic Other\n    title Other\n    status active\n",
    "utf8",
  );
  await writeFile(
    join(root, "workflow", "tasks", "Other", "P1.task"),
    "phase P1\n    title Other phase\n    tasks\n        T9\n            title Ninth\n            status open\n            priority medium\n",
    "utf8",
  );
  await writeFile(
    join(root, "specs", "Trace.spec"),
    "spec Trace\nstatus proposed\nbasis fixture\nlocation tests\n",
    "utf8",
  );
  await writeFile(
    join(root, "workflow/spec.index"),
    "specs/Trace.spec\n",
    "utf8",
  );
  return { root, cleanup: () => rm(root, { recursive: true, force: true }) };
}

test("write.link schema admits a finite task-to-task request", () => {
  const request = {
    version: 1,
    op: "write.link",
    root: "/repo",
    requestId: "link-1",
    input: {
      operation: "add",
      kind: "parent",
      source: { kind: "task", epicId: "Demo", taskId: "T2" },
      target: { kind: "task", epicId: "Demo", taskId: "T1" },
    },
  };

  assert.equal(
    Result.isSuccess(
      Schema.decodeUnknownResult(WorkflowLinkRequestSchema)(request),
    ),
    true,
  );
  assert.equal(
    Result.isSuccess(
      Schema.decodeUnknownResult(WorkflowLinkRequestSchema)({
        ...request,
        input: { ...request.input, kind: "custom" },
      }),
    ),
    false,
  );
});

test("write.link add commits one checked same-file task relationship", async (t) => {
  const repository = await makeRepository();
  t.after(repository.cleanup);

  const result = await executeWorkflowLinkRequest({
    version: 1,
    op: "write.link",
    root: repository.root,
    requestId: "link-parent",
    input: {
      operation: "add",
      kind: "parent",
      source: { kind: "task", epicId: "Demo", taskId: "T2" },
      target: { kind: "task", epicId: "Demo", taskId: "T1" },
    },
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.op, "write.link");
  assert.equal(result.requestId, "link-parent");
  assert.equal(result.data.path, "workflow/tasks/Demo/P1.task");
  assert.equal(result.data.written, true);
  assert.match(
    await readFile(join(repository.root, result.data.path), "utf8"),
    /parent \[@T1\]/,
  );
});

test("write.link defers candidate graph validation to the final checked proposal", async (t) => {
  const repository = await makeRepository();
  t.after(repository.cleanup);
  let candidateGraphValidations = 0;

  const result = await executeWorkflowLinkRequest(
    {
      version: 1,
      op: "write.link",
      root: repository.root,
      input: {
        operation: "add",
        kind: "blocked-by",
        source: { kind: "task", epicId: "Demo", taskId: "T2" },
        target: { kind: "task", epicId: "Other", taskId: "T9" },
      },
    },
    repository.root,
    {
      proposalObserver: {
        onCandidateGraphValidation: () => {
          candidateGraphValidations += 1;
        },
      },
    },
  );

  assert.equal(result.ok, true);
  assert.equal(candidateGraphValidations, 0);
});

test("write.link add and remove cover all five closed relationship kinds", async (t) => {
  const repository = await makeRepository();
  t.after(repository.cleanup);
  const cases = [
    {
      kind: "parent",
      source: { kind: "task", epicId: "Demo", taskId: "T2" },
      target: { kind: "task", epicId: "Demo", taskId: "T1" },
      path: "workflow/tasks/Demo/P1.task",
    },
    {
      kind: "blocked-by",
      source: { kind: "epic", epicId: "Demo" },
      target: { kind: "task", epicId: "Other", taskId: "T9" },
      path: "workflow/tasks/Demo/epic.task",
    },
    {
      kind: "derives-from",
      source: { kind: "task", epicId: "Demo", taskId: "T1" },
      target: { kind: "plan", planId: "Roadmap", objectId: "D1" },
      path: "workflow/tasks/Demo/P1.task",
    },
    {
      kind: "satisfies",
      source: { kind: "task", epicId: "Demo", taskId: "T2" },
      target: { kind: "plan", planId: "Roadmap", objectId: "O1" },
      path: "workflow/tasks/Demo/P1.task",
    },
    {
      kind: "spec-trace",
      source: { kind: "spec", specId: "Trace" },
      target: { kind: "task", epicId: "Other", taskId: "T9" },
      path: "specs/Trace.spec",
    },
  ] as const;

  for (const link of cases) {
    const base = {
      version: 1 as const,
      op: "write.link" as const,
      root: repository.root,
      input: {
        operation: "add" as const,
        kind: link.kind,
        source: link.source,
        target: link.target,
      },
    };
    const added = await executeWorkflowLinkRequest(base);
    assert.equal(added.ok, true, `${link.kind} add: ${JSON.stringify(added)}`);
    if (!added.ok) continue;
    assert.equal(added.data.path, link.path);

    const removed = await executeWorkflowLinkRequest({
      ...base,
      input: { ...base.input, operation: "remove" },
    });
    assert.equal(removed.ok, true, `${link.kind} remove`);
    if (removed.ok) assert.equal(removed.data.path, link.path);
  }
});

test("write.link refuses invalid direction, duplicate parents, and blocker cycles", async (t) => {
  const repository = await makeRepository();
  t.after(repository.cleanup);
  const addParent = {
    version: 1 as const,
    op: "write.link" as const,
    root: repository.root,
    input: {
      operation: "add" as const,
      kind: "parent" as const,
      source: { kind: "task" as const, epicId: "Demo", taskId: "T2" },
      target: { kind: "task" as const, epicId: "Demo", taskId: "T1" },
    },
  };
  const wrongDirection = await executeWorkflowLinkRequest({
    ...addParent,
    input: {
      ...addParent.input,
      source: { kind: "epic", epicId: "Demo" },
    },
  });
  assert.equal(wrongDirection.ok, false);
  if (!wrongDirection.ok) {
    assert.equal(wrongDirection.error.code, "WRITE_REFUSED");
    assert.equal(wrongDirection.error.diagnostics?.[0]?.code, "LINK_DIRECTION");
  }

  assert.equal((await executeWorkflowLinkRequest(addParent)).ok, true);
  const secondParent = await executeWorkflowLinkRequest({
    ...addParent,
    input: {
      ...addParent.input,
      target: { kind: "task", epicId: "Demo", taskId: "T3" },
    },
  });
  assert.equal(secondParent.ok, false);
  if (!secondParent.ok) {
    assert.equal(secondParent.error.code, "WRITE_REFUSED");
    assert.equal(
      secondParent.error.diagnostics?.[0]?.code,
      "TASK_PARENT_CARDINALITY",
    );
  }

  const blockerRequest = {
    ...addParent,
    input: {
      ...addParent.input,
      kind: "blocked-by" as const,
      source: { kind: "task" as const, epicId: "Demo", taskId: "T2" },
      target: { kind: "task" as const, epicId: "Demo", taskId: "T1" },
    },
  };
  assert.equal((await executeWorkflowLinkRequest(blockerRequest)).ok, true);
  const cycle = await executeWorkflowLinkRequest({
    ...blockerRequest,
    input: {
      ...blockerRequest.input,
      source: { kind: "task", epicId: "Demo", taskId: "T1" },
      target: { kind: "task", epicId: "Demo", taskId: "T2" },
    },
  });
  assert.equal(cycle.ok, false);
  if (!cycle.ok) {
    assert.equal(cycle.error.code, "WRITE_REFUSED");
    assert.ok(
      cycle.error.diagnostics?.some(
        ({ code }) => code === "TASK_BLOCKER_CYCLE",
      ),
    );
  }
});

test("write.link removal purges an unreferenced tombstone in the same task file", async (t) => {
  const repository = await makeRepository();
  t.after(repository.cleanup);
  const path = "workflow/tasks/Demo/P1.task";
  const source =
    "phase P1\n    title First phase\n    tasks\n" +
    "        T1\n            title Retired target\n            status tombstone\n            priority low\n            deletion_reason\n                No longer needed.\n            cleanup_when_unreferenced true\n" +
    "        T2\n            title Former child\n            status open\n            priority medium\n            parent [@T1]\n" +
    "        T3\n            title Unrelated task\n            status open\n            priority low\n";
  await writeFile(join(repository.root, path), source, "utf8");
  const stages: string[] = [];

  const result = await executeWorkflowLinkRequest(
    {
      version: 1,
      op: "write.link",
      root: repository.root,
      input: {
        operation: "remove",
        kind: "parent",
        source: { kind: "task", epicId: "Demo", taskId: "T2" },
        target: { kind: "task", epicId: "Demo", taskId: "T1" },
      },
    },
    repository.root,
    { observer: { onStage: (stage) => stages.push(stage) } },
  );

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.data.path, path);
  assert.equal(result.data.written, true);
  assert.deepEqual(
    stages.filter((stage) => stage === "transaction-applied"),
    ["transaction-applied"],
  );
  assert.equal(
    await readFile(join(repository.root, path), "utf8"),
    "phase P1\n    title First phase\n    tasks\n" +
      "        T2\n            title Former child\n            status open\n            priority medium\n" +
      "        T3\n            title Unrelated task\n            status open\n            priority low\n",
  );
});

test("write.link removal retains a tombstone while another incoming task reference remains", async (t) => {
  const repository = await makeRepository();
  t.after(repository.cleanup);
  const path = "workflow/tasks/Demo/P1.task";
  const source =
    "phase P1\n    title First phase\n    tasks\n" +
    "        T1\n            title Retired target\n            status tombstone\n            priority low\n            deletion_reason\n                No longer needed.\n            cleanup_when_unreferenced true\n" +
    "        T2\n            title First child\n            status open\n            priority medium\n            parent [@T1]\n" +
    "        T3\n            title Remaining child\n            status open\n            priority low\n            parent [@T1]\n";
  await writeFile(join(repository.root, path), source, "utf8");

  const result = await executeWorkflowLinkRequest({
    version: 1,
    op: "write.link",
    root: repository.root,
    input: {
      operation: "remove",
      kind: "parent",
      source: { kind: "task", epicId: "Demo", taskId: "T2" },
      target: { kind: "task", epicId: "Demo", taskId: "T1" },
    },
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.data.written, true);
  const after = await readFile(join(repository.root, path), "utf8");
  assert.match(after, /T1\n            title Retired target/);
  const t3Start = after.indexOf("        T3\n");
  assert.notEqual(t3Start, -1);
  const t2Record = after.slice(after.indexOf("        T2\n"), t3Start);
  const t3Record = after.slice(t3Start);
  assert.doesNotMatch(t2Record, /parent \[@T1\]/);
  assert.match(t3Record, /parent \[@T1\]/);
});

test("write.link add and remove edit a fenced Markdown Spec without changing surrounding Markdown", async (t) => {
  const repository = await makeRepository();
  t.after(repository.cleanup);
  const path = "specs/Guideline.md";
  const original = [
    "# User guide",
    "",
    "Keep this prose byte-identical.",
    "```spec",
    "spec Guideline",
    "status proposed",
    "basis editor fixture",
    "location docs",
    "derives_from [@plan.Roadmap.O1]",
    "```",
    "",
    "Trailing prose stays untouched.",
    "",
  ].join("\r\n");
  await writeFile(join(repository.root, path), original, "utf8");

  const base = {
    version: 1 as const,
    op: "write.link" as const,
    root: repository.root,
    input: {
      operation: "add" as const,
      kind: "spec-trace" as const,
      source: { kind: "spec" as const, specId: "Guideline" },
      target: {
        kind: "task" as const,
        epicId: "Other",
        taskId: "T9",
      },
    },
  };
  let markdownGraphValidations = 0;
  const added = await executeWorkflowLinkRequest(base, repository.root, {
    proposalObserver: {
      onCandidateGraphValidation: () => {
        markdownGraphValidations += 1;
      },
    },
  });

  assert.equal(added.ok, true, JSON.stringify(added));
  assert.equal(markdownGraphValidations, 1);
  if (!added.ok) return;
  assert.equal(added.data.path, path);
  assert.equal(
    await readFile(join(repository.root, path), "utf8"),
    original.replace(
      "derives_from [@plan.Roadmap.O1]\r\n",
      "derives_from [@plan.Roadmap.O1, @task.Other.T9]\r\n",
    ),
  );

  const removed = await executeWorkflowLinkRequest({
    ...base,
    input: { ...base.input, operation: "remove" },
  });
  assert.equal(removed.ok, true, JSON.stringify(removed));
  if (!removed.ok) return;
  assert.equal(removed.data.path, path);
  assert.equal(await readFile(join(repository.root, path), "utf8"), original);
});

test("write.link removal purges a tombstone whose last incoming reference is in a fenced Markdown Spec", async (t) => {
  const repository = await makeRepository();
  t.after(repository.cleanup);
  const taskPath = "workflow/tasks/Other/P1.task";
  const markdownPath = "specs/Guideline.md";
  await writeFile(
    join(repository.root, taskPath),
    "phase P1\n    title Other phase\n    tasks\n" +
      "        T9\n            title Retired task\n            status tombstone\n            priority low\n            deletion_reason\n                No longer needed.\n            cleanup_when_unreferenced true\n",
    "utf8",
  );
  const markdown = [
    "# User guide",
    "",
    "Keep this prose byte-identical.",
    "```spec",
    "spec Guideline",
    "status proposed",
    "basis cleanup fixture",
    "location docs",
    "derives_from [@task.Other.T9]",
    "```",
    "",
    "Trailing prose stays untouched.",
    "",
  ].join("\r\n");
  await writeFile(join(repository.root, markdownPath), markdown, "utf8");

  const result = await executeWorkflowLinkRequest({
    version: 1,
    op: "write.link",
    root: repository.root,
    input: {
      operation: "remove",
      kind: "spec-trace",
      source: { kind: "spec", specId: "Guideline" },
      target: { kind: "task", epicId: "Other", taskId: "T9" },
    },
  });

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.equal(result.data.path, markdownPath);
  assert.equal(result.data.written, true);
  assert.equal(
    await readFile(join(repository.root, markdownPath), "utf8"),
    markdown.replace(
      "derives_from [@task.Other.T9]\r\n",
      "derives_from []\r\n",
    ),
  );
  assert.equal(
    await readFile(join(repository.root, taskPath), "utf8"),
    "phase P1\n    title Other phase\n    tasks\n",
  );
});

test("write.link refuses malformed fenced Markdown Specs with structured diagnostics before writing", async (t) => {
  const repository = await makeRepository();
  t.after(repository.cleanup);
  const invalidMarkdown =
    "# Broken notes\n\n```spec\nspec Broken\nstatus proposed\n";
  const markdownPath = "docs/Broken.md";
  await mkdir(join(repository.root, "docs"), { recursive: true });
  await writeFile(join(repository.root, markdownPath), invalidMarkdown, "utf8");
  const originalSpec = await readFile(
    join(repository.root, "specs", "Trace.spec"),
    "utf8",
  );
  const stages: string[] = [];

  const result = await executeWorkflowLinkRequest(
    {
      version: 1,
      op: "write.link",
      root: repository.root,
      input: {
        operation: "add",
        kind: "spec-trace",
        source: { kind: "spec", specId: "Trace" },
        target: { kind: "task", epicId: "Other", taskId: "T9" },
      },
    },
    repository.root,
    { observer: { onStage: (stage) => stages.push(stage) } },
  );

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.error.code, "WRITE_REFUSED");
  assert.ok(
    result.error.diagnostics?.some(
      ({ code, filePath }) =>
        code === "SPEC_FENCE_UNCLOSED" && filePath === markdownPath,
    ),
  );
  assert.equal(
    await readFile(join(repository.root, "specs", "Trace.spec"), "utf8"),
    originalSpec,
  );
  assert.deepEqual(
    stages.filter((stage) => stage === "transaction-applied"),
    [],
  );
});
