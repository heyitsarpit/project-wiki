import assert from "node:assert/strict";
import test from "node:test";

import { createWorkflowApplicationService } from "../workflow-application.js";
import { workflowCommands } from "../workflow-cli/context.js";
import { helpText } from "../workflow-cli/help-text.js";
import { runWorkflowCli } from "../workflow-cli.js";

const service = createWorkflowApplicationService();
const shared = new Set(["--json", "--root", "--help", "--version"]);

async function helpOf(args: readonly string[]): Promise<string> {
  let output = "";
  const out = process.stdout.write.bind(process.stdout);
  const err = process.stderr.write.bind(process.stderr);
  const capture = ((chunk: string | Uint8Array) => {
    output +=
      typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    return true;
  }) as typeof process.stdout.write;
  process.stdout.write = capture;
  process.stderr.write = capture as typeof process.stderr.write;
  try {
    await runWorkflowCli([...args, "--help"], { applicationService: service });
    return output;
  } finally {
    process.stdout.write = out;
    process.stderr.write = err;
  }
}

function section(help: string, title: string): string[] {
  const lines = help.split("\n");
  const start = lines.indexOf(title);
  if (start < 0) return [];
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^\S/.test(line));
  return (end < 0 ? rest : rest.slice(0, end)).filter(Boolean);
}

const flagsOf = (help: string) =>
  section(help, "FLAGS").flatMap((line) => {
    const match = /^ {2}(--[a-z][a-z-]*)/.exec(line);
    return match && !shared.has(match[1]!) ? [match[1]!] : [];
  });

const subcommandsOf = (help: string) =>
  section(help, "SUBCOMMANDS").flatMap((line) => {
    const match = /^ {2}([a-z][a-z-]*)\s{2,}/.exec(line);
    return match ? [match[1]!] : [];
  });

test("every flag a command accepts is in its own --help and in the overview", async () => {
  const missing: string[] = [];
  let leaves = 0;
  const walk = async (path: readonly string[]) => {
    const help = await helpOf(path);
    const children =
      path.length === 0 ? [...workflowCommands] : subcommandsOf(help);
    if (path.length > 0 && children.length === 0) {
      leaves += 1;
      const overview = helpText;
      for (const flag of flagsOf(help))
        if (!overview.includes(flag)) missing.push(`${path.join(" ")} ${flag}`);
    }
    for (const child of children) await walk([...path, child]);
  };
  await walk([]);
  assert.ok(leaves > 15, `walked ${leaves} commands`);
  assert.deepEqual(missing, [], "flags missing from the `wk --help` overview");
});

test("a command's own --help lists the flags its handler reads", async () => {
  const expected: Record<string, readonly string[]> = {
    "log add": ["--text", "--decision"],
    agenda: ["--since"],
    "log show": ["--last", "--link"],
    "log migrate": ["--name", "--dry-run"],
    brief: ["--check"],
    show: ["--tree", "--why", "--notes"],
  };
  for (const [command, flags] of Object.entries(expected)) {
    const help = await helpOf(command.split(" "));
    assert.deepEqual(
      flags.filter((flag) => !flagsOf(help).includes(flag)),
      [],
      command,
    );
  }
});
