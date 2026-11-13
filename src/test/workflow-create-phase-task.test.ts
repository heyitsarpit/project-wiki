import assert from "node:assert/strict";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  realpath,
  rm,
} from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

import { createCaseRandom } from "../fuzz.js";
import { compareRepositoryText } from "../repository-order.js";
import { runWorkflowCli } from "../workflow-cli.js";
import { analyzePhaseTasksArtifact } from "../workflow-artifacts.js";
import { createTask } from "../workflow-cli/commands/write-create-phase-task.js";
import { readExpectedFixture } from "./helpers/cli-expected.js";

const cli = fileURLToPath(new URL("../workflow-cli.js", import.meta.url));
const inputPath = fileURLToPath(
  new URL(
    "../../test/fixtures/cli/input/create-phase-task.json",
    import.meta.url,
  ),
);
const expectedPath = fileURLToPath(
  new URL(
    "../../test/fixtures/cli/expected/create-phase-task.json",
    import.meta.url,
  ),
);

type FixtureValue = string | { readonly fixture: string };

interface Scenario {
  readonly name: string;
  readonly args: readonly string[];
  readonly files?: Readonly<Record<string, FixtureValue>>;
  readonly values?: Readonly<Record<string, FixtureValue>>;
  readonly stdin?: string;
  readonly lockStateHome?: "file";
}

interface ExpectedScenario {
  readonly name: string;
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly repositoryState: "unchanged" | "changed-files";
  readonly changedFiles?: Readonly<Record<string, FixtureValue>>;
}

type SnapshotEntry =
  | { readonly kind: "directory"; readonly mode: number }
  | { readonly kind: "file"; readonly mode: number; readonly bytes: string }
  | { readonly kind: "symlink"; readonly mode: number; readonly target: string }
  | { readonly kind: "other"; readonly mode: number };

type RepositorySnapshot = Record<string, SnapshotEntry>;

test("workflow create phase/task matches CLI and repository fixtures", async (t) => {
  const input = JSON.parse(await readFile(inputPath, "utf8")) as {
    readonly scenarios: readonly Scenario[];
  };
  const expected = (await readExpectedFixture(expectedPath)) as {
    readonly scenarios: readonly ExpectedScenario[];
  };
  assert.deepEqual(
    input.scenarios.map(({ name }) => name),
    expected.scenarios.map(({ name }) => name),
    "input and expected fixtures must cover the same ordered scenarios",
  );

  for (const [index, scenario] of input.scenarios.entries()) {
    await t.test(scenario.name, async (scenarioTest) => {
      const sandbox = await mkdtemp(
        join(tmpdir(), "workflow-create-phase-task-"),
      );
      const root = join(sandbox, "repository");
      const values = join(sandbox, "values");
      const stateHome = join(
        sandbox,
        scenario.lockStateHome ? "blocked state home" : "state",
      );
      await mkdir(root);
      await mkdir(values);
      await mkdir(join(root, "workflow", "tasks"), { recursive: true });
      await writeFile(join(root, "keep.txt"), "keep this file\n", "utf8");
      await writeFile(join(root, "workflow/spec.index"), "", "utf8");
      await writeFiles(root, scenario.files, inputPath);
      await writeFiles(values, scenario.values, inputPath);
      if (scenario.lockStateHome === "file") {
        await writeFile(stateHome, "lock home must remain a file\n", "utf8");
      }
      scenarioTest.after(async () =>
        rm(sandbox, { recursive: true, force: true }),
      );

      const before = await snapshot(root);
      const canonicalRoot = await realpath(root);
      const args = scenario.args.map((argument) =>
        argument
          .replaceAll("$ROOT", canonicalRoot)
          .replace(/\$VALUE:([^$]+)/g, (_match, path: string) =>
            join(values, path),
          ),
      );
      const result = spawnSync(process.execPath, [cli, ...args], {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, XDG_STATE_HOME: stateHome },
        ...(scenario.stdin !== undefined ? { input: scenario.stdin } : {}),
        timeout: 10_000,
      });
      const golden = expected.scenarios[index]!;
      const normalize = (value: string) =>
        value.replaceAll(sandbox, "$TMP").replaceAll(canonicalRoot, "$ROOT");

      assert.equal(
        result.error,
        undefined,
        result.error?.message ?? "CLI process should spawn",
      );
      assert.equal(
        result.status,
        golden.status,
        `CLI exit status; stderr: ${normalize(result.stderr)}`,
      );
      assert.equal(normalize(result.stdout), golden.stdout, "stdout");
      assert.equal(normalize(result.stderr), golden.stderr, "stderr");

      const after = await snapshot(root);
      if (scenario.name === "task-auto-id-arrays-and-multiline-json") {
        const created = await readFile(
          join(root, "workflow/tasks/Build/P1.task"),
          "utf8",
        );
        assert.ok(
          created.includes(
            "Add creation routes for workflow phases and tasks.\n\n" +
              "            Keep local references file-scoped.",
          ),
        );
        assert.ok(
          created.includes(
            "The task remains valid after writing.\n\n" +
              "            The validator resolves its local parent.",
          ),
        );
      }
      if (golden.repositoryState === "unchanged") {
        assert.deepEqual(
          after,
          before,
          "refused writes preserve every repository path and byte",
        );
      } else {
        const expectedAfter: RepositorySnapshot = { ...before };
        const fileMode = 0o666 & ~process.umask();
        for (const [path, value] of Object.entries(golden.changedFiles ?? {})) {
          const previous = expectedAfter[path];
          expectedAfter[path] = {
            kind: "file",
            mode: previous?.kind === "file" ? previous.mode : fileMode,
            bytes: Buffer.from(
              await fixtureContent(value, expectedPath),
              "utf8",
            ).toString("base64"),
          };
        }
        assert.deepEqual(
          after,
          expectedAfter,
          "only the listed artifact files are changed",
        );
      }
    });
  }
});

test("phase and task create routes each analyze their written artifact once", async (t) => {
  const sandbox = await mkdtemp(
    join(tmpdir(), "workflow-create-codec-counts-"),
  );
  const root = join(sandbox, "repository");
  const stateHome = join(sandbox, "state");
  await mkdir(join(root, "workflow", "tasks", "Build"), { recursive: true });
  await writeFile(join(root, "workflow/spec.index"), "", "utf8");
  for (const name of ["epic.task", "P1.task"]) {
    const source = await readFile(
      new URL(
        `../../test/fixtures/cli/input/create-phase-task/${name}`,
        import.meta.url,
      ),
      "utf8",
    );
    await writeFile(
      join(root, "workflow", "tasks", "Build", name),
      source,
      "utf8",
    );
  }
  const previousStateHome = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = stateHome;
  t.after(async () => {
    if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previousStateHome;
    await rm(sandbox, { recursive: true, force: true });
  });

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
    let layoutParses = 0;
    let schemaDecodes = 0;
    try {
      const status = await runWorkflowCli(args, {
        workflowArtifactCodecObserver: {
          onLayoutParse: (kind) => {
            assert.equal(kind, "phase-tasks");
            layoutParses += 1;
          },
          onSchemaDecode: (kind) => {
            assert.equal(kind, "phase-tasks");
            schemaDecodes += 1;
          },
        },
      });
      return { status, stdout, stderr, layoutParses, schemaDecodes };
    } finally {
      process.stdout.write = originalStdoutWrite;
      process.stderr.write = originalStderrWrite;
    }
  };

  const phase = await invoke([
    "create",
    "phase",
    "--epic",
    "Build",
    "--set",
    "title=Delivery",
    "--root",
    root,
    "--json",
  ]);
  assert.equal(phase.status, 0, phase.stderr);
  assert.equal(phase.layoutParses, 1);
  assert.equal(phase.schemaDecodes, 1);

  const task = await invoke([
    "create",
    "task",
    "--epic",
    "Build",
    "--phase",
    "P1",
    "--set",
    "title=Codec reuse",
    "--set",
    "status=open",
    "--set",
    "priority=high",
    "--root",
    root,
    "--json",
  ]);
  assert.equal(task.status, 0, task.stderr);
  assert.equal(task.layoutParses, 1);
  assert.equal(task.schemaDecodes, 1);
});

test("task creation preserves populated phase semantics across source indentation", async (t) => {
  for (const width of [2, 4]) {
    for (const newId of ["T1", "T3"]) {
      await t.test(
        `${width}-space source inserts ${newId} around existing T2`,
        async (scenario) => {
          const root = await mkdtemp(
            join(tmpdir(), "workflow-create-populated-"),
          );
          scenario.after(async () =>
            rm(root, { recursive: true, force: true }),
          );
          const path = "workflow/tasks/Build/P1.task";
          await mkdir(join(root, "workflow/tasks/Build"), { recursive: true });
          await writeFile(join(root, "workflow/spec.index"), "");
          await writeFile(
            join(root, "workflow/tasks/Build/epic.task"),
            "epic Build\n    title Build\n    status active\n",
          );
          const indent = (depth: number) => " ".repeat(width * depth);
          const original = [
            "phase P1",
            "title Foundation",
            "",
            "tasks",
            `${indent(1)}T2`,
            `${indent(2)}title Existing task`,
            `${indent(2)}status open`,
            `${indent(2)}priority medium`,
            `${indent(2)}description`,
            `${indent(3)}First paragraph.`,
            "",
            `${indent(3)}Second paragraph preserves its meaning.`,
            `${indent(2)}acceptance`,
            `${indent(3)}Existing acceptance survives insertion.`,
            "",
          ].join("\n");
          await writeFile(join(root, path), original);
          const before = analyzePhaseTasksArtifact(original, path);
          assert.deepEqual(before.diagnostics, []);
          await createTask(
            "Build",
            "P1",
            newId,
            new Map([
              ["title", "New task"],
              ["status", "open"],
              ["priority", "high"],
            ]),
            new Map([
              ["description", "New paragraph.\n\nAnother new paragraph."],
              ["acceptance", "New acceptance."],
            ]),
            root,
          );
          const first = analyzePhaseTasksArtifact(
            await readFile(join(root, path), "utf8"),
            path,
          );
          assert.deepEqual(first.diagnostics, []);
          assert.deepEqual(
            first.model.tasks.map(({ id }) => id),
            newId === "T1" ? ["T1", "T2"] : ["T2", "T3"],
          );
          const withoutLine = ({
            line: _line,
            ...task
          }: (typeof first.model.tasks)[number]) => task;
          assert.deepEqual(
            withoutLine(first.model.tasks.find(({ id }) => id === "T2")!),
            withoutLine(before.model.tasks[0]!),
          );
          // A subsequent write sees the formatter's canonical indentation.
          await createTask(
            "Build",
            "P1",
            "T4",
            new Map([
              ["title", "Next task"],
              ["status", "open"],
              ["priority", "low"],
            ]),
            new Map(),
            root,
          );
          const after = analyzePhaseTasksArtifact(
            await readFile(join(root, path), "utf8"),
            path,
          );
          assert.deepEqual(after.diagnostics, []);
          for (const task of first.model.tasks) {
            assert.deepEqual(
              withoutLine(after.model.tasks.find(({ id }) => id === task.id)!),
              withoutLine(task),
            );
          }
        },
      );
    }
  }
});

test("seeded phase/task ID path adversaries refuse before repository writes", async (t) => {
  const invalidIds = [
    "../outside",
    "/tmp/outside",
    "P1/child",
    "T1\\child",
    "🧪",
  ];
  for (const kind of ["phase", "task"] as const) {
    const sandbox = await mkdtemp(
      join(tmpdir(), `workflow-create-${kind}-id-fuzz-`),
    );
    const root = join(sandbox, "repository");
    const stateHome = join(sandbox, "state");
    await mkdir(join(root, "workflow", "tasks", "Build"), { recursive: true });
    await writeFile(join(root, "keep.txt"), "preserve this file\n", "utf8");
    await writeFile(join(root, "workflow/spec.index"), "", "utf8");
    await writeFile(
      join(root, "workflow", "tasks", "Build", "epic.task"),
      "epic Build\n    title Build\n    status active\n",
      "utf8",
    );
    if (kind === "task") {
      await writeFile(
        join(root, "workflow", "tasks", "Build", "P1.task"),
        "phase P1\n    title Foundation\n\n    tasks\n",
        "utf8",
      );
    }
    const before = await snapshot(root);
    t.after(async () => rm(sandbox, { recursive: true, force: true }));

    for (const seed of [1, 24_301]) {
      for (let caseIndex = 0; caseIndex < 4; caseIndex += 1) {
        const id = createCaseRandom(seed, "cli-argv-path", caseIndex).pick(
          invalidIds,
        );
        const args =
          kind === "phase"
            ? [
                "create",
                "phase",
                "--epic",
                "Build",
                "--id",
                id,
                "--set",
                "title=Adversarial phase",
              ]
            : [
                "create",
                "task",
                "--epic",
                "Build",
                "--phase",
                "P1",
                "--id",
                id,
                "--set",
                "title=Adversarial task",
                "--set",
                "status=open",
                "--set",
                "priority=medium",
              ];
        const result = spawnSync(
          process.execPath,
          [cli, ...args, "--root", root],
          {
            cwd: root,
            encoding: "utf8",
            env: { ...process.env, XDG_STATE_HOME: stateHome },
            timeout: 10_000,
          },
        );
        assert.equal(
          result.error,
          undefined,
          result.error?.message ?? "CLI should spawn",
        );
        assert.equal(
          result.status,
          2,
          `seed=${seed} kind=${kind} case=${caseIndex}`,
        );
        assert.equal(
          result.stdout,
          "",
          `seed=${seed} kind=${kind} case=${caseIndex}`,
        );
        assert.match(
          result.stderr,
          kind === "phase" ? /^Invalid phase ID / : /^Invalid task ID /,
          `seed=${seed} kind=${kind} case=${caseIndex}`,
        );
        assert.deepEqual(
          await snapshot(root),
          before,
          `seed=${seed} kind=${kind} case=${caseIndex}`,
        );
      }
    }
  }
});

async function writeFiles(
  root: string,
  files: Readonly<Record<string, FixtureValue>> | undefined,
  fixturePath: string,
): Promise<void> {
  for (const [path, value] of Object.entries(files ?? {})) {
    const target = join(root, ...path.split("/"));
    await mkdir(join(target, ".."), { recursive: true });
    await writeFile(target, await fixtureContent(value, fixturePath), "utf8");
  }
}

async function fixtureContent(
  value: FixtureValue,
  fixturePath: string,
): Promise<string> {
  if (typeof value === "string") return value;
  return readFile(new URL(value.fixture, pathToFileURL(fixturePath)), "utf8");
}

async function snapshot(root: string): Promise<RepositorySnapshot> {
  const entries: RepositorySnapshot = {
    ".": { kind: "directory", mode: (await lstat(root)).mode & 0o777 },
  };

  async function visit(directory: string, prefix = ""): Promise<void> {
    const children = await readdir(directory, { withFileTypes: true });
    children.sort((left, right) =>
      compareRepositoryText(left.name, right.name),
    );
    for (const child of children) {
      const path = prefix ? `${prefix}/${child.name}` : child.name;
      const absolute = join(directory, child.name);
      const details = await lstat(absolute);
      const mode = details.mode & 0o777;
      if (details.isDirectory()) {
        entries[path] = { kind: "directory", mode };
        await visit(absolute, path);
      } else if (details.isSymbolicLink()) {
        entries[path] = {
          kind: "symlink",
          mode,
          target: await readlink(absolute),
        };
      } else if (details.isFile()) {
        entries[path] = {
          kind: "file",
          mode,
          bytes: (await readFile(absolute)).toString("base64"),
        };
      } else {
        entries[path] = { kind: "other", mode };
      }
    }
  }

  await visit(root);
  return entries;
}
