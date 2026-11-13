import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { Console, Effect } from "effect";
import { Command, CliConfig } from "effect/unstable/cli";

import type {
  WorkflowLinkApplicationService,
  WorkflowLinkRequest,
  WorkflowLinkResult,
} from "../workflow-link-application.js";
import { makeWriteLinkCommands } from "../workflow-cli/commands/write-link.js";
import { workflow } from "../workflow-cli/context.js";
import { cmd } from "../workflow-cli/program.js";
import type { CliExecutionState } from "../workflow-cli/context.js";

const silentCliConsole: Console.Console = Object.assign(
  Object.create(console),
  { log: () => undefined, error: () => undefined },
);

function successfulResult(request: WorkflowLinkRequest): WorkflowLinkResult {
  return {
    version: 1,
    op: "write.link",
    root: request.root,
    ...(request.requestId === undefined
      ? {}
      : { requestId: request.requestId }),
    ok: true,
    data: {
      operation: request.input.operation,
      kind: request.input.kind,
      source: request.input.source,
      target: request.input.target,
      path: "workflow/tasks/Demo/P1.task",
      written: true,
      cleanupWarnings: [],
    },
  };
}

async function runLinkCommand(
  args: readonly string[],
  service: WorkflowLinkApplicationService,
): Promise<{
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}> {
  const state: CliExecutionState = { exitCode: 0 };
  const command = workflow.pipe(
    Command.withHandler(() => Effect.sync(() => undefined)),
    Command.withSubcommands([...makeWriteLinkCommands(state, service)]),
  );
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
    const program = Command.runWith(command, {
      version: "test",
      renderErrors: false,
    })(args).pipe(
      Effect.provide(CliConfig.layer({ builtIns: [] })),
      Effect.provideService(Console.Console, silentCliConsole),
    );
    await Effect.runPromise(program as Effect.Effect<void, never>);
    return { status: state.exitCode, stdout, stderr };
  } finally {
    process.stdout.write = originalStdoutWrite;
    process.stderr.write = originalStderrWrite;
  }
}

test("write link command parses compact endpoints and renders useful human output", async () => {
  const requests: WorkflowLinkRequest[] = [];
  const service: WorkflowLinkApplicationService = {
    async execute(request) {
      requests.push(request);
      return successfulResult(request);
    },
  };
  const result = await runLinkCommand(
    [
      "link",
      "@task.Demo.T2",
      "@task.Demo.T1",
      "--type",
      "parent",
      "--root",
      "/repo",
    ],
    service,
  );

  assert.equal(result.status, 0);
  assert.equal(result.stderr, "");
  assert.match(result.stdout, /Added parent link/);
  assert.match(result.stdout, /@task\.Demo\.T2/);
  assert.match(result.stdout, /@task\.Demo\.T1/);
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0]?.input, {
    operation: "add",
    kind: "parent",
    source: { kind: "task", epicId: "Demo", taskId: "T2" },
    target: { kind: "task", epicId: "Demo", taskId: "T1" },
  });
});

test("write link command accepts all compact endpoint forms and emits typed JSON", async () => {
  const cases = [
    {
      operation: "add",
      source: "@epic.Demo",
      target: "@task.Demo.T1",
      kind: "blocked-by",
      expectedSource: { kind: "epic", epicId: "Demo" },
      expectedTarget: { kind: "task", epicId: "Demo", taskId: "T1" },
    },
    {
      operation: "add",
      source: "@task.Demo.T1",
      target: "@plan.Roadmap",
      kind: "derives-from",
      expectedSource: { kind: "task", epicId: "Demo", taskId: "T1" },
      expectedTarget: { kind: "plan", planId: "Roadmap" },
    },
    {
      operation: "add",
      source: "@task.Demo.T1",
      target: "@plan.Roadmap.O1",
      kind: "satisfies",
      expectedSource: { kind: "task", epicId: "Demo", taskId: "T1" },
      expectedTarget: { kind: "plan", planId: "Roadmap", objectId: "O1" },
    },
    {
      operation: "remove",
      source: "@spec.Trace",
      target: "@task.Demo.T1",
      kind: "spec-trace",
      expectedSource: { kind: "spec", specId: "Trace" },
      expectedTarget: { kind: "task", epicId: "Demo", taskId: "T1" },
    },
  ] as const;

  for (const link of cases) {
    let captured: WorkflowLinkRequest | undefined;
    const service: WorkflowLinkApplicationService = {
      async execute(request) {
        captured = request;
        return successfulResult(request);
      },
    };
    const result = await runLinkCommand(
      [
        link.operation === "add" ? "link" : "unlink",
        link.source,
        link.target,
        "--type",
        link.kind,
        "--root",
        "/repo",
        "--json",
      ],
      service,
    );

    assert.equal(result.status, 0, `${link.kind}: ${result.stderr}`);
    assert.equal(result.stderr, "");
    const json = JSON.parse(result.stdout) as WorkflowLinkResult;
    assert.equal(json.op, "write.link");
    assert.equal(json.ok, true);
    assert.equal(captured?.input.operation, link.operation);
    assert.equal(captured?.input.kind, link.kind);
    assert.deepEqual(captured?.input.source, link.expectedSource);
    assert.deepEqual(captured?.input.target, link.expectedTarget);
    assert.equal(captured?.root, "/repo");
  }
});

test("link help shows the accepted relationship types and compact syntax", () => {
  // Run the real entry point: the dispatcher renders help, which the bare Effect command cannot.
  const cli = fileURLToPath(new URL("../workflow-cli.js", import.meta.url));
  const result = spawnSync(process.execPath, [cli, "link", "--help"], {
    encoding: "utf8",
  });

  assert.equal(result.status, 0);
  assert.ok(result.stdout.includes(cmd("link [flags] <source> <target>")));
  assert.match(
    result.stdout,
    /<parent\|blocked-by\|derives-from\|satisfies\|spec-trace>|choices: parent, blocked-by, derives-from, satisfies, spec-trace/,
  );
});
