import assert from "node:assert/strict";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  realpath,
  rm,
  symlink,
} from "node:fs/promises";
import { readExpectedFixture } from "./helpers/cli-expected.js";
import { writeFile } from "./helpers/index-file.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

import { compareRepositoryText } from "../repository-order.js";
import { runWorkflowCli } from "../workflow-cli.js";
import { CLI_NAME } from "../workflow-cli/program.js";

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
  "query-spec-list",
  "query-spec-show",
  "query-spec-references",
  "query-list-task-filter-ready",
  "query-list-invalid-option",
  "query-list-epic-task-filter",
  "query-graph-queries",
  "query-invalid-repository-json",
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
  "repair-format-write-all",
  "repair-format-wrap120",
  "repair-format-plan-wrap120",
  "repair-format-check-needed",
  "repair-format-target-scope",
  "repair-format-refuse-no-partial",
  "repair-format-refuse-symlink",
  "repair-index-missing-dry-run",
  "repair-index-missing-write-idempotent",
  "repair-index-stale-dry-run",
  "repair-index-stale-write",
  "repair-index-write-sorted-idempotent",
  "repair-index-duplicate-no-partial",
  "repair-index-refuse-symlink",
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
      args?: string[];
      runs?: string[][];
      files?: Record<string, string | { fixture: string }>;
      selectedFiles?: Record<string, string | { fixture: string }>;
      fileModes?: Record<string, number>;
      symlinks?: Record<string, string>;
      locales?: string[];
    };
    const golden = (await readExpectedFixture(expected)) as {
      status?: number;
      stdout?: string;
      stdoutContains?: string[];
      stderr?: string;
      stdoutJson?: Record<string, unknown>;
      stdoutJsonAbsent?: string[];
      stderrNonEmpty?: boolean;
      stderrContains?: string[];
      results?: Array<{
        status: number;
        stdout?: string;
        stdoutContains?: string[];
        stderr?: string;
        stdoutJson?: Record<string, unknown>;
        stdoutJsonAbsent?: string[];
        stderrNonEmpty?: boolean;
        stderrContains?: string[];
      }>;
      repositoryState?: "unchanged";
      finalFiles?: Record<string, string | { fixture: string }>;
      finalFileModes?: Record<string, number>;
      maxLineLength?: number;
    };
    const sandbox = await mkdtemp(join(tmpdir(), "workflow-cli-dispatch-"));
    const cwd = join(sandbox, "cwd");
    const selectedRoot = join(sandbox, "selected-root");
    const sentinel = join(cwd, "keep.txt");
    const original = "preserve this repository file\n";
    t.after(async () => rm(sandbox, { recursive: true, force: true }));

    const resetScenario = async () => {
      await rm(cwd, { recursive: true, force: true });
      await rm(selectedRoot, { recursive: true, force: true });
      await mkdir(cwd);
      await mkdir(selectedRoot);
      await writeFile(sentinel, original, "utf8");
      await writeScenarioFiles(cwd, scenario.files, input);
      await writeScenarioFiles(selectedRoot, scenario.selectedFiles, input);
      await writeScenarioModes(cwd, scenario.fileModes);
      await writeScenarioSymlinks(cwd, scenario.symlinks);
    };

    await resetScenario();
    const beforeCwd = await snapshotFiles(cwd);
    const beforeSelectedRoot = await snapshotFiles(selectedRoot);

    const canonicalRoot = await realpath(cwd);
    const canonicalSelectedRoot = await realpath(selectedRoot);
    const invocations = scenario.runs ?? [scenario.args ?? []];
    const expectedRuns = golden.results ?? [golden];
    const formatterFiles = new Set<string>();
    assert.equal(
      invocations.length,
      expectedRuns.length,
      "fixture invocation/result counts match",
    );
    for (const [localeIndex, locale] of (
      scenario.locales ?? [undefined]
    ).entries()) {
      if (localeIndex > 0) await resetScenario();
      for (const [invocationIndex, invocation] of invocations.entries()) {
        const args = invocation
          .map((arg) => arg.replaceAll("$ROOT", canonicalRoot))
          .map((arg) =>
            arg.replaceAll("$SELECTED_ROOT", canonicalSelectedRoot),
          );
        const expectedRun = expectedRuns[invocationIndex]!;
        const env = {
          ...process.env,
          XDG_STATE_HOME: join(sandbox, "state"),
          ...(locale ? { LANG: locale, LC_ALL: locale } : {}),
        };
        const result = spawnSync(process.execPath, [cli, ...args], {
          cwd,
          encoding: "utf8",
          env,
        });

        assert.equal(
          result.status,
          expectedRun.status,
          `exit status for invocation ${invocationIndex + 1} under ${locale ?? "host locale"}`,
        );
        if (expectedRun.stdout !== undefined) {
          const expectedStdout = expectedRun.stdout
            .replaceAll("$ROOT", canonicalRoot)
            .replaceAll("$SELECTED_ROOT", canonicalSelectedRoot);
          assert.equal(
            result.stdout,
            expectedStdout,
            `stdout under ${locale ?? "host locale"}`,
          );
        }
        for (const expectedText of expectedRun.stdoutContains ?? []) {
          const text = expectedText
            .replaceAll("$ROOT", canonicalRoot)
            .replaceAll("$SELECTED_ROOT", canonicalSelectedRoot);
          assert.ok(
            result.stdout.includes(text),
            `stdout contains ${JSON.stringify(text)}`,
          );
        }
        if (expectedRun.stderr !== undefined) {
          const expectedStderr = expectedRun.stderr
            .replaceAll("$ROOT", canonicalRoot)
            .replaceAll("$SELECTED_ROOT", canonicalSelectedRoot);
          assert.equal(
            result.stderr,
            expectedStderr,
            `stderr under ${locale ?? "host locale"}`,
          );
        }
        if (expectedRun.stderrNonEmpty)
          assert.ok(result.stderr.length > 0, "error output is present");
        for (const expectedText of expectedRun.stderrContains ?? []) {
          const text = expectedText
            .replaceAll("$ROOT", canonicalRoot)
            .replaceAll("$SELECTED_ROOT", canonicalSelectedRoot);
          assert.ok(
            result.stderr.includes(text),
            `stderr contains ${JSON.stringify(text)}`,
          );
        }
        if (expectedRun.stdoutJson) {
          const actualJson = JSON.parse(result.stdout) as Record<
            string,
            unknown
          >;
          if (golden.maxLineLength !== undefined) {
            const files = actualJson.files;
            if (Array.isArray(files))
              for (const file of files)
                if (typeof file === "string") formatterFiles.add(file);
          }
          for (const [key, value] of Object.entries(expectedRun.stdoutJson)) {
            assert.deepEqual(
              actualJson[key],
              value,
              `JSON stdout field ${key}`,
            );
          }
          for (const key of expectedRun.stdoutJsonAbsent ?? []) {
            assert.equal(key in actualJson, false, `JSON stdout omits ${key}`);
          }
        }
      }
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
    if (golden.finalFiles) {
      await assertFinalRepositoryState(cwd, beforeCwd, golden, expected);
    }
    if (golden.maxLineLength !== undefined) {
      const checkedFiles = new Set([
        ...Object.keys(golden.finalFiles ?? {}),
        ...formatterFiles,
      ]);
      for (const relativePath of checkedFiles) {
        const actual = await readFile(join(cwd, relativePath), "utf8");
        const physicalLines = actual.split(/\r?\n/);
        assert.ok(
          physicalLines.every((line) => line.length <= golden.maxLineLength!),
          `${relativePath} has a physical line over ${golden.maxLineLength} columns: ${Math.max(...physicalLines.map((line) => line.length))}`,
        );
      }
    }
    assert.ok(
      actualRoot.includes("keep.txt"),
      "isolated cwd must contain its sentinel",
    );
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
        : await readFile(
            new URL(value.fixture, pathToFileURL(inputPath)),
            "utf8",
          );
    await writeFile(target, content, "utf8");
  }
}

async function writeScenarioModes(
  root: string,
  modes: Record<string, number> | undefined,
) {
  for (const [relativePath, mode] of Object.entries(modes ?? {})) {
    await chmod(join(root, relativePath), mode);
  }
}

async function writeScenarioSymlinks(
  root: string,
  links: Record<string, string> | undefined,
) {
  for (const [relativePath, target] of Object.entries(links ?? {})) {
    const linkPath = join(root, relativePath);
    await mkdir(join(linkPath, ".."), { recursive: true });
    await symlink(target, linkPath);
  }
}

type SnapshotEntry =
  | { readonly kind: "directory"; readonly mode: number }
  | { readonly kind: "file"; readonly mode: number; readonly bytes: string }
  | {
      readonly kind: "symlink";
      readonly mode: number;
      readonly target: string;
    };

async function snapshotFiles(
  root: string,
): Promise<Record<string, SnapshotEntry>> {
  const files: Record<string, SnapshotEntry> = {};
  async function visit(directory: string, prefix = ""): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => compareRepositoryText(left.name, right.name));
    for (const entry of entries) {
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolutePath = join(directory, entry.name);
      const details = await lstat(absolutePath);
      if (details.isSymbolicLink()) {
        files[relativePath] = {
          kind: "symlink",
          mode: details.mode & 0o777,
          target: await readlink(absolutePath),
        };
      } else if (details.isDirectory()) {
        files[relativePath] = { kind: "directory", mode: details.mode & 0o777 };
        await visit(absolutePath, relativePath);
      } else if (details.isFile()) {
        files[relativePath] = {
          kind: "file",
          mode: details.mode & 0o777,
          bytes: (await readFile(absolutePath)).toString("base64"),
        };
      }
    }
  }
  await visit(root);
  return files;
}

async function assertFinalRepositoryState(
  root: string,
  before: Record<string, SnapshotEntry>,
  expected: {
    finalFiles?: Record<string, string | { fixture: string }>;
    finalFileModes?: Record<string, number>;
  },
  expectedPath: string,
): Promise<void> {
  const after = await snapshotFiles(root);
  const changedPaths = new Set(Object.keys(expected.finalFiles ?? {}));
  if (changedPaths.has("workflow/spec.index") && !before.workflow)
    changedPaths.add("workflow");
  for (const [relativePath, value] of Object.entries(
    expected.finalFiles ?? {},
  )) {
    const content =
      typeof value === "string"
        ? value
        : await readFile(
            new URL(value.fixture, pathToFileURL(expectedPath)),
            "utf8",
          );
    const actual = after[relativePath];
    assert.ok(
      actual && actual.kind === "file",
      `${relativePath} is a regular file`,
    );
    assert.equal(
      actual.bytes,
      Buffer.from(content, "utf8").toString("base64"),
      relativePath,
    );
    const expectedMode =
      expected.finalFileModes?.[relativePath] ?? before[relativePath]?.mode;
    if (expectedMode !== undefined)
      assert.equal(actual.mode, expectedMode, `${relativePath} mode`);
  }
  const beforeUntouched = Object.fromEntries(
    Object.entries(before).filter(([path]) => !changedPaths.has(path)),
  );
  const afterUntouched = Object.fromEntries(
    Object.entries(after).filter(([path]) => !changedPaths.has(path)),
  );
  assert.deepEqual(
    afterUntouched,
    beforeUntouched,
    "all unlisted filesystem state is unchanged",
  );
}

test("workflow CLI seeded argv adversaries keep bounded exit codes and preserve repositories", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "workflow-cli-argv-fuzz-"));
  const stateHome = await mkdtemp(join(tmpdir(), "workflow-cli-argv-state-"));
  const previousStateHome = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = stateHome;
  t.after(async () => {
    if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previousStateHome;
    await rm(stateHome, { recursive: true, force: true });
    await rm(sandbox, { recursive: true, force: true });
  });
  const sentinel = join(sandbox, "keep.txt");
  await writeFile(sentinel, "preserve this repository file\n", "utf8");
  const before = await snapshotFiles(sandbox);

  for (const seed of [1, 24301, 12648430]) {
    let state = seed >>> 0;
    const random = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state;
    };
    for (let caseIndex = 0; caseIndex < 64; caseIndex += 1) {
      const choice = random() % 8;
      const oddToken = [
        "--",
        "--json",
        "--root",
        "-h",
        "-v",
        "x=y",
        "🧪",
        "space value",
      ][random() % 8]!;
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
                    ? ["migrate", "unknown", ...suffix]
                    : choice === 5
                      ? ["index", "--dry-run", "--root", sandbox, ...suffix]
                      : choice === 6
                        ? ["create", ...suffix]
                        : ["--", "check", "--help", ...suffix];

      let stdout = "";
      let stderr = "";
      const originalStdoutWrite = process.stdout.write.bind(process.stdout);
      const originalStderrWrite = process.stderr.write.bind(process.stderr);
      process.stdout.write = ((chunk: string | Uint8Array) => {
        stdout +=
          typeof chunk === "string"
            ? chunk
            : Buffer.from(chunk).toString("utf8");
        return true;
      }) as typeof process.stdout.write;
      process.stderr.write = ((chunk: string | Uint8Array) => {
        stderr +=
          typeof chunk === "string"
            ? chunk
            : Buffer.from(chunk).toString("utf8");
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
        assert.equal(
          status,
          0,
          `seed=${seed} boundary=cli-argv-path case=${caseIndex}`,
        );
        assert.equal(stdout, `${CLI_NAME} v0.1.0\n`);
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

test("format CLI reports committed backup cleanup warnings without hiding recovery files", async (t) => {
  const stateHome = await mkdtemp(
    join(tmpdir(), "workflow-cli-cleanup-warning-state-"),
  );
  const previousStateHome = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = stateHome;
  const jsonRoot = await mkdtemp(
    join(tmpdir(), "workflow-cli-cleanup-warning-json-"),
  );
  const humanRoot = await mkdtemp(
    join(tmpdir(), "workflow-cli-cleanup-warning-human-"),
  );
  t.after(async () => {
    if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previousStateHome;
    await rm(stateHome, { recursive: true, force: true });
    await rm(jsonRoot, { recursive: true, force: true });
    await rm(humanRoot, { recursive: true, force: true });
  });

  const source = await readFile(
    new URL("../../test/fixtures/input/actor-lifecycle.spec", import.meta.url),
    "utf8",
  );
  for (const root of [jsonRoot, humanRoot]) {
    await mkdir(join(root, "specs"));
    await writeFile(join(root, "specs/Actor.spec"), source, "utf8");
  }

  const invoke = async (args: readonly string[]) => {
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
      const status = await runWorkflowCli(args, {
        repairTransactionOptions: {
          removeBackup: async () => {
            throw new Error("injected backup cleanup failure");
          },
        },
      });
      return { status, stdout, stderr };
    } finally {
      process.stdout.write = originalStdoutWrite;
      process.stderr.write = originalStderrWrite;
    }
  };

  const json = await invoke([
    "format",
    "--write",
    "--json",
    "--root",
    jsonRoot,
  ]);
  assert.equal(json.status, 0);
  assert.equal(json.stderr, "");
  const result = JSON.parse(json.stdout) as {
    warnings?: string[];
    written?: boolean;
  };
  assert.equal(result.written, true);
  assert.equal(result.warnings?.length, 1);
  assert.match(
    result.warnings![0]!,
    /Committed specs\/Actor\.spec, but could not remove backup/,
  );
  const jsonBackup = (await readdir(join(jsonRoot, "specs"))).find((name) =>
    name.endsWith(".bak"),
  );
  assert.ok(jsonBackup, "JSON invocation retains a visible recovery backup");
  assert.equal(
    await readFile(join(jsonRoot, "specs", jsonBackup), "utf8"),
    source,
  );

  const human = await invoke(["format", "--write", "--root", humanRoot]);
  assert.equal(human.status, 0);
  assert.equal(human.stdout, "Formatted 1 file.\n");
  assert.match(
    human.stderr,
    /Warning: Committed specs\/Actor\.spec, but could not remove backup/,
  );
  const humanBackup = (await readdir(join(humanRoot, "specs"))).find((name) =>
    name.endsWith(".bak"),
  );
  assert.ok(humanBackup, "human invocation retains a visible recovery backup");
  assert.equal(
    await readFile(join(humanRoot, "specs", humanBackup), "utf8"),
    source,
  );
});

test("index dry run refuses a target race and preserves the competing index bytes", async (t) => {
  const stateHome = await mkdtemp(
    join(tmpdir(), "workflow-cli-index-race-state-"),
  );
  const previousStateHome = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = stateHome;
  const root = await mkdtemp(join(tmpdir(), "workflow-cli-index-race-"));
  t.after(async () => {
    if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previousStateHome;
    await rm(stateHome, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  });

  const spec = await readFile(
    new URL(
      "../../test/fixtures/expected/qualified-references.spec",
      import.meta.url,
    ),
    "utf8",
  );
  await mkdir(join(root, "src"));
  await writeFile(join(root, "src/Existing.spec"), spec, "utf8");
  const indexPath = join(root, "workflow/spec.index");
  await writeFile(indexPath, "specs/Removed.spec\n", "utf8");
  const competingIndex = "concurrent writer's index\n";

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
  let status: number;
  try {
    status = await runWorkflowCli(
      ["index", "--dry-run", "--json", "--root", root],
      {
        repairIndexSnapshot: async () =>
          writeFile(indexPath, competingIndex, "utf8"),
      },
    );
  } finally {
    process.stdout.write = originalStdoutWrite;
    process.stderr.write = originalStderrWrite;
  }

  assert.equal(status, 1);
  assert.equal(stdout, "", "a stale preview is never printed");
  assert.equal(stderr, "File changed after preflight: workflow/spec.index\n");
  assert.equal(await readFile(indexPath, "utf8"), competingIndex);
  assert.equal(await readFile(join(root, "src/Existing.spec"), "utf8"), spec);
  assert.deepEqual(
    (await readdir(root)).filter(
      (path) => path.endsWith(".tmp") || path.endsWith(".bak"),
    ),
    [],
  );
});
