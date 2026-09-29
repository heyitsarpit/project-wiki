import assert from "node:assert/strict";
import test from "node:test";

import { runWorkflowCli } from "../workflow-cli.js";
import type {
  WorkflowApplicationService,
  WorkflowRequest,
  WorkflowResultForRequest,
} from "../workflow-application.js";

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
