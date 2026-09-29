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

  for (const shell of ["bash", "zsh", "fish"] as const) {
    const completions = invoke("--completions", shell);
    assert.equal(completions.status, 0, completions.stderr);
    assert.equal(completions.stderr, "");
    assert.match(completions.stdout, /workflow/);
  }

  const rootHelp = invoke("--help");
  assert.equal(rootHelp.status, 0, rootHelp.stderr);
  assert.equal(rootHelp.stderr, "");
  assert.match(rootHelp.stdout, /DESCRIPTION/);
  assert.match(rootHelp.stdout, /Inspect and manage workflow repositories/);
  assert.match(rootHelp.stdout, /SUBCOMMANDS/);
  assert.match(rootHelp.stdout, /check/);

  const queryHelp = invoke("query", "list", "--help");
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
    '{"ok":true,"command":"help","families":["check","write","query","repair","data"]}\n',
  );
  assert.equal(help.stderr, "");
});

test("workflow CLI parser errors retain Effect details and command help", () => {
  const invalid = invoke("query", "list", "--bogus");
  assert.equal(invalid.status, 2);
  assert.equal(invalid.stdout, "");
  assert.match(invalid.stderr, /Unrecognized flag: --bogus/);
  assert.match(invalid.stderr, /List workflow artifacts with optional filters/);
  assert.match(invalid.stderr, /--text string/);
});
