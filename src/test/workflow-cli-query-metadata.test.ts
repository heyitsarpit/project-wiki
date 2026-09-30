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
    assert.match(result.stderr, /Invalid value/, args.join(" "));
    assert.match(result.stderr, /USAGE/, args.join(" "));
  }

  assert.equal(calls, 0);
});

test("query list and show require their positional values before service execution", async () => {
  let calls = 0;
  const applicationService: WorkflowApplicationService = {
    async execute() {
      calls += 1;
      throw new Error("missing query input reached the application service");
    },
  };

  for (const args of [
    ["query", "list"],
    ["query", "show"],
  ]) {
    const result = await captureCli(args, applicationService);
    assert.equal(result.status, 2, args.join(" "));
    assert.equal(result.stdout, "", args.join(" "));
    assert.match(
      result.stderr,
      /Missing required argument: (kind|reference)/,
      args.join(" "),
    );
    assert.match(result.stderr, /USAGE/, args.join(" "));
  }

  assert.equal(calls, 0);
});

test("query human help documents required values and JSON help stays stable", async () => {
  const applicationService: WorkflowApplicationService = {
    async execute() {
      throw new Error("help unexpectedly reached the application service");
    },
  };

  for (const [args, metavariable] of [
    [["query", "list", "--help"], "<kind>"],
    [["query", "show", "--help"], "<reference>"],
    [["query", "references", "--help"], "<reference>"],
  ] as const) {
    const help = await captureCli(args, applicationService);
    assert.equal(help.status, 0, args.join(" "));
    assert.equal(help.stderr, "", args.join(" "));
    assert.ok(
      help.stdout.includes(
        `workflow ${args[0]} ${args[1]} [flags] ${metavariable}`,
      ),
      args.join(" "),
    );
    if (args[1] === "references") {
      assert.match(help.stdout, /Whole @spec\.ID reference/);
      assert.doesNotMatch(help.stdout, /@task|@epic|@phase/);
    }
  }

  const jsonHelpCases = [
    {
      verb: "list",
      usage:
        "Usage: workflow query list <task|epic|spec> [--text <text>] [--status <status>] [--epic <id>] [--phase <id>] [--assignee <name>] [--priority <low|medium|high|max>] [--label <label>] [--ready|--blocked]",
    },
    {
      verb: "show",
      usage:
        "Usage: workflow query show <@task.Epic.T1|@epic.Epic|@phase.Epic.P1|@spec.ID> [--tree|--why]",
    },
    {
      verb: "references",
      usage: "Usage: workflow query references <@spec.ID>",
    },
  ] as const;
  for (const { verb, usage } of jsonHelpCases) {
    const jsonHelp = await captureCli(
      ["query", verb, "--json", "--help"],
      applicationService,
    );
    assert.equal(jsonHelp.status, 0, verb);
    assert.equal(jsonHelp.stderr, "", verb);
    assert.deepEqual(
      JSON.parse(jsonHelp.stdout),
      { ok: true, command: `query ${verb} help`, usage },
      verb,
    );
  }
});
