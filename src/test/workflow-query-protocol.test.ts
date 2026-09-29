import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { Result, Schema } from "effect";

import {
  createWorkflowApplicationService,
  encodeWorkflowResult,
  runWorkflowJsonProtocol,
  WorkflowResultSchema,
  workflowApplicationService,
} from "../workflow-application.js";
import type { WorkflowApplicationService } from "../workflow-application.js";
import { executeWorkflowQueryBatch } from "../workflow-query-service.js";

const cli = fileURLToPath(new URL("../workflow-cli.js", import.meta.url));

function batchResults(value: unknown): readonly unknown[] | undefined {
  if (typeof value !== "object" || value === null || !("data" in value)) {
    return undefined;
  }
  const data = value.data;
  if (
    typeof data !== "object" ||
    data === null ||
    !("results" in data) ||
    !Array.isArray(data.results)
  ) {
    return undefined;
  }
  return data.results;
}

async function queryRepository(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "workflow-query-protocol-"));
  await writeFile(join(root, "spec.index"), "", "utf8");
  await mkdir(join(root, "workflow", "tasks", "Demo"), { recursive: true });
  await writeFile(
    join(root, "workflow", "tasks", "Demo", "epic.task"),
    "epic Demo\n    title Demo workflow\n    status active\n    blocked_by []\n",
    "utf8",
  );
  await writeFile(
    join(root, "workflow", "tasks", "Demo", "P1.task"),
    "phase P1\n    title First phase\n    tasks\n        T1\n            title First task\n            status open\n            priority high\n",
    "utf8",
  );
  return root;
}

async function unorderedTaskQueryRepository(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "workflow-query-order-"));
  await writeFile(join(root, "spec.index"), "", "utf8");
  const directory = join(root, "workflow", "tasks", "Demo");
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "epic.task"),
    "epic Demo\n    title Demo workflow\n    status active\n    blocked_by []\n",
    "utf8",
  );
  const task = (id: string, title: string, parent?: string) =>
    `        ${id}\n            title ${title}\n            status open\n            priority high\n${parent ? `            parent [@task.Demo.${parent}]\n` : ""}`;
  await writeFile(
    join(directory, "P2.task"),
    [
      "phase P2",
      "    title Second phase",
      "    tasks",
      task("T10", "Keep ten", "T2"),
      task("T02", "Keep zero two", "T2"),
      task("T2", "Keep two"),
      task("T3", "Drop three"),
    ].join("\n"),
    "utf8",
  );
  await writeFile(
    join(directory, "P10.task"),
    [
      "phase P10",
      "    title Tenth phase",
      "    tasks",
      task("T1", "Keep one"),
      task("T5", "Drop five"),
    ].join("\n"),
    "utf8",
  );
  return root;
}

test("stdin query.list returns tasks from the shared checked view", async (t) => {
  const root = await queryRepository();
  t.after(async () => rm(root, { recursive: true, force: true }));

  const outcome = await runWorkflowJsonProtocol(
    JSON.stringify({
      version: 1,
      op: "query.list",
      root,
      requestId: "list-one",
      input: { kind: "task" },
    }),
  );

  assert.equal(outcome.exitCode, 0);
  assert.deepEqual(outcome.response, {
    version: 1,
    op: "query.list",
    root,
    requestId: "list-one",
    ok: true,
    data: {
      tasks: [
        {
          id: "T1",
          epicId: "Demo",
          phaseId: "P1",
          filePath: "workflow/tasks/Demo/P1.task",
          title: "First task",
          status: "open",
          priority: "high",
          labels: [],
          parent: [],
          blockedBy: [],
          derivesFrom: [],
          satisfies: [],
        },
      ],
    },
  });
});

test("task list and show sort only matching records while preserving natural order", async (t) => {
  const root = await unorderedTaskQueryRepository();
  t.after(async () => rm(root, { recursive: true, force: true }));

  const originalSort = Array.prototype.sort;
  const taskRecordSortLengths: number[] = [];
  Array.prototype.sort = function <Value>(
    this: Value[],
    compareFunction?: (left: Value, right: Value) => number,
  ): Value[] {
    const first = this[0];
    if (
      typeof first === "object" &&
      first !== null &&
      "epicId" in first &&
      "phaseId" in first &&
      "filePath" in first &&
      "task" in first
    ) {
      taskRecordSortLengths.push(this.length);
    }
    return originalSort.call(this, compareFunction);
  };

  let results;
  try {
    results = await executeWorkflowQueryBatch([
      {
        version: 1,
        op: "query.list",
        root,
        input: { kind: "task", text: "keep" },
      },
      {
        version: 1,
        op: "query.show",
        root,
        input: { reference: "@task.Demo.T10" },
      },
      {
        version: 1,
        op: "query.show",
        root,
        input: { reference: "@task.Demo.T2", tree: true },
      },
    ]);
  } finally {
    Array.prototype.sort = originalSort;
  }

  assert.deepEqual(taskRecordSortLengths, [4, 1, 6, 2]);
  assert.equal(results[0]?.kind, "success");
  assert.equal(results[1]?.kind, "success");
  assert.equal(results[2]?.kind, "success");
  if (
    results[0]?.kind !== "success" ||
    results[1]?.kind !== "success" ||
    results[2]?.kind !== "success"
  ) {
    throw new Error("Expected list and show queries to succeed.");
  }
  const tasks = results[0].data.tasks as readonly Record<string, unknown>[];
  assert.deepEqual(
    tasks.map(({ phaseId, id }) => [phaseId, id]),
    [
      ["P2", "T02"],
      ["P2", "T2"],
      ["P2", "T10"],
      ["P10", "T1"],
    ],
  );
  const selected = results[1].data.task as Record<string, unknown>;
  assert.deepEqual([selected.phaseId, selected.id], ["P2", "T10"]);
  const tree = results[2].data.tree as Record<string, unknown>;
  const children = tree.children as readonly Record<string, unknown>[];
  assert.deepEqual(
    children.map(({ id }) => id),
    ["T02", "T10"],
  );
});

test("task queries reject duplicate task IDs before returning partial results", async (t) => {
  const root = await queryRepository();
  await writeFile(
    join(root, "workflow", "tasks", "Demo", "P2.task"),
    "phase P2\n    title Second phase\n    tasks\n        T1\n            title Duplicate task\n            status open\n            priority high\n",
    "utf8",
  );
  t.after(async () => rm(root, { recursive: true, force: true }));

  const results = await executeWorkflowQueryBatch([
    {
      version: 1,
      op: "query.list",
      root,
      input: { kind: "task", text: "First task" },
    },
    {
      version: 1,
      op: "query.list",
      root,
      input: { kind: "task", ready: true },
    },
    {
      version: 1,
      op: "query.show",
      root,
      input: { reference: "@task.Demo.T1" },
    },
    {
      version: 1,
      op: "query.show",
      root,
      input: { reference: "@task.Demo.T1", tree: true },
    },
    { version: 1, op: "query.next", root, input: {} },
  ]);

  assert.deepEqual(
    results.map(({ kind }) => kind),
    Array(5).fill("invalid"),
  );
  for (const result of results) {
    assert.equal(result.kind, "invalid");
    if (result.kind !== "invalid") continue;
    assert.ok(
      result.diagnostics.some(({ code }) => code === "DUPLICATE_TASK_ID"),
    );
  }
});

test("query.batch matches standalone query results and checks one repository snapshot", async (t) => {
  const root = await queryRepository();
  t.after(async () => rm(root, { recursive: true, force: true }));

  const requests = [
    {
      op: "query.list",
      requestId: "batch-list",
      input: { kind: "task" },
    },
    {
      op: "query.show",
      requestId: "batch-show",
      input: { reference: "@task.Demo.T1" },
    },
    {
      op: "query.next",
      requestId: "batch-next",
      input: {},
    },
    {
      op: "query.show",
      requestId: "batch-not-found",
      input: { reference: "@task.Demo.T99" },
    },
    {
      op: "query.list",
      requestId: "batch-invalid-input",
      input: { kind: "epic", ready: true },
    },
  ] as const;
  const standalone = await Promise.all(
    requests.map((request) =>
      runWorkflowJsonProtocol(JSON.stringify({ version: 1, root, ...request })),
    ),
  );
  const layoutParses: Record<string, number> = {};
  const service = createWorkflowApplicationService({
    workflowArtifactCodecObserver: {
      onLayoutParse: (kind) => {
        layoutParses[kind] = (layoutParses[kind] ?? 0) + 1;
      },
    },
  });

  const batch = await runWorkflowJsonProtocol(
    JSON.stringify({
      version: 1,
      op: "query.batch",
      root,
      requestId: "batch-one",
      input: {
        queries: requests.map(({ op, requestId, input }) => ({
          op,
          requestId,
          input,
        })),
      },
    }),
    service,
  );

  assert.equal(batch.exitCode, 1);
  assert.equal(batch.response.op, "query.batch");
  assert.equal(batch.response.requestId, "batch-one");
  assert.equal(batch.response.ok, false);
  assert.deepEqual(
    batchResults(batch.response),
    standalone.map(({ response }) => response),
  );
  assert.equal(standalone[2]?.response.ok, true);
  assert.deepEqual(layoutParses, { epic: 1, "phase-tasks": 1 });
});

test("query.batch returns each query's invalid-repository diagnostics", async (t) => {
  const root = await queryRepository();
  await rm(join(root, "spec.index"));
  t.after(async () => rm(root, { recursive: true, force: true }));

  const requests = [
    {
      op: "query.list",
      requestId: "batch-invalid-list",
      input: { kind: "task" },
    },
    {
      op: "query.next",
      requestId: "batch-invalid-next",
      input: {},
    },
  ] as const;
  const standalone = await Promise.all(
    requests.map((request) =>
      runWorkflowJsonProtocol(JSON.stringify({ version: 1, root, ...request })),
    ),
  );
  const batch = await runWorkflowJsonProtocol(
    JSON.stringify({
      version: 1,
      op: "query.batch",
      root,
      input: { queries: requests },
    }),
  );

  assert.equal(batch.exitCode, 1);
  assert.equal(batch.response.op, "query.batch");
  assert.deepEqual(
    batchResults(batch.response),
    standalone.map(({ response }) => response),
  );
});

test("query.batch with no items returns an empty success without repository reads", async (t) => {
  const root = await queryRepository();
  await rm(join(root, "spec.index"));
  t.after(async () => rm(root, { recursive: true, force: true }));

  const layoutParses: Record<string, number> = {};
  const service = createWorkflowApplicationService({
    workflowArtifactCodecObserver: {
      onLayoutParse: (kind) => {
        layoutParses[kind] = (layoutParses[kind] ?? 0) + 1;
      },
    },
  });
  const batch = await runWorkflowJsonProtocol(
    JSON.stringify({
      version: 1,
      op: "query.batch",
      root,
      input: { queries: [] },
    }),
    service,
  );

  assert.equal(batch.exitCode, 0);
  assert.deepEqual(batch.response, {
    version: 1,
    op: "query.batch",
    root,
    ok: true,
    data: { results: [] },
  });
  assert.deepEqual(layoutParses, {});
});

test("stdin list, show, and next share outcomes with legacy argv JSON", async (t) => {
  const root = await queryRepository();
  t.after(async () => rm(root, { recursive: true, force: true }));

  const cases = [
    {
      request: {
        version: 1,
        op: "query.list",
        root,
        requestId: "list-argv-json",
        input: { kind: "task" },
      },
      args: ["query", "list", "task", "--json"],
      command: "query list",
    },
    {
      request: {
        version: 1,
        op: "query.show",
        root,
        requestId: "show-argv-json",
        input: { reference: "@task.Demo.T1", why: true },
      },
      args: ["query", "show", "@task.Demo.T1", "--why", "--json"],
      command: "query show",
    },
    {
      request: {
        version: 1,
        op: "query.next",
        root,
        requestId: "next-argv-json",
        input: {},
      },
      args: ["query", "next", "--json"],
      command: "query next",
    },
  ] as const;

  for (const { request, args, command } of cases) {
    const protocol = await runWorkflowJsonProtocol(JSON.stringify(request));
    assert.equal(protocol.exitCode, 0);
    assert.ok(protocol.response.ok);
    assert.equal(protocol.response.requestId, request.requestId);

    const stdinCli = spawnSync(process.execPath, [cli, "--json"], {
      cwd: root,
      encoding: "utf8",
      input: JSON.stringify(request),
    });
    assert.equal(stdinCli.status, 0, `stdin ${request.op} exits successfully`);
    assert.deepEqual(JSON.parse(stdinCli.stdout), protocol.response);

    const argvCli = spawnSync(
      process.execPath,
      [cli, ...args, "--root", root],
      {
        cwd: root,
        encoding: "utf8",
      },
    );
    assert.equal(argvCli.status, 0, `argv ${request.op} exits successfully`);
    const argvResult = JSON.parse(argvCli.stdout) as Record<string, unknown>;
    assert.deepEqual(argvResult, {
      ok: true,
      command,
      root,
      ...("data" in protocol.response ? protocol.response.data : {}),
    });

    const encoded = encodeWorkflowResult(protocol.response);
    assert.deepEqual(
      Schema.decodeUnknownSync(WorkflowResultSchema)(JSON.parse(encoded)),
      protocol.response,
    );
  }
});

test("invalid repositories return diagnostics without partial query rows", async (t) => {
  const root = await queryRepository();
  await rm(join(root, "spec.index"));
  t.after(async () => rm(root, { recursive: true, force: true }));

  const requests = [
    {
      version: 1,
      op: "query.list",
      root,
      requestId: "invalid-list",
      input: { kind: "task" },
    },
    {
      version: 1,
      op: "query.show",
      root,
      requestId: "invalid-show",
      input: { reference: "@task.Demo.T1" },
    },
    {
      version: 1,
      op: "query.next",
      root,
      requestId: "invalid-next",
      input: {},
    },
  ] as const;

  for (const request of requests) {
    const outcome = await runWorkflowJsonProtocol(JSON.stringify(request));
    assert.equal(outcome.exitCode, 1);
    assert.equal(outcome.response.op, request.op);
    assert.equal(outcome.response.ok, false);
    assert.equal(outcome.response.requestId, request.requestId);
    assert.ok("data" in outcome.response);
    if ("data" in outcome.response) {
      assert.equal(
        outcome.response.data.diagnostics[0]?.code,
        "SPEC_INDEX_MISSING",
      );
      for (const key of ["tasks", "epics", "tree", "task", "phase", "epic"]) {
        assert.equal(
          key in outcome.response.data,
          false,
          `${request.op} omits ${key}`,
        );
      }
    }

    const stdinCli = spawnSync(process.execPath, [cli, "--json"], {
      cwd: root,
      encoding: "utf8",
      input: JSON.stringify(request),
    });
    assert.equal(
      stdinCli.status,
      1,
      `stdin ${request.op} exits with invalid repository`,
    );
    assert.deepEqual(JSON.parse(stdinCli.stdout), outcome.response);
  }
});

test("query stdin rejects inputs that do not match the operation schema", async (t) => {
  const root = await queryRepository();
  t.after(async () => rm(root, { recursive: true, force: true }));

  const outcome = await runWorkflowJsonProtocol(
    JSON.stringify({
      version: 1,
      op: "query.list",
      root,
      requestId: "bad-kind",
      input: { kind: "spec" },
    }),
  );

  assert.equal(outcome.exitCode, 2);
  assert.deepEqual(outcome.response, {
    version: 1,
    op: "query.list",
    root,
    requestId: "bad-kind",
    ok: false,
    error: {
      code: "INVALID_REQUEST",
      message: "Request does not match the query.list operation schema.",
    },
  });
});

test("query stdin rejects incompatible flags before invoking the service", async (t) => {
  const root = await queryRepository();
  t.after(async () => rm(root, { recursive: true, force: true }));

  const cases = [
    {
      op: "query.list",
      input: { kind: "epic", ready: true },
      message: "--ready and --blocked require task listing.",
    },
    {
      op: "query.list",
      input: { kind: "epic", blocked: true },
      message: "--ready and --blocked require task listing.",
    },
    {
      op: "query.list",
      input: { kind: "epic", phase: "P1" },
      message:
        "--phase, --assignee, --priority, and --label require task listing.",
    },
    {
      op: "query.list",
      input: { kind: "epic", assignee: "Ada" },
      message:
        "--phase, --assignee, --priority, and --label require task listing.",
    },
    {
      op: "query.list",
      input: { kind: "epic", priority: "high" },
      message:
        "--phase, --assignee, --priority, and --label require task listing.",
    },
    {
      op: "query.list",
      input: { kind: "epic", label: "bug" },
      message:
        "--phase, --assignee, --priority, and --label require task listing.",
    },
    {
      op: "query.list",
      input: { kind: "task", ready: true, blocked: true },
      message: "--ready and --blocked cannot be combined.",
    },
    {
      op: "query.show",
      input: { reference: "@task.Demo.T1", tree: true, why: true },
      message: "--tree and --why cannot be combined.",
    },
    {
      op: "query.show",
      input: { reference: "@epic.Demo", why: true },
      message: "--why requires a task reference.",
    },
    {
      op: "query.show",
      input: { reference: "@phase.Demo.P1", why: true },
      message: "--why requires a task reference.",
    },
  ] as const;

  let invocations = 0;
  const service: WorkflowApplicationService = {
    async execute(request) {
      invocations += 1;
      return workflowApplicationService.execute(request);
    },
  };

  for (const [index, { op, input, message }] of cases.entries()) {
    const requestId = `invalid-query-${index}`;
    const outcome = await runWorkflowJsonProtocol(
      JSON.stringify({ version: 1, op, root, requestId, input }),
      service,
    );
    assert.equal(outcome.exitCode, 2);
    assert.deepEqual(outcome.response, {
      version: 1,
      op,
      root,
      requestId,
      ok: false,
      error: { code: "INVALID_REQUEST", message },
    });
  }
  assert.equal(invocations, 0);
});

test("query result schemas reject malformed operation payloads", () => {
  const malformed = [
    {
      version: 1,
      op: "query.list",
      root: "/repo",
      ok: true,
      data: { tasks: [{ id: "T1" }] },
    },
    {
      version: 1,
      op: "query.show",
      root: "/repo",
      ok: true,
      data: { task: { id: "T1" } },
    },
    {
      version: 1,
      op: "query.next",
      root: "/repo",
      ok: true,
      data: { task: { id: "T1" } },
    },
  ];
  for (const result of malformed) {
    assert.ok(
      Result.isFailure(
        Schema.decodeUnknownResult(WorkflowResultSchema)(result),
      ),
      `${result.op} rejects an incomplete task projection`,
    );
  }
});
