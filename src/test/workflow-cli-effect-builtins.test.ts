import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { CLI_NAME, CLI_TITLE, cmd } from "../workflow-cli/program.js";

const cli = fileURLToPath(new URL("../workflow-cli.js", import.meta.url));

function invoke(...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
}

test("workflow CLI built-ins expose version and native shell completions", () => {
  const version = invoke("--version");
  assert.equal(version.status, 0);
  assert.equal(version.stdout, `${CLI_NAME} v0.1.0\n`);
  assert.equal(version.stderr, "");

  const completionScripts = new Map<string, string>();
  for (const shell of ["bash", "zsh", "fish", "sh"] as const) {
    const completions = invoke("--completions", shell);
    assert.equal(completions.status, 0, completions.stderr);
    assert.equal(completions.stderr, "");
    assert.ok(completions.stdout.includes(CLI_NAME));
    completionScripts.set(shell, completions.stdout);
  }
  assert.equal(completionScripts.get("sh"), completionScripts.get("bash"));
  for (const shell of ["bash", "zsh", "fish"] as const) {
    const script = completionScripts.get(shell)!;
    for (const expected of [
      "list",
      "--priority",
      "low",
      "medium",
      "high",
      "max",
      "blocked-by",
      "spec-trace",
    ]) {
      assert.ok(
        script.includes(expected),
        `${shell} completions include ${expected}`,
      );
    }
  }

  const rootHelp = invoke("--help");
  assert.equal(rootHelp.status, 0, rootHelp.stderr);
  assert.equal(rootHelp.stderr, "");
  assert.ok(rootHelp.stdout.includes(CLI_TITLE));
  assert.ok(
    rootHelp.stdout.includes(`Usage: ${cmd("COMMAND [ARGS] [OPTIONS]")}`),
  );
  assert.match(rootHelp.stdout, /^Global options$/m);
  assert.match(
    rootHelp.stdout,
    /^  --root DIR\s+Use DIR as repository root\.$/m,
  );
  assert.match(rootHelp.stdout, /^  --json\s+Emit structured output\.$/m);
  assert.match(rootHelp.stdout, /^  --help, -h\s+Show help\.$/m);
  assert.match(
    rootHelp.stdout,
    /^  --version, -v\s+Show version information\.$/m,
  );
  assert.ok(rootHelp.stdout.includes("Defaults to the current directory."));
  assert.match(
    rootHelp.stdout,
    /^  --completions <bash\|zsh\|fish\|sh>\s+Print shell completions\.$/m,
  );
  assert.match(
    rootHelp.stdout,
    /^    --priority PRIORITY\s+Filter by low\|medium\|high\|max\.$/m,
  );
  assert.match(
    rootHelp.stdout,
    /^    --ready\s+Show only ready tasks; excludes --blocked\.$/m,
  );
  assert.match(
    rootHelp.stdout,
    /^    --why\s+Explain readiness for task refs only\.$/m,
  );
  assert.ok(rootHelp.stdout.includes("Mutually exclusive with --tree."));
  assert.match(
    rootHelp.stdout,
    /^  import < FILE\s+Read a portable, versioned JSON envelope\.$/m,
  );
  assert.ok(rootHelp.stdout.includes("Writes to stdout by default."));
  assert.ok(rootHelp.stdout.includes("Input comes from standard input."));
  assert.match(
    rootHelp.stdout,
    /^    --file goal=PATH\|-\s+Required Plan goal text\.$/m,
  );
  assert.ok(
    rootHelp.stdout.includes("For --file, PATH|- means a file path or -"),
  );
  assert.ok(rootHelp.stdout.includes("for standard input."));
  assert.ok(rootHelp.stdout.includes("Relationship types: parent|blocked-by|"));
  assert.ok(rootHelp.stdout.includes("REF: @task.Epic.T1, @phase.Epic.P1,"));
  assert.ok(
    rootHelp.stdout.includes("@epic.Epic, @spec.ID or @plan.ID, or one item:"),
  );
  assert.ok(rootHelp.stdout.includes(cmd("export --root ./repo")));
  assert.ok(
    rootHelp.stdout.includes(`cat backup.json | ${cmd("import --dry-run")}`),
  );
  assert.match(rootHelp.stdout, /^Examples$/m);
  assert.match(rootHelp.stdout, /check/);

  const noArguments = invoke();
  assert.equal(noArguments.status, 0, noArguments.stderr);
  assert.equal(noArguments.stderr, "");
  assert.ok(noArguments.stdout.includes(CLI_TITLE));

  const queryHelp = invoke("list", "--help");
  assert.equal(queryHelp.status, 0, queryHelp.stderr);
  assert.equal(queryHelp.stderr, "");
  assert.match(queryHelp.stdout, /DESCRIPTION/);
  assert.match(queryHelp.stdout, /List workflow artifacts/);
  assert.match(queryHelp.stdout, /FLAGS/);
  assert.match(queryHelp.stdout, /--text/);
});

test("workflow CLI JSON help preserves the application output contract", () => {
  const help = invoke("--json", "--help");
  assert.equal(help.status, 0);
  assert.equal(
    help.stdout,
    '{"ok":true,"command":"help","commands":["init","check","lint","status","agenda","brief","log","format","list","next","show","edit","open","create","refs","link","unlink","cleanup","migrate","export","import"]}\n',
  );
  assert.equal(help.stderr, "");
});

test("workflow CLI parser errors retain Effect details and command help", () => {
  const invalid = invoke("list", "--bogus");
  assert.equal(invalid.status, 2);
  assert.equal(invalid.stdout, "");
  assert.match(invalid.stderr, /Unrecognized flag: --bogus/);
  assert.match(invalid.stderr, /List workflow artifacts with optional filters/);
  assert.match(invalid.stderr, /--text TEXT/);
});

test("workflow CLI rejects repeated native help and version flags", () => {
  for (const args of [
    ["--help", "-h"],
    ["--version", "--version"],
  ] as const) {
    const result = invoke(...args);
    assert.equal(result.status, 2, args.join(" "));
    assert.equal(result.stdout, "", args.join(" "));
    assert.match(result.stderr, /may be specified once/, args.join(" "));
  }
});
