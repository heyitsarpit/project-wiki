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

function help(...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args, "--help"], {
    encoding: "utf8",
  });
}

async function captureCli(
  args: readonly string[],
  applicationService: WorkflowApplicationService,
) {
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

test("create help identifies required plan and epic fields", () => {
  const plan = help("write", "create", "plan");
  assert.equal(plan.status, 0, plan.stderr);
  assert.match(plan.stdout, /Required stable identifier for the new plan/);
  assert.match(plan.stdout, /Set plan fields; title is required/);
  assert.match(plan.stdout, /required plan goal/);

  const epic = help("write", "create", "epic");
  assert.equal(epic.status, 0, epic.stderr);
  assert.match(epic.stdout, /Required stable identifier for the new epic/);
  assert.match(epic.stdout, /Set Epic fields; title and status are required/);
});

test("create help identifies required phase and task fields", () => {
  const phase = help("write", "create", "phase");
  assert.equal(phase.status, 0, phase.stderr);
  assert.match(phase.stdout, /Required Epic that owns the new phase/);
  assert.match(phase.stdout, /Optional requested phase identifier/);
  assert.match(phase.stdout, /generated automatically if omitted/);
  assert.match(phase.stdout, /Set phase fields; title is required/);
  assert.doesNotMatch(phase.stdout, /--phase/);
  assert.doesNotMatch(phase.stdout, /--file/);

  const task = help("write", "create", "task");
  assert.equal(task.status, 0, task.stderr);
  assert.match(task.stdout, /Required Epic that owns the new task/);
  assert.match(task.stdout, /Required existing phase that owns the new task/);
  assert.match(task.stdout, /Optional requested task identifier/);
  assert.match(
    task.stdout,
    /Set task fields; title, status, and priority are required/,
  );
  assert.match(task.stdout, /--file/);
});

test("create spec help identifies required path and metadata", () => {
  const spec = help("write", "create", "spec");
  assert.equal(spec.status, 0, spec.stderr);
  assert.match(
    spec.stdout,
    /Required stable identifier for the new specification/,
  );
  assert.match(
    spec.stdout,
    /Required repository-relative path ending in \.spec/,
  );
  assert.match(
    spec.stdout,
    /Set specification fields; status, basis, and location are required/,
  );
});

test("human create descriptors reject missing required flags before handlers", async () => {
  let serviceCalls = 0;
  const applicationService: WorkflowApplicationService = {
    async execute<Request extends WorkflowRequest>(_request: Request) {
      serviceCalls += 1;
      throw new Error("The service must not run for missing CLI inputs.");
    },
  };

  const requiredSingleFlags = [
    ["plan", "--id"],
    ["epic", "--id"],
    ["phase", "--epic"],
    ["task", "--epic"],
    ["spec", "--id"],
  ] as const;
  for (const [command, flag] of requiredSingleFlags) {
    const result = await captureCli(
      ["write", "create", command],
      applicationService,
    );
    assert.equal(result.status, 2, command);
    assert.equal(result.stdout, "", command);
    assert.match(result.stderr, /Missing required flag/, command);
    assert.ok(result.stderr.includes(flag), `${command}: ${result.stderr}`);
  }

  const requiredRepeatedFlags = [
    ["plan", ["--id", "Plan"], "--set"],
    ["epic", ["--id", "Epic"], "--set"],
    ["phase", ["--epic", "Epic"], "--set"],
    ["task", ["--epic", "Epic", "--phase", "P1"], "--set"],
    ["spec", ["--id", "Spec", "--path", "specs/Spec.spec"], "--set"],
    ["plan", ["--id", "Plan", "--set", "title=Plan"], "--file"],
  ] as const;
  for (const [command, flags, missingFlag] of requiredRepeatedFlags) {
    const result = await captureCli(
      ["write", "create", command, ...flags],
      applicationService,
    );
    assert.equal(result.status, 2, command);
    assert.equal(result.stdout, "", command);
    assert.match(result.stderr, /Missing required flag/, command);
    assert.ok(
      result.stderr.includes(missingFlag),
      `${command}: ${result.stderr}`,
    );
  }
  assert.equal(serviceCalls, 0);
});

test("JSON create help preserves its existing output shape", async () => {
  let serviceCalls = 0;
  const applicationService: WorkflowApplicationService = {
    async execute<Request extends WorkflowRequest>(_request: Request) {
      serviceCalls += 1;
      throw new Error("The service must not run for JSON help.");
    },
  };
  const helpCases = [
    [
      "plan",
      "workflow write create plan --id <id> --set title=<title> --file goal=<path|-> [--set status=<status>]",
    ],
    [
      "epic",
      "workflow write create epic --id <id> --set title=<title> --set status=<status> [--file description=<path|->]",
    ],
    [
      "phase",
      "workflow write create phase --epic <id> [--id <phase-id>] --set title=<title>",
    ],
    [
      "task",
      "workflow write create task --epic <id> --phase <phase-id> [--id <task-id>] --set title=<title> --set status=<status> --set priority=<priority> [--file description|acceptance=<path|->]",
    ],
    [
      "spec",
      "workflow write create spec --id <id> --path <repository-relative.spec> --set status=<status> --set basis=<basis> --set location=<location> [--set derives_from=<array>] [--set realized_by=<value>] [--set provides=<value>] [--file body=<path|->]",
    ],
  ] as const;

  for (const [kind, usage] of helpCases) {
    const result = await captureCli(
      ["--json", "write", "create", kind, "--help"],
      applicationService,
    );
    assert.equal(result.status, 0, `${kind}: ${result.stderr}`);
    assert.equal(result.stderr, "", kind);
    assert.deepEqual(JSON.parse(result.stdout) as unknown, {
      ok: true,
      command: `write create ${kind} help`,
      usage,
    });
  }
  assert.equal(serviceCalls, 0);
});
