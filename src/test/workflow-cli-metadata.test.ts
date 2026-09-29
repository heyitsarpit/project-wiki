import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

import type {
  WorkflowApplicationService,
  WorkflowRequest,
} from "../workflow-application.js";
import { runWorkflowCli } from "../workflow-cli.js";

const cli = fileURLToPath(new URL("../workflow-cli.js", import.meta.url));

function runCli(args: readonly string[]) {
  return spawnSync(process.execPath, [cli, ...args], {
    encoding: "utf8",
  });
}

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

test("repair format rejects unsupported indentation before service execution", async () => {
  let serviceCalls = 0;
  const applicationService: WorkflowApplicationService = {
    async execute<Request extends WorkflowRequest>(_request: Request) {
      serviceCalls += 1;
      throw new Error("The service should not receive an invalid CLI choice.");
    },
  };
  const result = await captureCli(
    ["repair", "format", "--check", "--indent-width", "3", "--json"],
    applicationService,
  );

  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.match(
    result.stderr,
    /Invalid value for flag --indent-width: "3"\. Expected: "2" \| "4"/,
  );
  assert.equal(serviceCalls, 0);
});

test("repair and data help use Effect metadata and preserve JSON help", () => {
  const repair = runCli(["repair", "format", "--help"]);
  assert.equal(repair.status, 0, repair.stderr);
  assert.equal(repair.stderr, "");
  assert.match(repair.stdout, /DESCRIPTION/);
  assert.match(
    repair.stdout,
    /Format workflow artifacts using the repository's formatting rules/,
  );
  assert.match(repair.stdout, /--indent-width/);
  assert.match(repair.stdout, /choices: 2, 4/);
  assert.match(repair.stdout, /EXAMPLES/);

  const human = runCli(["data", "export", "--help"]);

  assert.equal(human.status, 0, human.stderr);
  assert.equal(human.stderr, "");
  assert.match(human.stdout, /DESCRIPTION/);
  assert.match(
    human.stdout,
    /Export workflow artifacts as a portable versioned JSON envelope/,
  );
  assert.match(human.stdout, /--output string/);
  assert.match(human.stdout, /GLOBAL FLAGS/);
  assert.match(human.stdout, /EXAMPLES/);

  const json = runCli(["data", "export", "--help", "--json"]);
  assert.equal(json.status, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout) as unknown, {
    ok: true,
    command: "data export help",
    usage:
      "Usage: workflow data export [--output <file>] [--json] [--root <dir>]",
  });
});
