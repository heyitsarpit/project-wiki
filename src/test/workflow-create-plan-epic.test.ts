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
import { readExpectedFixture } from "./helpers/cli-expected.js";

const cli = fileURLToPath(new URL("../workflow-cli.js", import.meta.url));
const inputPath = fileURLToPath(
  new URL(
    "../../test/fixtures/cli/input/create-plan-epic.json",
    import.meta.url,
  ),
);
const expectedPath = fileURLToPath(
  new URL(
    "../../test/fixtures/cli/expected/create-plan-epic.json",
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
  readonly missingPlanDirectory?: boolean;
  readonly missingWorkflowDirectory?: boolean;
}

interface ExpectedScenario {
  readonly name: string;
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly repositoryState: "unchanged" | "created-files";
  readonly createdFiles?: Readonly<Record<string, FixtureValue>>;
  readonly createdDirectories?: readonly string[];
}

type SnapshotEntry =
  | { readonly kind: "directory"; readonly mode: number }
  | { readonly kind: "file"; readonly mode: number; readonly bytes: string }
  | { readonly kind: "symlink"; readonly mode: number; readonly target: string }
  | { readonly kind: "other"; readonly mode: number };

type RepositorySnapshot = Record<string, SnapshotEntry>;

test("workflow create plan/epic matches paired CLI and repository fixtures", async (t) => {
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
        join(tmpdir(), "workflow-create-plan-epic-"),
      );
      const root = join(sandbox, "repository");
      const values = join(sandbox, "values");
      const stateHome = join(
        sandbox,
        scenario.lockStateHome ? "blocked state home" : "state",
      );
      await mkdir(root);
      await mkdir(values);
      if (!scenario.missingWorkflowDirectory) {
        await mkdir(join(root, "workflow"));
        if (!scenario.missingPlanDirectory)
          await mkdir(join(root, "workflow", "plans"));
        await mkdir(join(root, "workflow", "tasks"));
      }
      await writeFile(join(root, "keep.txt"), "keep this file\n", "utf8");
      if (!scenario.missingWorkflowDirectory)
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
      assert.equal(result.status, golden.status, "CLI exit status");
      assert.equal(normalize(result.stdout), golden.stdout, "stdout");
      assert.equal(normalize(result.stderr), golden.stderr, "stderr");

      const after = await snapshot(root);
      if (golden.repositoryState === "unchanged") {
        assert.deepEqual(
          after,
          before,
          "refused writes preserve every repository path and byte",
        );
      } else {
        const expectedAfter: RepositorySnapshot = { ...before };
        const directoryMode = 0o777 & ~process.umask();
        const fileMode = 0o666 & ~process.umask();
        for (const path of golden.createdDirectories ?? []) {
          expectedAfter[path] = { kind: "directory", mode: directoryMode };
        }
        for (const [path, value] of Object.entries(golden.createdFiles ?? {})) {
          expectedAfter[path] = {
            kind: "file",
            mode: fileMode,
            bytes: Buffer.from(
              await fixtureContent(value, expectedPath),
              "utf8",
            ).toString("base64"),
          };
        }
        assert.deepEqual(
          after,
          expectedAfter,
          "only the listed artifact paths are created",
        );
      }
    });
  }
});

test("workflow create reports transaction cleanup warnings in JSON", async (t) => {
  const sandbox = await mkdtemp(
    join(tmpdir(), "workflow-create-cleanup-warning-"),
  );
  const root = join(sandbox, "repository");
  const stateHome = join(sandbox, "state");
  const preload = join(sandbox, "fail-stage-cleanup.mjs");
  await mkdir(root);
  await mkdir(join(root, "workflow", "plans"), { recursive: true });
  await mkdir(join(root, "workflow", "tasks"), { recursive: true });
  await writeFile(join(root, "workflow/spec.index"), "", "utf8");
  await writeFile(
    preload,
    [
      'import fs from "node:fs/promises";',
      'import { syncBuiltinESMExports } from "node:module";',
      "const originalRm = fs.rm.bind(fs);",
      "fs.rm = async (path, options) => {",
      '  if (String(path).endsWith(".tmp")) {',
      '    const error = new Error("fixture refused stage cleanup");',
      '    error.code = "EACCES";',
      "    throw error;",
      "  }",
      "  return originalRm(path, options);",
      "};",
      "syncBuiltinESMExports();",
      "",
    ].join("\n"),
    "utf8",
  );
  t.after(async () => rm(sandbox, { recursive: true, force: true }));

  const result = spawnSync(
    process.execPath,
    [
      cli,
      "create",
      "plan",
      "--id",
      "CleanupWarning",
      "--set",
      "title=Cleanup warning",
      "--file",
      "goal=-",
      "--root",
      root,
      "--json",
    ],
    {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        NODE_OPTIONS:
          `${process.env.NODE_OPTIONS ?? ""} --import=${preload}`.trim(),
        XDG_STATE_HOME: stateHome,
      },
      input: "Record cleanup status.\n",
      timeout: 10_000,
    },
  );

  assert.equal(
    result.error,
    undefined,
    result.error?.message ?? "CLI process should spawn",
  );
  assert.equal(result.status, 0, "committed creation remains successful");
  assert.equal(result.stderr, "");
  const output = JSON.parse(result.stdout) as {
    readonly ok: boolean;
    readonly warnings?: readonly string[];
  };
  assert.equal(output.ok, true);
  assert.equal(output.warnings?.length, 1);
  assert.match(
    output.warnings?.[0] ?? "",
    /could not remove stage .*fixture refused stage cleanup/,
  );
  assert.equal(
    await readFile(
      join(root, "workflow", "plans", "CleanupWarning.plan"),
      "utf8",
    ),
    "plan CleanupWarning\ntitle   Cleanup warning\ngoal\n    Record cleanup status.\n",
  );
  const humanResult = spawnSync(
    process.execPath,
    [
      cli,
      "create",
      "plan",
      "--id",
      "CleanupWarningHuman",
      "--set",
      "title=Cleanup warning human",
      "--file",
      "goal=-",
      "--root",
      root,
    ],
    {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        NODE_OPTIONS:
          `${process.env.NODE_OPTIONS ?? ""} --import=${preload}`.trim(),
        XDG_STATE_HOME: stateHome,
      },
      input: "Record cleanup status.\n",
      timeout: 10_000,
    },
  );
  assert.equal(
    humanResult.error,
    undefined,
    humanResult.error?.message ?? "CLI should spawn",
  );
  assert.equal(humanResult.status, 0, "committed creation remains successful");
  assert.equal(
    humanResult.stdout,
    "Created plan @plan.CleanupWarningHuman at workflow/plans/CleanupWarningHuman.plan.\n",
  );
  assert.match(
    humanResult.stderr,
    /^Warning: Committed file transaction, but could not remove stage .*fixture refused stage cleanup\n$/,
  );
  const stageFiles = (await readdir(join(root, "workflow", "plans"))).filter(
    (name) => name.endsWith(".tmp"),
  );
  assert.equal(
    stageFiles.length,
    2,
    "injected cleanup failures leave stages for diagnosis",
  );
});

test("seeded plan ID path adversaries exit before any repository write", async (t) => {
  const sandbox = await mkdtemp(
    join(tmpdir(), "workflow-create-plan-id-fuzz-"),
  );
  const root = join(sandbox, "repository");
  const stateHome = join(sandbox, "state");
  await mkdir(root);
  await mkdir(join(root, "workflow", "plans"), { recursive: true });
  await mkdir(join(root, "workflow", "tasks"), { recursive: true });
  await writeFile(join(root, "keep.txt"), "preserve this file\n", "utf8");
  await writeFile(join(root, "workflow/spec.index"), "", "utf8");
  t.after(async () => rm(sandbox, { recursive: true, force: true }));
  const before = await snapshot(sandbox);
  const invalidIds = [
    ".",
    "..",
    "../outside",
    "/tmp/outside",
    "a/b",
    "a\\b",
    "🧪",
  ];

  for (const seed of [1, 24_301, 12_648_430]) {
    for (let caseIndex = 0; caseIndex < 4; caseIndex += 1) {
      const id = createCaseRandom(seed, "cli-argv-path", caseIndex).pick(
        invalidIds,
      );
      const result = spawnSync(
        process.execPath,
        [
          cli,
          "create",
          "plan",
          "--id",
          id,
          "--set",
          "title=Adversarial path",
          "--file",
          "goal=-",
          "--root",
          root,
        ],
        {
          cwd: root,
          encoding: "utf8",
          env: { ...process.env, XDG_STATE_HOME: stateHome },
          input: "Must never be written.\n",
          timeout: 10_000,
        },
      );
      assert.equal(
        result.error,
        undefined,
        result.error?.message ?? "CLI process should spawn",
      );
      assert.equal(
        result.status,
        2,
        `seed=${seed} boundary=cli-argv-path case=${caseIndex}`,
      );
      assert.equal(
        result.stdout,
        "",
        `seed=${seed} boundary=cli-argv-path case=${caseIndex}`,
      );
      assert.match(
        result.stderr,
        /^Invalid plan ID /,
        `seed=${seed} boundary=cli-argv-path case=${caseIndex}`,
      );
      assert.deepEqual(
        await snapshot(sandbox),
        before,
        `seed=${seed} boundary=cli-argv-path case=${caseIndex}`,
      );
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
