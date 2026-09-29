import assert from "node:assert/strict";
import test from "node:test";

import type { WorkflowApplicationService } from "../workflow-application.js";
import { runWorkflowCli } from "../workflow-cli.js";

async function captureCli(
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

test("query list rejects invalid finite values before calling the service", async () => {
  let calls = 0;
  const applicationService: WorkflowApplicationService = {
    async execute() {
      calls += 1;
      throw new Error("invalid query reached the application service");
    },
  };

  const invalidInputs = [
    ["query", "list", "phase"],
    ["query", "list", "task", "--priority", "urgent"],
  ];
  for (const args of invalidInputs) {
    const result = await captureCli(args, applicationService);
    assert.equal(result.status, 2, args.join(" "));
    assert.equal(result.stdout, "", args.join(" "));
    assert.match(result.stderr, /Usage: workflow query list/, args.join(" "));
  }

  assert.equal(calls, 0);
});
