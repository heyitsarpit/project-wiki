import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const cli = fileURLToPath(new URL("../workflow-cli.js", import.meta.url));

function runCli(args: readonly string[]) {
  return spawnSync(process.execPath, [cli, ...args], {
    encoding: "utf8",
  });
}

test("repair format help exposes command, parameter, and example metadata", () => {
  const result = runCli(["repair", "format", "--help"]);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.match(result.stdout, /Description: Format workflow artifacts/);
  assert.match(result.stdout, /Argument: path —/);
  assert.match(result.stdout, /--indent-width <2\|4> —/);
  assert.match(result.stdout, /Examples:\n\s+workflow repair format --check/);
});

test("data export help exposes descriptions and examples without changing JSON help", () => {
  const human = runCli(["data", "export", "--help"]);

  assert.equal(human.status, 0, human.stderr);
  assert.equal(human.stderr, "");
  assert.match(human.stdout, /Description: Export workflow artifacts/);
  assert.match(human.stdout, /--output <file> —/);
  assert.match(human.stdout, /Examples:\n\s+workflow data export --root/);

  const json = runCli(["data", "export", "--help", "--json"]);
  assert.equal(json.status, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout) as unknown, {
    ok: true,
    command: "data export help",
    usage:
      "Usage: workflow data export [--output <file>] [--json] [--root <dir>]",
  });
});
