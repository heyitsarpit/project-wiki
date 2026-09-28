import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { Result, Schema } from "effect";

import {
  runWorkflowJsonProtocol,
  WorkflowRequestSchema,
  WorkflowResultSchema,
  workflowApplicationService,
} from "../workflow-application.js";
import type {
  WorkflowApplicationService,
  WorkflowRequest,
} from "../workflow-application.js";
import { runWorkflowCli } from "../workflow-cli.js";

interface TestRepository {
  readonly root: string;
  readonly cleanup: () => Promise<void>;
}

async function makeRepository(prefix: string): Promise<TestRepository> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  await mkdir(join(root, "workflow", "plans"), { recursive: true });
  await mkdir(join(root, "workflow", "tasks"), { recursive: true });
  await mkdir(join(root, "specs"), { recursive: true });
  await writeFile(join(root, "spec.index"), "", "utf8");
  return { root, cleanup: () => rm(root, { recursive: true, force: true }) };
}

async function addDemoPhase(root: string): Promise<void> {
  await mkdir(join(root, "workflow", "tasks", "Demo"), { recursive: true });
  await writeFile(
    join(root, "workflow", "tasks", "Demo", "epic.task"),
    "epic Demo\n    title Demo\n    status active\n",
    "utf8",
  );
  await writeFile(
    join(root, "workflow", "tasks", "Demo", "P1.task"),
    "phase P1\n    title First phase\n\n    tasks\n",
    "utf8",
  );
}

async function captureArgv(
  args: readonly string[],
  applicationService: WorkflowApplicationService,
): Promise<{
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}> {
  let stdout = "";
  let stderr = "";
  const originalStdoutWrite = process.stdout.write.bind(process.stdout);
  const originalStderrWrite = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout +=
      typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr +=
      typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    return true;
  }) as typeof process.stderr.write;
  try {
    const status = await runWorkflowCli(args, { applicationService });
    return { status, stdout, stderr };
  } finally {
    process.stdout.write = originalStdoutWrite;
    process.stderr.write = originalStderrWrite;
  }
}

test("write-create requests and operation results are admitted by their schemas", async (t) => {
  const cases = [
    {
      name: "plan",
      op: "write.create.plan",
      input: {
        id: "ProtocolPlan",
        source:
          "plan ProtocolPlan\n    title Protocol plan\n    goal\n        Preserve the schema contract.\n",
      },
      argv: (root: string) => [
        "write",
        "create",
        "plan",
        "--id",
        "ProtocolPlan",
        "--set",
        "title=Protocol plan",
        "--file",
        `goal=${root}/goal.txt`,
        "--root",
        root,
      ],
      setup: async (root: string) =>
        writeFile(
          join(root, "goal.txt"),
          "Preserve the schema contract.\n",
          "utf8",
        ),
    },
    {
      name: "epic",
      op: "write.create.epic",
      input: {
        id: "ProtocolEpic",
        source:
          "epic ProtocolEpic\n    title Protocol epic\n    status active\n",
      },
      argv: (root: string) => [
        "write",
        "create",
        "epic",
        "--id",
        "ProtocolEpic",
        "--set",
        "title=Protocol epic",
        "--set",
        "status=active",
        "--root",
        root,
      ],
      setup: async (_root: string) => undefined,
    },
    {
      name: "phase",
      op: "write.create.phase",
      input: { epicId: "Demo", id: "P2", title: "Protocol phase" },
      argv: (root: string) => [
        "write",
        "create",
        "phase",
        "--epic",
        "Demo",
        "--id",
        "P2",
        "--set",
        "title=Protocol phase",
        "--root",
        root,
      ],
      setup: addDemoPhase,
    },
    {
      name: "task",
      op: "write.create.task",
      input: {
        epicId: "Demo",
        phaseId: "P1",
        id: "T1",
        fields: { title: "Protocol task", status: "open", priority: "high" },
        files: {},
      },
      argv: (root: string) => [
        "write",
        "create",
        "task",
        "--epic",
        "Demo",
        "--phase",
        "P1",
        "--id",
        "T1",
        "--set",
        "title=Protocol task",
        "--set",
        "status=open",
        "--set",
        "priority=high",
        "--root",
        root,
      ],
      setup: addDemoPhase,
    },
    {
      name: "spec",
      op: "write.create.spec",
      input: {
        id: "ProtocolSpec",
        path: "specs/ProtocolSpec.spec",
        source:
          "spec ProtocolSpec\nstatus proposed\nbasis protocol parity\nlocation src/workflow.ts\n",
      },
      argv: (root: string) => [
        "write",
        "create",
        "spec",
        "--id",
        "ProtocolSpec",
        "--path",
        "specs/ProtocolSpec.spec",
        "--set",
        "status=proposed",
        "--set",
        "basis=protocol parity",
        "--set",
        "location=src/workflow.ts",
        "--root",
        root,
      ],
      setup: async (_root: string) => undefined,
    },
  ] as const;

  for (const route of cases) {
    await t.test(route.name, async (routeTest) => {
      const argvRepository = await makeRepository(
        `workflow-create-argv-${route.name}-`,
      );
      const protocolRepository = await makeRepository(
        `workflow-create-json-${route.name}-`,
      );
      routeTest.after(argvRepository.cleanup);
      routeTest.after(protocolRepository.cleanup);
      await route.setup(argvRepository.root);
      await route.setup(protocolRepository.root);
      const calls: unknown[] = [];
      const service: WorkflowApplicationService = {
        async execute<Request extends WorkflowRequest>(request: Request) {
          calls.push(request);
          return workflowApplicationService.execute(request);
        },
      };

      const argv = await captureArgv(
        [...route.argv(argvRepository.root), "--json"],
        service,
      );
      assert.equal(argv.status, 0, "legacy argv create succeeds");
      assert.equal(argv.stderr, "");
      assert.equal(
        calls.length,
        1,
        "argv invokes the shared typed service once",
      );
      const argvRequest = calls[0] as Record<string, unknown>;
      assert.equal(argvRequest.op, route.op);
      assert.deepEqual(argvRequest.input, route.input);
      assert.equal(
        Result.isSuccess(
          Schema.decodeUnknownResult(WorkflowRequestSchema)(argvRequest),
        ),
        true,
        "argv creates a schema-admitted operation request",
      );

      const protocolRequest = {
        ...argvRequest,
        root: protocolRepository.root,
        requestId: `request-${route.name}`,
      };
      assert.equal(
        Result.isSuccess(
          Schema.decodeUnknownResult(WorkflowRequestSchema)(protocolRequest),
        ),
        true,
      );
      const protocol = await runWorkflowJsonProtocol(
        JSON.stringify(protocolRequest),
        service,
      );
      assert.equal(protocol.exitCode, 0);
      assert.equal(protocol.response.op, route.op);
      assert.equal(protocol.response.requestId, `request-${route.name}`);
      assert.equal(
        Result.isSuccess(
          Schema.decodeUnknownResult(WorkflowResultSchema)(protocol.response),
        ),
        true,
        "operation-specific result is schema-admitted",
      );
      const response = protocol.response as unknown as Record<string, unknown>;
      assert.equal(typeof response.data, "object");
      const data = response.data as Record<string, unknown>;
      assert.equal("id" in data, true);
      assert.equal("path" in data, true);
      assert.deepEqual(data.cleanupWarnings, []);
      const legacy = JSON.parse(argv.stdout) as Record<string, unknown>;
      assert.equal(legacy.ok, true);
      assert.equal(legacy.id, data.id);
      assert.equal(legacy.path, data.path);
      assert.equal(calls.length, 2);
      assert.deepEqual(
        {
          ...(calls[1] as Record<string, unknown>),
          root: argvRepository.root,
          requestId: undefined,
        },
        { ...argvRequest, requestId: undefined },
        "protocol and argv send the same operation payload to the service",
      );
      assert.match(argv.stdout, /"command":"write create /);
    });
  }
});

test("malformed create requests fail before service execution", async (t) => {
  const repository = await makeRepository("workflow-create-invalid-request-");
  t.after(repository.cleanup);
  let called = false;
  const service: WorkflowApplicationService = {
    async execute(request) {
      called = true;
      return workflowApplicationService.execute(request);
    },
  };
  const malformedRequests = [
    {
      version: 1,
      op: "write.create.task",
      root: repository.root,
      input: { epicId: "Demo", phaseId: "P1", fields: { priority: "max" } },
    },
    {
      version: 1,
      op: "write.create.spec",
      root: repository.root,
      requestId: "unsafe-path",
      input: {
        id: "UnsafeSpec",
        path: "../escape.spec",
        source:
          "spec UnsafeSpec\nstatus proposed\nbasis unsafe path\nlocation src/unsafe.ts\n",
      },
    },
  ];
  for (const request of malformedRequests) {
    const outcome = await runWorkflowJsonProtocol(
      JSON.stringify(request),
      service,
    );
    assert.equal(outcome.exitCode, 2);
    assert.equal(outcome.response.op, request.op);
  }
  assert.equal(called, false);
});

test("create source identity mismatches return structured refusals without writes or stderr", async (t) => {
  const cases = [
    {
      op: "write.create.plan",
      requestId: "plan-id-mismatch",
      input: {
        id: "RequestedPlan",
        source:
          "plan ActualPlan\n    title Actual plan\n    goal\n        Preserve identity.\n",
      },
      target: "workflow/plans/RequestedPlan.plan",
      diagnostic: {
        code: "CREATE_ID_MISMATCH",
        filePath: "workflow/plans/RequestedPlan.plan",
        line: 1,
        message:
          "Source plan ID ActualPlan does not match request ID RequestedPlan.",
        start: 0,
        end: 15,
      },
    },
    {
      op: "write.create.epic",
      requestId: "epic-id-mismatch",
      input: {
        id: "RequestedEpic",
        source: "epic ActualEpic\n    title Actual epic\n    status active\n",
      },
      target: "workflow/tasks/RequestedEpic/epic.task",
      diagnostic: {
        code: "EPIC_ID_PATH_MISMATCH",
        filePath: "workflow/tasks/RequestedEpic/epic.task",
        line: 1,
        message:
          "Epic ID ActualEpic does not match its directory ID RequestedEpic.",
        start: 0,
        end: 15,
      },
    },
    {
      op: "write.create.spec",
      requestId: "spec-id-mismatch",
      input: {
        id: "RequestedSpec",
        path: "specs/RequestedSpec.spec",
        source:
          "spec ActualSpec\nstatus proposed\nbasis identity parity\nlocation src/workflow.ts\n",
      },
      target: "specs/RequestedSpec.spec",
      diagnostic: {
        code: "CREATE_ID_MISMATCH",
        filePath: "specs/RequestedSpec.spec",
        line: 1,
        message:
          "Source Spec ID ActualSpec does not match request ID RequestedSpec.",
        start: 0,
        end: 15,
      },
    },
  ] as const;

  for (const route of cases) {
    await t.test(route.op, async (routeTest) => {
      const repository = await makeRepository(
        `workflow-create-identity-${route.op.split(".").at(-1)}-`,
      );
      routeTest.after(repository.cleanup);
      let stderr = "";
      const originalStderrWrite = process.stderr.write.bind(process.stderr);
      process.stderr.write = ((chunk: string | Uint8Array) => {
        stderr +=
          typeof chunk === "string"
            ? chunk
            : Buffer.from(chunk).toString("utf8");
        return true;
      }) as typeof process.stderr.write;
      let outcome;
      try {
        outcome = await runWorkflowJsonProtocol(
          JSON.stringify({
            version: 1,
            op: route.op,
            root: repository.root,
            requestId: route.requestId,
            input: route.input,
          }),
        );
      } finally {
        process.stderr.write = originalStderrWrite;
      }

      assert.equal(outcome.exitCode, 1);
      assert.equal(stderr, "");
      assert.equal(outcome.response.requestId, route.requestId);
      assert.equal(outcome.response.ok, false);
      assert.equal(
        Result.isSuccess(
          Schema.decodeUnknownResult(WorkflowResultSchema)(outcome.response),
        ),
        true,
      );
      assert.deepEqual(
        (
          outcome.response as unknown as {
            error: { code: string; diagnostics: readonly unknown[] };
          }
        ).error,
        {
          code: "WRITE_REFUSED",
          message: "Workflow artifact creation was refused.",
          diagnostics: [route.diagnostic],
        },
      );
      await assert.rejects(
        readFile(join(repository.root, route.target), "utf8"),
        {
          code: "ENOENT",
        },
      );
      assert.equal(
        await readFile(join(repository.root, "spec.index"), "utf8"),
        "",
      );
    });
  }
});

test("create refusal preserves the repository without writing a partial artifact", async (t) => {
  const repository = await mkdtemp(
    join(tmpdir(), "workflow-create-refusal-protocol-"),
  );
  await mkdir(join(repository, "workflow", "plans"), { recursive: true });
  await mkdir(join(repository, "workflow", "tasks"), { recursive: true });
  await writeFile(join(repository, "keep.txt"), "keep this file\n", "utf8");
  t.after(async () => rm(repository, { recursive: true, force: true }));

  const outcome = await runWorkflowJsonProtocol(
    JSON.stringify({
      version: 1,
      op: "write.create.plan",
      root: repository,
      requestId: "refused-plan",
      input: {
        id: "RefusedPlan",
        source:
          "plan RefusedPlan\n    title Refused plan\n    goal\n        Do not write.\n",
      },
    }),
  );
  assert.equal(outcome.exitCode, 1);
  assert.equal(outcome.response.op, "write.create.plan");
  assert.equal(outcome.response.requestId, "refused-plan");
  assert.equal(outcome.response.ok, false);
  assert.equal(
    Result.isSuccess(
      Schema.decodeUnknownResult(WorkflowResultSchema)(outcome.response),
    ),
    true,
    "refusal result matches the operation-specific schema",
  );
  assert.equal(
    (outcome.response as unknown as { error: { code: string } }).error.code,
    "WRITE_REFUSED",
  );
  assert.equal(
    await readFile(join(repository, "keep.txt"), "utf8"),
    "keep this file\n",
  );
  await assert.rejects(
    readFile(join(repository, "workflow/plans/RefusedPlan.plan"), "utf8"),
  );
});
