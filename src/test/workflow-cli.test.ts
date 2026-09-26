import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const cli = fileURLToPath(new URL("../workflow-cli.js", import.meta.url));
const scenarioNames = [
  "usage",
  "help",
  "help-short",
  "help-json",
  "leading-delimiter",
  "unknown-family",
  "check-help",
  "check-help-short",
  "check-help-json",
  "check-help-json-before-family",
  "write-family",
  "query-family",
  "data-family",
  "repair-help-json",
  "repair-missing-command",
  "repair-unknown-command",
  "repair-format-missing-flags",
  "repair-index-extra-arg",
  "check-invalid-argv",
  "duplicate-json",
  "root-missing-value",
  "root-operational-error",
] as const;

for (const name of scenarioNames) {
  test(`workflow dispatcher ${name} behavior matches its CLI fixture`, async (t) => {
    const input = fileURLToPath(
      new URL(`../../test/fixtures/cli/input/${name}.json`, import.meta.url),
    );
    const expected = fileURLToPath(
      new URL(`../../test/fixtures/cli/expected/${name}.json`, import.meta.url),
    );
    const scenario = JSON.parse(await readFile(input, "utf8")) as { args: string[] };
    const golden = JSON.parse(await readFile(expected, "utf8")) as {
      status: number;
      stdout: string;
      stderr: string;
    };
    const cwd = await mkdtemp(join(tmpdir(), "workflow-cli-dispatch-"));
    const sentinel = join(cwd, "keep.txt");
    const original = "preserve this repository file\n";
    t.after(async () => rm(cwd, { recursive: true, force: true }));
    await writeFile(sentinel, original, "utf8");

    const args = scenario.args.map((arg) => arg.replaceAll("$ROOT", cwd));
    const result = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });
    const actualRoot = await readdir(cwd);

    assert.equal(result.status, golden.status);
    assert.equal(result.stdout, golden.stdout.replaceAll("$ROOT", cwd));
    assert.equal(result.stderr, golden.stderr.replaceAll("$ROOT", cwd));
    assert.deepEqual(actualRoot, ["keep.txt"], "CLI must not add or remove repository files");
    assert.equal(
      await readFile(sentinel, "utf8"),
      original,
      "CLI must not change repository files",
    );
  });
}
