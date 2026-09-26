import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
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
  "check-valid-human",
  "check-valid-json",
  "check-valid-positional",
  "check-missing-index-human",
  "check-missing-index-json",
  "check-stale-index-json",
  "check-duplicate-spec-json",
  "check-unresolved-ref-json",
  "check-mixed-derives-json",
] as const;

for (const name of scenarioNames) {
  test(`workflow dispatcher ${name} behavior matches its CLI fixture`, async (t) => {
    const input = fileURLToPath(
      new URL(`../../test/fixtures/cli/input/${name}.json`, import.meta.url),
    );
    const expected = fileURLToPath(
      new URL(`../../test/fixtures/cli/expected/${name}.json`, import.meta.url),
    );
    const scenario = JSON.parse(await readFile(input, "utf8")) as {
      args: string[];
      files?: Record<string, string | { fixture: string }>;
    };
    const golden = JSON.parse(await readFile(expected, "utf8")) as {
      status: number;
      stdout: string;
      stderr: string;
      repositoryState?: "unchanged";
    };
    const cwd = await mkdtemp(join(tmpdir(), "workflow-cli-dispatch-"));
    const sentinel = join(cwd, "keep.txt");
    const original = "preserve this repository file\n";
    t.after(async () => rm(cwd, { recursive: true, force: true }));
    await writeFile(sentinel, original, "utf8");
    for (const [relativePath, value] of Object.entries(scenario.files ?? {})) {
      const target = join(cwd, relativePath);
      await mkdir(join(target, ".."), { recursive: true });
      const content =
        typeof value === "string"
          ? value
          : await readFile(new URL(value.fixture, pathToFileURL(input)), "utf8");
      await writeFile(target, content, "utf8");
    }
    const before = await snapshotFiles(cwd);

    const canonicalRoot = await realpath(cwd);
    const args = scenario.args.map((arg) => arg.replaceAll("$ROOT", canonicalRoot));
    const result = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });
    const actualRoot = await readdir(cwd);

    assert.equal(result.status, golden.status);
    assert.equal(result.stdout, golden.stdout.replaceAll("$ROOT", canonicalRoot));
    assert.equal(result.stderr, golden.stderr.replaceAll("$ROOT", canonicalRoot));
    if (golden.repositoryState === "unchanged") {
      assert.deepEqual(
        await snapshotFiles(cwd),
        before,
        "CLI must leave repository state unchanged",
      );
    }
    assert.ok(actualRoot.includes("keep.txt"), "isolated cwd must contain its sentinel");
  });
}

async function snapshotFiles(root: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  async function visit(directory: string, prefix = ""): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolutePath = join(directory, entry.name);
      if (entry.isDirectory()) await visit(absolutePath, relativePath);
      else if (entry.isFile()) files[relativePath] = await readFile(absolutePath, "utf8");
    }
  }
  await visit(root);
  return files;
}
