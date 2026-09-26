import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const cli = fileURLToPath(new URL("../workflow-cli.js", import.meta.url));

for (const name of ["usage", "help", "unknown-family"] as const) {
  test(`workflow dispatcher ${name} behavior matches its CLI fixture`, async () => {
    const input = fileURLToPath(
      new URL(`../../test/fixtures/cli/input/${name}.json`, import.meta.url),
    );
    const expected = fileURLToPath(
      new URL(`../../test/fixtures/cli/expected/${name}.json`, import.meta.url),
    );
    const scenario = JSON.parse(await readFile(input, "utf8")) as { args: string[] };
    const result = spawnSync(process.execPath, [cli, ...scenario.args], { encoding: "utf8" });
    const golden = JSON.parse(await readFile(expected, "utf8")) as {
      status: number;
      stdout: string;
      stderr: string;
    };

    assert.equal(result.status, golden.status);
    assert.equal(result.stdout, golden.stdout);
    assert.equal(result.stderr, golden.stderr);
  });
}
