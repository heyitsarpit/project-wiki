import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";
import { CliConfig, Command } from "effect/unstable/cli";
import type { Command as CliCommand } from "effect/unstable/cli/Command";

import { runWorkflowCli } from "../workflow-cli.js";
import {
  makeCreatePhaseCommand,
  makeCreateTaskCommand,
} from "../workflow-cli/commands/write-create-phase-task.js";
import type {
  WorkflowApplicationService,
  WorkflowRequest,
  WorkflowResultForRequest,
} from "../workflow-application.js";

async function renderCommandHelp(command: CliCommand.Any): Promise<string> {
  let output = "";
  const originalStdoutWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    output +=
      typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    return true;
  }) as typeof process.stdout.write;
  try {
    const program = Command.runWith(command, {
      version: "test",
      renderErrors: true,
    })(["--help"]).pipe(Effect.provide(CliConfig.layer()));
    await Effect.runPromise(program as Effect.Effect<void, never>);
    return output;
  } finally {
    process.stdout.write = originalStdoutWrite;
  }
}

test("write link rejects unsupported relationship types in CLI parsing", async () => {
  let serviceCalled = false;
  const applicationService: WorkflowApplicationService = {
    async execute<Request extends WorkflowRequest>(
      _request: Request,
    ): Promise<WorkflowResultForRequest<Request>> {
      serviceCalled = true;
      throw new Error("Invalid relationship types must not reach the service.");
    },
  };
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
    const status = await runWorkflowCli(
      [
        "write",
        "link",
        "add",
        "@task.Demo.T1",
        "@task.Demo.T2",
        "--type",
        "unsupported",
      ],
      { applicationService },
    );

    assert.equal(status, 2);
    assert.equal(stdout, "");
    assert.equal(serviceCalled, false);
    assert.doesNotMatch(stderr, /Unsupported link type/);
    assert.match(stderr, /Usage: workflow write link/);
  } finally {
    process.stdout.write = originalStdoutWrite;
    process.stderr.write = originalStderrWrite;
  }
});

test("phase creation help marks task-only flags and phase fields accurately", async () => {
  const service: WorkflowApplicationService = {
    async execute<Request extends WorkflowRequest>(
      _request: Request,
    ): Promise<WorkflowResultForRequest<Request>> {
      throw new Error("Help must not call the application service.");
    },
  };

  const phaseHelp = await renderCommandHelp(
    makeCreatePhaseCommand({ exitCode: 0 }, service),
  );
  const taskHelp = await renderCommandHelp(
    makeCreateTaskCommand({ exitCode: 0 }, service),
  );

  assert.match(
    phaseHelp,
    /--phase PHASE_ID\s+Task-only; existing phase that owns the new task\./,
  );
  assert.match(phaseHelp, /--set FIELD=VALUE\s+Set the phase title\./);
  assert.match(
    phaseHelp,
    /--file FIELD=PATH\|-\s+Task-only; read task description or acceptance text from a file or stdin\./,
  );
  assert.match(
    taskHelp,
    /--phase PHASE_ID\s+Existing phase that owns the new task\./,
  );
  assert.match(
    taskHelp,
    /--file FIELD=PATH\|-\s+Read task description or acceptance text from a file or stdin\./,
  );
});
