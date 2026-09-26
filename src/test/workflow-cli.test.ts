import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

import { compareRepositoryText } from "../repository-order.js";
import { runWorkflowCli } from "../workflow-cli.js";

const cli = fileURLToPath(new URL("../workflow-cli.js", import.meta.url));
const scenarioNames = [
  "usage",
  "help",
  "help-short",
  "help-json",
  "version",
  "version-after-family",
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
  "root-duplicate",
  "check-root-and-positional",
  "root-operational-error",
  "check-valid-human",
  "check-valid-json",
  "check-valid-positional",
  "check-cycle-order-locale",
  "check-unicode-diagnostic-order",
  "check-positional-selects-root",
  "check-root-selects-root",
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
      selectedFiles?: Record<string, string | { fixture: string }>;
      locales?: string[];
    };
    const golden = JSON.parse(await readFile(expected, "utf8")) as {
      status: number;
      stdout: string;
      stderr: string;
      repositoryState?: "unchanged";
    };
    const sandbox = await mkdtemp(join(tmpdir(), "workflow-cli-dispatch-"));
    const cwd = join(sandbox, "cwd");
    const selectedRoot = join(sandbox, "selected-root");
    await mkdir(cwd);
    await mkdir(selectedRoot);
    const sentinel = join(cwd, "keep.txt");
    const original = "preserve this repository file\n";
    t.after(async () => rm(sandbox, { recursive: true, force: true }));
    await writeFile(sentinel, original, "utf8");
    await writeScenarioFiles(cwd, scenario.files, input);
    await writeScenarioFiles(selectedRoot, scenario.selectedFiles, input);
    const beforeCwd = await snapshotFiles(cwd);
    const beforeSelectedRoot = await snapshotFiles(selectedRoot);

    const canonicalRoot = await realpath(cwd);
    const canonicalSelectedRoot = await realpath(selectedRoot);
    const args = scenario.args
      .map((arg) => arg.replaceAll("$ROOT", canonicalRoot))
      .map((arg) => arg.replaceAll("$SELECTED_ROOT", canonicalSelectedRoot));
    const expectedStdout = golden.stdout
      .replaceAll("$ROOT", canonicalRoot)
      .replaceAll("$SELECTED_ROOT", canonicalSelectedRoot);
    const expectedStderr = golden.stderr
      .replaceAll("$ROOT", canonicalRoot)
      .replaceAll("$SELECTED_ROOT", canonicalSelectedRoot);
    for (const locale of scenario.locales ?? [undefined]) {
      const env = locale ? { ...process.env, LANG: locale, LC_ALL: locale } : process.env;
      const result = spawnSync(process.execPath, [cli, ...args], {
        cwd,
        encoding: "utf8",
        env,
      });

      assert.equal(result.status, golden.status, `exit status under ${locale ?? "host locale"}`);
      assert.equal(result.stdout, expectedStdout, `stdout under ${locale ?? "host locale"}`);
      assert.equal(result.stderr, expectedStderr, `stderr under ${locale ?? "host locale"}`);
    }
    const actualRoot = await readdir(cwd);
    if (golden.repositoryState === "unchanged") {
      assert.deepEqual(
        await snapshotFiles(cwd),
        beforeCwd,
        "CLI must leave invocation cwd repository state unchanged",
      );
      assert.deepEqual(
        await snapshotFiles(selectedRoot),
        beforeSelectedRoot,
        "CLI must leave selected repository state unchanged",
      );
    }
    assert.ok(actualRoot.includes("keep.txt"), "isolated cwd must contain its sentinel");
  });
}

async function writeScenarioFiles(
  root: string,
  files: Record<string, string | { fixture: string }> | undefined,
  inputPath: string,
): Promise<void> {
  for (const [relativePath, value] of Object.entries(files ?? {})) {
    const target = join(root, relativePath);
    await mkdir(join(target, ".."), { recursive: true });
    const content =
      typeof value === "string"
        ? value
        : await readFile(new URL(value.fixture, pathToFileURL(inputPath)), "utf8");
    await writeFile(target, content, "utf8");
  }
}

async function snapshotFiles(root: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  async function visit(directory: string, prefix = ""): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => compareRepositoryText(left.name, right.name));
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

test("workflow CLI seeded argv adversaries keep bounded exit codes and preserve repositories", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "workflow-cli-argv-fuzz-"));
  const sentinel = join(sandbox, "keep.txt");
  await writeFile(sentinel, "preserve this repository file\n", "utf8");
  const before = await snapshotFiles(sandbox);
  t.after(async () => rm(sandbox, { recursive: true, force: true }));

  for (const seed of [1, 24301, 12648430]) {
    let state = seed >>> 0;
    const random = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state;
    };
    for (let caseIndex = 0; caseIndex < 64; caseIndex += 1) {
      const choice = random() % 8;
      const oddToken = ["--", "--json", "--root", "-h", "-v", "x=y", "🧪", "space value"][
        random() % 8
      ]!;
      const suffix = Array.from({ length: random() % 3 }, () => oddToken);
      const args =
        seed === 1 && caseIndex === 0
          ? ["--version"]
          : choice === 0
            ? [`unknown-${random().toString(16)}`, ...suffix]
            : choice === 1
              ? ["check", "--root", sandbox, ...suffix]
              : choice === 2
                ? ["--root", sandbox, "check", "--json", ...suffix]
                : choice === 3
                  ? ["check", "--json", "--json", ...suffix]
                  : choice === 4
                    ? ["repair", "unknown", ...suffix]
                    : choice === 5
                      ? ["repair", "index", ...suffix]
                      : choice === 6
                        ? ["write", ...suffix]
                        : ["--", "check", "--help", ...suffix];

      let stdout = "";
      let stderr = "";
      const originalStdoutWrite = process.stdout.write.bind(process.stdout);
      const originalStderrWrite = process.stderr.write.bind(process.stderr);
      process.stdout.write = ((chunk: string | Uint8Array) => {
        stdout += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
        return true;
      }) as typeof process.stdout.write;
      process.stderr.write = ((chunk: string | Uint8Array) => {
        stderr += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
        return true;
      }) as typeof process.stderr.write;

      let status: number;
      try {
        status = await runWorkflowCli(args);
      } finally {
        process.stdout.write = originalStdoutWrite;
        process.stderr.write = originalStderrWrite;
      }

      assert.ok(
        [0, 1, 2].includes(status),
        `seed=${seed} boundary=cli-argv-path case=${caseIndex}`,
      );
      assert.equal(
        typeof stdout,
        "string",
        `seed=${seed} boundary=cli-argv-path case=${caseIndex}`,
      );
      assert.equal(
        typeof stderr,
        "string",
        `seed=${seed} boundary=cli-argv-path case=${caseIndex}`,
      );
      if (seed === 1 && caseIndex === 0) {
        assert.equal(status, 0, `seed=${seed} boundary=cli-argv-path case=${caseIndex}`);
        assert.equal(stdout, "workflow v0.1.0\n");
        assert.equal(stderr, "");
      }
    }
  }

  assert.deepEqual(
    await snapshotFiles(sandbox),
    before,
    "adversarial argv must not mutate the repository",
  );
});
