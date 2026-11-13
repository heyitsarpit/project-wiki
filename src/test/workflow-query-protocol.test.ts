import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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

async function specQueryRepository(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "workflow-spec-query-"));
  const fixture = JSON.parse(
    await readFile(
      new URL(
        "../../test/fixtures/cli/input/query-spec-references.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ) as { files: Record<string, string> };
  for (const [path, source] of Object.entries(fixture.files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), source);
  }
  return root;
}

test("versioned Spec list, show, and references preserve argv and stdin dispatch parity", async (t) => {
  const root = await specQueryRepository();
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [op, input, args] of [
    ["query.list", { kind: "spec" }, ["list", "spec"]],
    ["query.show", { reference: "@spec.Alpha" }, ["show", "@spec.Alpha"]],
    ["query.references", { reference: "@spec.Alpha" }, ["refs", "@spec.Alpha"]],
  ] as const) {
    const request = { version: 1, op, root, requestId: op, input };
    const outcome = await runWorkflowJsonProtocol(JSON.stringify(request));
    assert.equal(outcome.exitCode, 0, op);
    assert.equal(outcome.response.op, op);
    assert.equal(outcome.response.requestId, op);
    assert.equal(outcome.response.root, root);
    assert.equal(outcome.response.ok, true);
    assert.ok("data" in outcome.response);
    const argv = spawnSync(
      process.execPath,
      [cli, ...args, "--root", root, "--json"],
      { cwd: root, encoding: "utf8" },
    );
    assert.equal(argv.status, 0, argv.stderr);
    assert.equal(argv.stderr, "");
    const json = JSON.parse(argv.stdout) as Record<string, unknown>;
    delete json.ok;
    delete json.command;
    delete json.root;
    assert.deepEqual(json, outcome.response.data);
    const stdin = spawnSync(process.execPath, [cli, "--json"], {
      input: JSON.stringify(request),
      encoding: "utf8",
    });
    assert.equal(stdin.status, 0, stdin.stderr);
    assert.equal(stdin.stderr, "");
    assert.deepEqual(JSON.parse(stdin.stdout), outcome.response);
  }
});

test("Spec queries refuse duplicate IDs and cross-Spec links before returning any partial results", async (t) => {
  const root = await specQueryRepository();
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "wiki/specs/z/Shared.spec");
  const source = await readFile(path, "utf8");
  for (const [invalid, code] of [
    [source.replace("spec AlphaBeta", "spec Alpha"), "DUPLICATE_SPEC_ID"],
    [
      source.replace(
        "        must Keep local references local.\n",
        "        must Keep local references local.\n        supersedes [@spec.Alpha.R1]\n",
      ),
      "REFERENCE_SCOPE",
    ],
  ]) {
    await writeFile(path, invalid!);
    for (const [op, input] of [
      ["query.list", { kind: "spec" }],
      ["query.show", { reference: "@spec.Alpha" }],
      ["query.references", { reference: "@spec.Alpha" }],
    ] as const) {
      const outcome = await runWorkflowJsonProtocol(
        JSON.stringify({ version: 1, op, root, input }),
      );
      assert.equal(outcome.exitCode, 1, `${op}: ${code}`);
      assert.equal(outcome.response.ok, false);
      assert.ok("data" in outcome.response);
      assert.deepEqual(Object.keys(outcome.response.data), ["diagnostics"]);
      const data = outcome.response.data as {
        diagnostics: readonly { code: string }[];
      };
      assert.ok(
        data.diagnostics.some((diagnostic) => diagnostic.code === code),
      );
    }
  }
});

test("Spec queries reject unsupported options and references before dispatch", async () => {
  let calls = 0;
  const service: WorkflowApplicationService = {
    async execute() {
      calls += 1;
      throw new Error("Invalid Spec query dispatched.");
    },
  };
  for (const [op, input] of [
    ["query.list", { kind: "spec", text: "filter" }],
    ["query.show", { reference: "@spec.Alpha", tree: true }],
    ["query.show", { reference: "@spec.Alpha", why: true }],
    ["query.references", { reference: "@spec.Alpha.R1" }],
    ["query.references", { reference: "@task.Demo.T1" }],
  ] as const) {
    const outcome = await runWorkflowJsonProtocol(
      JSON.stringify({ version: 1, op, root: "/unused", input }),
      service,
    );
    assert.equal(outcome.exitCode, 2, op);
  }
  assert.equal(calls, 0);
});

test("empty Spec lists and unresolved whole Spec references have stable results", async (t) => {
  const root = await queryRepository();
  t.after(() => rm(root, { recursive: true, force: true }));
  const listed = await runWorkflowJsonProtocol(
    JSON.stringify({
      version: 1,
      op: "query.list",
      root,
      input: { kind: "spec" },
    }),
  );
  assert.equal(listed.exitCode, 0);
  assert.ok("data" in listed.response);
  assert.deepEqual(listed.response.data, { specs: [] });
  for (const op of ["query.show", "query.references"]) {
    const outcome = await runWorkflowJsonProtocol(
      JSON.stringify({
        version: 1,
        op,
        root,
        input: { reference: "@spec.Missing" },
      }),
    );
    assert.equal(outcome.exitCode, 1);
    assert.ok("error" in outcome.response);
    assert.deepEqual(outcome.response.error, {
      code: "QUERY_NOT_FOUND",
      message: "Spec reference @spec.Missing does not resolve.",
    });
  }
});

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
  await mkdir(join(root, "wiki", "tasks", "Demo"), { recursive: true });
  await writeFile(
    join(root, "wiki", "tasks", "Demo", "epic.task"),
    "epic Demo\n    title Demo workflow\n    status active\n    blocked_by []\n",
    "utf8",
  );
  await writeFile(
    join(root, "wiki", "tasks", "Demo", "P1.task"),
    "phase P1\n    title First phase\n    tasks\n        T1\n            title First task\n            status open\n            priority high\n",
    "utf8",
  );
  return root;
}

/** Make the repository invalid with a dangling Task reference. */
async function breakRepository(root: string): Promise<void> {
  await writeFile(
    join(root, "wiki", "tasks", "Demo", "P1.task"),
    "phase P1\n    title First phase\n    tasks\n        T1\n            title First task\n            status open\n            priority high\n            blocked_by [@task.Missing.T9]\n",
    "utf8",
  );
}

async function unorderedTaskQueryRepository(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "workflow-query-order-"));
  const directory = join(root, "wiki", "tasks", "Demo");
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
          filePath: "wiki/tasks/Demo/P1.task",
          title: "First task",
          status: "open",
          priority: "high",
          labels: [],
          comments: [],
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
    join(root, "wiki", "tasks", "Demo", "P2.task"),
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
  await breakRepository(root);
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
  await breakRepository(root);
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
      args: ["list", "task", "--json"],
      command: "list",
    },
    {
      request: {
        version: 1,
        op: "query.show",
        root,
        requestId: "show-argv-json",
        input: { reference: "@task.Demo.T1", why: true },
      },
      args: ["show", "@task.Demo.T1", "--why", "--json"],
      command: "show",
    },
    {
      request: {
        version: 1,
        op: "query.next",
        root,
        requestId: "next-argv-json",
        input: {},
      },
      args: ["next", "--json"],
      command: "next",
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
  await breakRepository(root);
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
        "UNRESOLVED_TASK_REFERENCE",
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
      input: { kind: "plan" },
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
