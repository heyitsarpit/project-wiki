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
