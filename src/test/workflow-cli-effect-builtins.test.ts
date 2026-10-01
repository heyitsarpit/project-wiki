import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const cli = fileURLToPath(new URL("../workflow-cli.js", import.meta.url));

function invoke(...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
}

test("workflow CLI built-ins expose version and native shell completions", () => {
  const version = invoke("--version");
  assert.equal(version.status, 0);
  assert.equal(version.stdout, "workflow v0.1.0\n");
  assert.equal(version.stderr, "");

  const completionScripts = new Map<string, string>();
  for (const shell of ["bash", "zsh", "fish", "sh"] as const) {
    const completions = invoke("--completions", shell);
    assert.equal(completions.status, 0, completions.stderr);
    assert.equal(completions.stderr, "");
    assert.match(completions.stdout, /workflow/);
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
  assert.match(rootHelp.stdout, /Workflow CLI — Plans, Tasks, Specs/);
  assert.match(rootHelp.stdout, /Usage: workflow COMMAND \[ARGS\] \[OPTIONS\]/);
  assert.match(rootHelp.stdout, /^Global options$/m);
  assert.match(rootHelp.stdout, /^  --root DIR — Select a repository root\.$/m);
  assert.match(rootHelp.stdout, /^  --json — Emit structured output\.$/m);
  assert.match(rootHelp.stdout, /^  --help — Show help\.$/m);
  assert.match(rootHelp.stdout, /^  -h — Alias for --help\.$/m);
  assert.match(rootHelp.stdout, /^  --version — Show version information\.$/m);
  assert.match(rootHelp.stdout, /^  -v — Alias for --version\.$/m);
  assert.match(
    rootHelp.stdout,
    /^  --completions <bash\|zsh\|fish\|sh> — Print shell completions\.$/m,
  );
  assert.match(rootHelp.stdout, /check/);

  const noArguments = invoke();
  assert.equal(noArguments.status, 0, noArguments.stderr);
  assert.equal(noArguments.stderr, "");
  assert.match(noArguments.stdout, /Workflow CLI — Plans, Tasks, Specs/);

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
    '{"ok":true,"command":"help","commands":["init","check","format","list","next","show","edit","create","refs","link","unlink","index","cleanup","migrate","export","import"]}\n',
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
