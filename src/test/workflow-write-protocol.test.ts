import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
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
  WorkflowResultForRequest,
} from "../workflow-application.js";
import { runWorkflowCli } from "../workflow-cli.js";
import { CLI_TITLE, cmd } from "../workflow-cli/program.js";

const root = "/tmp/workflow-write-protocol-repository";

async function makeRepository(t: test.TestContext): Promise<string> {
  const repository = await mkdtemp(join(tmpdir(), "workflow-write-protocol-"));
  t.after(() => rm(repository, { recursive: true, force: true }));
  await mkdir(join(repository, "workflow", "plans"), { recursive: true });
  await mkdir(join(repository, "workflow", "tasks", "Demo"), {
    recursive: true,
  });
  await mkdir(join(repository, "specs"), { recursive: true });
  await writeFile(
    join(repository, "workflow", "plans", "Roadmap.plan"),
    "plan Roadmap\n    title Roadmap\n    goal\n        Shared routes.\n" +
      "    outcomes\n        O1 A checked outcome\n" +
      "    decisions\n        D1 A checked decision\n",
    "utf8",
  );
  await writeFile(
    join(repository, "workflow", "tasks", "Demo", "epic.task"),
    "epic Demo\n    title Demo epic\n    status active\n",
    "utf8",
  );
  await writeFile(
    join(repository, "workflow", "tasks", "Demo", "P1.task"),
    "phase P1\n    title First phase\n    tasks\n" +
      "        T1\n            title First task\n" +
      "            status open\n            priority high\n",
    "utf8",
  );
  await writeFile(
    join(repository, "specs", "Design.spec"),
    "spec Design\nstatus proposed\nbasis Protocol fixture\nlocation tests\n",
    "utf8",
  );
  await writeFile(
    join(repository, "workflow/spec.index"),
    "specs/Design.spec\n",
    "utf8",
  );
  return repository;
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

function recordingService(): {
  readonly calls: WorkflowRequest[];
  readonly service: WorkflowApplicationService;
} {
  const calls: WorkflowRequest[] = [];
  const service: WorkflowApplicationService = {
    async execute<Request extends WorkflowRequest>(
      request: Request,
    ): Promise<WorkflowResultForRequest<Request>> {
      calls.push(request);
      return workflowApplicationService.execute(request);
    },
  };
  return { calls, service };
}

const validRequests = [
  {
    version: 1,
    op: "write.edit.plan",
    root,
    input: { planId: "Roadmap", fields: { title: "Updated roadmap" } },
  },
  {
    version: 1,
    op: "write.edit.epic",
    root,
    input: { epicId: "Demo", fields: { status: "active" } },
  },
  {
    version: 1,
    op: "write.edit.phase",
    root,
    input: { epicId: "Demo", phaseId: "P1", fields: { title: "First" } },
  },
  {
    version: 1,
    op: "write.edit.task",
    root,
    input: {
      epicId: "Demo",
      taskId: "T1",
      fields: { title: "Updated task", defer_until: "2026-10-01" },
    },
  },
  {
    version: 1,
    op: "write.edit.spec",
    root,
    input: {
      specId: "Design",
      fields: { status: "accepted", derives_from: ["@plan.Roadmap.D1"] },
    },
  },
  {
    version: 1,
    op: "write.link",
    root,
    input: {
      operation: "add",
      kind: "derives-from",
      source: { kind: "task", epicId: "Demo", taskId: "T1" },
      target: { kind: "plan", planId: "Roadmap", objectId: "D1" },
    },
  },
] as const;

test("edit and link requests are admitted by the inferred schema union", () => {
  for (const request of validRequests) {
    const decoded = Schema.decodeUnknownResult(WorkflowRequestSchema)(request);
    assert.equal(
      Result.isSuccess(decoded),
      true,
      `${request.op} is admitted by the shared request schema`,
    );
  }
});

test("edit and link results are admitted by the inferred result union", () => {
  const editResult: unknown = {
    version: 1,
    op: "write.edit.task",
    root,
    ok: true,
    data: {
      path: "workflow/tasks/Demo/P1.task",
      written: true,
      cleanupWarnings: [],
    },
  };
  const linkResult: unknown = {
    version: 1,
    op: "write.link",
    root,
    requestId: "link-refused",
    ok: false,
    error: { code: "WRITE_REFUSED", message: "The link is not valid." },
  };

  for (const response of [editResult, linkResult]) {
    const decoded = Schema.decodeUnknownResult(WorkflowResultSchema)(response);
    assert.equal(Result.isSuccess(decoded), true);
  }
});

test("JSON and argv dispatch all edit and link routes through the shared service", async (t) => {
  const routes = [
    {
      request: {
        op: "write.edit.plan",
        input: { planId: "Roadmap", fields: { title: "Updated roadmap" } },
      },
      argv: (repository: string) => [
        "edit",
        "@plan.Roadmap",
        "--set",
        "title=Updated roadmap",
        "--root",
        repository,
        "--json",
      ],
      verify: async (repository: string) => {
        assert.match(
          await readFile(
            join(repository, "workflow", "plans", "Roadmap.plan"),
            "utf8",
          ),
          /Updated roadmap/,
        );
      },
    },
    {
      request: {
        op: "write.edit.epic",
        input: { epicId: "Demo", fields: { title: "Updated epic" } },
      },
      argv: (repository: string) => [
        "edit",
        "@epic.Demo",
        "--set",
        "title=Updated epic",
        "--root",
        repository,
        "--json",
      ],
      verify: async (repository: string) => {
        assert.match(
          await readFile(
            join(repository, "workflow", "tasks", "Demo", "epic.task"),
            "utf8",
          ),
          /Updated epic/,
        );
      },
    },
    {
      request: {
        op: "write.edit.phase",
        input: {
          epicId: "Demo",
          phaseId: "P1",
          fields: { title: "Updated phase" },
        },
      },
      argv: (repository: string) => [
        "edit",
        "@phase.Demo.P1",
        "--set",
        "title=Updated phase",
        "--root",
        repository,
        "--json",
      ],
      verify: async (repository: string) => {
        assert.match(
          await readFile(
            join(repository, "workflow", "tasks", "Demo", "P1.task"),
            "utf8",
          ),
          /Updated phase/,
        );
      },
    },
    {
      request: {
        op: "write.edit.task",
        input: {
          epicId: "Demo",
          taskId: "T1",
          fields: { title: "Updated task", defer_until: "2026-10-01" },
        },
      },
      argv: (repository: string) => [
        "edit",
        "@task.Demo.T1",
        "--set",
        "title=Updated task",
        "--set",
        "defer_until=2026-10-01",
        "--root",
        repository,
        "--json",
      ],
      verify: async (repository: string) => {
        assert.match(
          await readFile(
            join(repository, "workflow", "tasks", "Demo", "P1.task"),
            "utf8",
          ),
          /Updated task/,
        );
      },
    },
    {
      request: {
        op: "write.edit.spec",
        input: { specId: "Design", fields: { basis: "Updated basis" } },
      },
      argv: (repository: string) => [
        "edit",
        "@spec.Design",
        "--set",
        "basis=Updated basis",
        "--root",
        repository,
        "--json",
      ],
      verify: async (repository: string) => {
        assert.match(
          await readFile(join(repository, "specs", "Design.spec"), "utf8"),
          /basis Updated basis/,
        );
      },
    },
    {
      request: {
        op: "write.link",
        input: {
          operation: "add",
          kind: "derives-from",
          source: { kind: "task", epicId: "Demo", taskId: "T1" },
          target: { kind: "plan", planId: "Roadmap", objectId: "D1" },
        },
      },
      argv: (repository: string) => [
        "link",
        "@task.Demo.T1",
        "@plan.Roadmap.D1",
        "--type",
        "derives-from",
        "--root",
        repository,
        "--json",
      ],
      verify: async (repository: string) => {
        assert.match(
          await readFile(
            join(repository, "workflow", "tasks", "Demo", "P1.task"),
            "utf8",
          ),
          /@plan\.Roadmap\.D1/,
        );
      },
    },
  ] as const;

  for (const route of routes) {
    await t.test(route.request.op, async (routeTest) => {
      const jsonRoot = await makeRepository(routeTest);
      const argvRoot = await makeRepository(routeTest);
      const requestId = `${route.request.op}-request`;
      const jsonRecorder = recordingService();
      const jsonOutcome = await runWorkflowJsonProtocol(
        JSON.stringify({
          version: 1,
          ...route.request,
          root: jsonRoot,
          requestId,
        }),
        jsonRecorder.service,
      );

      assert.equal(
        jsonOutcome.exitCode,
        0,
        JSON.stringify(jsonOutcome.response),
      );
      assert.equal(jsonOutcome.response.ok, true);
      assert.equal(jsonOutcome.response.root, jsonRoot);
      assert.equal(jsonOutcome.response.requestId, requestId);
      assert.equal(jsonRecorder.calls.length, 1);
      await route.verify(jsonRoot);

      const argvRecorder = recordingService();
      const argvOutcome = await captureArgv(
        route.argv(argvRoot),
        argvRecorder.service,
      );
      assert.equal(argvOutcome.status, 0, argvOutcome.stderr);
      assert.equal(argvOutcome.stderr, "");
      assert.equal(argvRecorder.calls.length, 1);
      const argvRequest = argvRecorder.calls[0];
      const jsonRequest = jsonRecorder.calls[0];
      assert.ok(argvRequest && jsonRequest);
      const transportFields = ({
        root: _root,
        requestId: _requestId,
        ...request
      }: WorkflowRequest) => request;
      assert.deepEqual(
        transportFields(argvRequest),
        transportFields(jsonRequest),
      );
      assert.equal(argvRequest.root, argvRoot);
      await route.verify(argvRoot);

      const argvJson = JSON.parse(argvOutcome.stdout) as Record<
        string,
        unknown
      >;
      assert.equal(argvJson.ok, true);
      assert.equal(argvJson.root, argvRoot);
      if (route.request.op.startsWith("write.edit.")) {
        assert.equal(argvJson.command, "edit");
        assert.equal("version" in argvJson, false);
      }
    });
  }
});

test("JSON Plan creation preserves V verification objects addressable by refs", async (t) => {
  const repository = await makeRepository(t);
  const source =
    "plan Verify\n" +
    "    title Verification plan\n" +
    "    goal\n" +
    "        Verify objects can be referenced.\n" +
    "    verification\n" +
    "        V1 Check the resulting Plan.\n";
  const created = await runWorkflowJsonProtocol(
    JSON.stringify({
      version: 1,
      op: "write.create.plan",
      root: repository,
      input: { id: "Verify", source },
    }),
  );

  assert.equal(created.exitCode, 0, JSON.stringify(created.response));
  assert.equal(created.response.ok, true);
  assert.match(
    await readFile(
      join(repository, "workflow", "plans", "Verify.plan"),
      "utf8",
    ),
    /verification\n    V1  Check the resulting Plan\./,
  );

  await writeFile(
    join(repository, "specs", "Design.spec"),
    "spec Design\nstatus proposed\nbasis Protocol fixture\n" +
      "location tests\nderives_from [@plan.Verify.V1]\n",
    "utf8",
  );
  const references = await runWorkflowJsonProtocol(
    JSON.stringify({
      version: 1,
      op: "query.references",
      root: repository,
      input: { reference: "@spec.Design" },
    }),
  );

  assert.equal(references.exitCode, 0, JSON.stringify(references.response));
  assert.equal(references.response.op, "query.references");
  assert.equal(references.response.ok, true);
  if (references.response.op !== "query.references" || !references.response.ok)
    throw new Error("Expected a successful references query.");
  assert.deepEqual(
    references.response.data.outgoing.map(({ target }) => target),
    ["@plan.Verify.V1"],
  );
  const argvReferences = await captureArgv(
    ["refs", "@spec.Design", "--root", repository, "--json"],
    workflowApplicationService,
  );
  assert.equal(argvReferences.status, 0, argvReferences.stderr);
  assert.equal(argvReferences.stderr, "");
  const argvData = JSON.parse(argvReferences.stdout) as {
    readonly outgoing: readonly { readonly target: string }[];
  };
  assert.deepEqual(argvData.outgoing, references.response.data.outgoing);
});

test("write application failures retain WRITE_FAILED and protocol metadata", async () => {
  const requestId = "write-failure-request";
  const service: WorkflowApplicationService = {
    async execute() {
      throw new Error("injected write service failure");
    },
  };
  const outcome = await runWorkflowJsonProtocol(
    JSON.stringify({
      version: 1,
      op: "write.edit.task",
      root,
      requestId,
      input: { epicId: "Demo", taskId: "T1", fields: { title: "Changed" } },
    }),
    service,
  );

  assert.equal(outcome.exitCode, 1);
  assert.equal(outcome.response.op, "write.edit.task");
  assert.equal(outcome.response.root, root);
  assert.equal(outcome.response.requestId, requestId);
  assert.ok("error" in outcome.response);
  if ("error" in outcome.response) {
    assert.equal(outcome.response.error.code, "WRITE_FAILED");
  }
});

test("root help lists supported commands", async () => {
  const result = await captureArgv(["--help"], workflowApplicationService);

  assert.equal(result.status, 0);
  assert.match(result.stdout, new RegExp(`^${CLI_TITLE}$`, "m"));
  assert.ok(
    result.stdout
      .split("\n")
      .includes(`Usage: ${cmd("COMMAND [ARGS] [OPTIONS]")}`),
  );
  assert.match(result.stdout, /^Start$/m);
  assert.match(result.stdout, /^Find and inspect$/m);
  assert.match(result.stdout, /^  create task\s+Create a task in a phase\.$/m);
  assert.match(result.stdout, /^    --epic EPIC_ID\s+Required owning Epic\.$/m);
  assert.match(
    result.stdout,
    /^    --phase PHASE_ID\s+Required owning phase\.$/m,
  );
  assert.match(
    result.stdout,
    /^  edit REF\s+Edit supported artifact fields\.$/m,
  );
  assert.match(result.stdout, /^  link SOURCE TARGET\s+Add a relationship\.$/m);
  assert.match(result.stdout, /^    --type TYPE\s+Required\.$/m);
  assert.match(
    result.stdout,
    /^ {36}Relationship types: parent\|blocked-by\|$/m,
  );
  assert.match(result.stdout, /^ {36}derives-from\|satisfies\|spec-trace\.$/m);
  assert.match(
    result.stdout,
    /^  unlink SOURCE TARGET\s+Remove a relationship\.$/m,
  );
  assert.equal(result.stderr, "");
});

test("malformed edit and link requests preserve metadata and stop before dispatch", async () => {
  const invalid = [
    {
      version: 1,
      op: "write.edit.task",
      root,
      requestId: "invalid-edit",
      input: {
        epicId: "Demo",
        taskId: "T1",
        fields: { priority: 5 },
      },
    },
    {
      version: 1,
      op: "write.link",
      root,
      requestId: "invalid-link",
      input: {
        operation: "add",
        kind: "custom",
        source: { kind: "task", epicId: "Demo", taskId: "T1" },
        target: { kind: "plan", planId: "Roadmap", objectId: "D1" },
      },
    },
  ] as const;

  let calls = 0;
  const service: WorkflowApplicationService = {
    async execute(request) {
      calls += 1;
      return workflowApplicationService.execute(request);
    },
  };

  for (const request of invalid) {
    const outcome = await runWorkflowJsonProtocol(
      JSON.stringify(request),
      service,
    );
    assert.equal(outcome.exitCode, 2);
    assert.deepEqual(outcome.response, {
      version: 1,
      op: request.op,
      root,
      requestId: request.requestId,
      ok: false,
      error: {
        code: "INVALID_REQUEST",
        message: `Request does not match the ${request.op} operation schema.`,
      },
    });
  }

  assert.equal(calls, 0);
});
