import assert from "node:assert/strict";
import test from "node:test";

import { runWorkflowCli } from "../workflow-cli.js";
import type {
  WorkflowApplicationService,
  WorkflowRequest,
  WorkflowResultForRequest,
} from "../workflow-application.js";

async function invoke(
  args: readonly string[],
  serviceCalled: { value: boolean },
) {
  const applicationService: WorkflowApplicationService = {
    async execute<Request extends WorkflowRequest>(
      _request: Request,
    ): Promise<WorkflowResultForRequest<Request>> {
      serviceCalled.value = true;
      throw new Error("Invalid CLI inputs must not reach the service.");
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
    const status = await runWorkflowCli(args, { applicationService });
    return { status, stdout, stderr };
  } finally {
    process.stdout.write = originalStdoutWrite;
    process.stderr.write = originalStderrWrite;
  }
}

test("write link add and remove require both endpoint arguments and --type", async () => {
  for (const args of [
    ["write", "link", "add"],
    ["write", "link", "remove", "@task.Demo.T1"],
    ["write", "link", "add", "@task.Demo.T1", "@task.Demo.T2"],
  ]) {
    const serviceCalled = { value: false };
    const result = await invoke(args, serviceCalled);
    assert.equal(result.status, 2, args.join(" "));
    assert.equal(result.stdout, "", args.join(" "));
    assert.equal(serviceCalled.value, false, args.join(" "));
    assert.match(result.stderr, /Missing required (?:argument|flag)/);
    assert.match(result.stderr, /USAGE/);
  }
});

test("write link help marks endpoints and relationship type as required", async () => {
  const serviceCalled = { value: false };
  const result = await invoke(
    ["write", "link", "add", "--help"],
    serviceCalled,
  );

  assert.equal(result.status, 0);
  assert.equal(serviceCalled.value, false);
  assert.match(result.stdout, /USAGE/);
  assert.match(result.stdout, /<source>/);
  assert.match(result.stdout, /<target>/);
  assert.match(result.stdout, /--type TYPE/);
  assert.match(result.stdout, /Required relationship type/);
  assert.doesNotMatch(result.stdout, /\[<source>\]|\[<target>\]|\[--type/);
  assert.equal(result.stderr, "");
});

test("write link JSON help retains its stable application response", async () => {
  const serviceCalled = { value: false };
  const result = await invoke(
    ["--json", "write", "link", "add", "--help"],
    serviceCalled,
  );

  assert.equal(result.status, 0);
  assert.equal(
    result.stdout,
    '{"ok":true,"command":"write link help","usage":"Usage: workflow write link <add|remove> <source> <target> --type <parent|blocked-by|derives-from|satisfies|spec-trace> [--json] [--root <dir>]"}\n',
  );
  assert.equal(result.stderr, "");
  assert.equal(serviceCalled.value, false);
});
