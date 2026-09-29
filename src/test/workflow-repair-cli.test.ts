import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { cleanupTombstones } from "../workflow-mutations.js";
import { migrateSpecReferences } from "../spec-reference-migration.js";

const cli = fileURLToPath(new URL("../workflow-cli.js", import.meta.url));
const fixtureRoot = fileURLToPath(
  new URL("../../test/fixtures/cli/", import.meta.url),
);
type RepairResult =
  | Awaited<ReturnType<typeof cleanupTombstones>>
  | Awaited<ReturnType<typeof migrateSpecReferences>>;

interface CliOutput {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

interface TestContext {
  readonly sandbox: string;
  readonly root: string;
  readonly cwd: string;
  readonly stateHome: string;
}

function fixture(path: string): string {
  return join(fixtureRoot, path);
}

async function copyTree(source: string, destination: string): Promise<void> {
  await mkdir(destination, { recursive: true });
  const entries = await readdir(source, { withFileTypes: true });
  for (const entry of entries) {
    const sourcePath = join(source, entry.name);
    const destinationPath = join(destination, entry.name);
    if (entry.isDirectory()) {
      await copyTree(sourcePath, destinationPath);
    } else if (entry.isFile()) {
      await mkdir(dirname(destinationPath), { recursive: true });
      await writeFile(destinationPath, await readFile(sourcePath));
    } else if (entry.isSymbolicLink()) {
      await mkdir(dirname(destinationPath), { recursive: true });
      await symlink(await readlink(sourcePath), destinationPath);
    }
  }
}

async function snapshotFiles(root: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  async function visit(directory: string, prefix = ""): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((left, right) =>
      left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
    );
    for (const entry of entries) {
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolutePath = join(directory, entry.name);
      if (entry.isDirectory()) {
        await visit(absolutePath, relativePath);
      } else if (entry.isSymbolicLink()) {
        files[relativePath] = `symlink:${await readlink(absolutePath)}`;
      } else if (entry.isFile()) {
        files[relativePath] = `file:${await readFile(absolutePath, "utf8")}`;
      }
    }
  }
  await visit(root);
  return files;
}

async function createContext(
  t: { after(callback: () => void | Promise<void>): void },
  repositoryFixture: string,
): Promise<TestContext> {
  const sandbox = await mkdtemp(join(tmpdir(), "workflow-repair-cli-"));
  t.after(async () => rm(sandbox, { recursive: true, force: true }));
  const root = join(sandbox, "repo");
  const cwd = join(sandbox, "cwd");
  const stateHome = join(sandbox, "state");
  await copyTree(fixture(`input/${repositoryFixture}`), root);
  await mkdir(cwd, { recursive: true });
  await mkdir(stateHome, { recursive: true });
  await writeFile(
    join(cwd, "keep.txt"),
    "leave the invocation directory alone\n",
    "utf8",
  );
  return { sandbox, root: await realpath(root), cwd, stateHome };
}

async function createOracleRoot(
  sandbox: string,
  repositoryFixture: string,
): Promise<{ readonly root: string; readonly stateHome: string }> {
  const root = join(sandbox, "oracle-repo");
  const stateHome = join(sandbox, "oracle-state");
  await copyTree(fixture(`input/${repositoryFixture}`), root);
  await mkdir(stateHome, { recursive: true });
  return { root, stateHome };
}

async function withStateHome<A>(
  stateHome: string,
  operation: () => Promise<A>,
): Promise<A> {
  const previous = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = stateHome;
  try {
    return await operation();
  } finally {
    if (previous === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previous;
  }
}

function runCli(
  context: TestContext,
  args: readonly string[],
  stateHome = context.stateHome,
): CliOutput {
  const resolvedArgs = args.map((arg) => arg.replaceAll("$ROOT", context.root));
  const result = spawnSync(process.execPath, [cli, ...resolvedArgs], {
    cwd: context.cwd,
    encoding: "utf8",
    env: { ...process.env, XDG_STATE_HOME: stateHome },
  });
  assert.equal(
    result.error,
    undefined,
    result.error?.message ?? "failed to spawn CLI",
  );
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

function jsonOutput(
  command: string,
  root: string,
  result: RepairResult,
): CliOutput {
  const ok = result.diagnostics.length === 0;
  const resultFields = {
    ...result,
    diagnostics: result.diagnostics.map(
      ({ code, filePath, line, message }) => ({
        code,
        filePath,
        line,
        message,
      }),
    ),
  };
  Reflect.deleteProperty(resultFields, "removedTaskCount");
  return {
    status: ok ? 0 : 1,
    stdout: `${JSON.stringify({ ok, command, root, ...resultFields })}\n`,
    stderr: "",
  };
}

function assertCliOutput(
  actual: CliOutput,
  expected: CliOutput,
  label: string,
): void {
  assert.equal(actual.status, expected.status, `${label}: exit status`);
  assert.equal(actual.stdout, expected.stdout, `${label}: stdout`);
  assert.equal(actual.stderr, expected.stderr, `${label}: stderr`);
}

async function cleanupOracle(
  context: TestContext,
  repositoryFixture: string,
  dryRun = false,
): Promise<RepairResult> {
  const oracle = await createOracleRoot(context.sandbox, repositoryFixture);
  return withStateHome(oracle.stateHome, () =>
    cleanupTombstones(oracle.root, dryRun ? { dryRun: true } : {}),
  );
}

async function migrationOracle(
  context: TestContext,
  repositoryFixture: string,
  dryRun = false,
): Promise<RepairResult> {
  const oracle = await createOracleRoot(context.sandbox, repositoryFixture);
  return withStateHome(oracle.stateHome, () =>
    migrateSpecReferences(oracle.root, dryRun ? { dryRun: true } : {}),
  );
}

function checkOutput(root: string): CliOutput {
  return {
    status: 0,
    stdout: `${JSON.stringify({ ok: true, command: "check", root, diagnostics: [] })}\n`,
    stderr: "",
  };
}

test("workflow repair format supports two- and four-space indentation in check and write modes", async (t) => {
  const context = await createContext(t, "repair-cleanup-repository");
  const help = runCli(context, ["repair", "format", "--help"]);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /--indent-width choice/);
  assert.match(help.stdout, /choices: 2, 4/);
  const planPath = join(context.root, "workflow/plans/Workflow.plan");
  const specPath = join(context.root, "specs/cleanup.spec");
  const markdownPath = join(context.root, "notes.md");
  const phasePath = join(context.root, "workflow/tasks/Demo/P1.task");
  const fence = String.fromCharCode(96).repeat(3);
  const formattingFixture = await readFile(
    new URL(
      "../../test/fixtures/input/workflow-formatting.spec",
      import.meta.url,
    ),
    "utf8",
  );
  const specSource = formattingFixture.replace(
    "spec WorkflowFormatting",
    "spec CleanupSpec",
  );
  const markdownSource = [
    "# Unrelated note",
    "",
    fence + "spec",
    ...specSource
      .replace("spec CleanupSpec", "spec CleanupNote")
      .trimEnd()
      .split("\n"),
    fence,
    "",
  ].join("\n");
  await writeFile(specPath, specSource, "utf8");
  await writeFile(markdownPath, markdownSource, "utf8");

  const writeTwo = runCli(context, [
    "repair",
    "format",
    "--write",
    "--indent-width",
    "2",
    "--root",
    "$ROOT",
  ]);
  assert.equal(writeTwo.status, 0, writeTwo.stderr);
  const planTwo = await readFile(planPath, "utf8");
  const specTwo = await readFile(specPath, "utf8");
  const markdownTwo = await readFile(markdownPath, "utf8");
  const phaseTwo = await readFile(phasePath, "utf8");
  assert.match(planTwo, /^  O1  /m);
  assert.match(specTwo, /^  R1  Stable claim identity$/m);
  assert.ok(markdownTwo.includes("\n  R1  Stable claim identity"));
  assert.match(phaseTwo, /^  T1$/m);
  assert.ok(
    [planTwo, specTwo, markdownTwo, phaseTwo].every((source) =>
      source.split(/\r?\n/).every((line) => line.length <= 100),
    ),
  );

  assert.equal(
    runCli(context, [
      "repair",
      "format",
      "--check",
      "--indent-width",
      "2",
      "--root",
      "$ROOT",
    ]).status,
    0,
  );
  assert.equal(
    runCli(context, [
      "repair",
      "format",
      "--check",
      "--indent-width",
      "4",
      "--root",
      "$ROOT",
    ]).status,
    1,
  );

  const writeDefault = runCli(context, [
    "repair",
    "format",
    "--write",
    "--root",
    "$ROOT",
  ]);
  assert.equal(writeDefault.status, 0, writeDefault.stderr);
  assert.match(await readFile(planPath, "utf8"), /^    O1  /m);
  assert.equal(
    runCli(context, [
      "repair",
      "format",
      "--check",
      "--indent-width",
      "4",
      "--root",
      "$ROOT",
    ]).status,
    0,
  );
  const writeFour = runCli(context, [
    "repair",
    "format",
    "--write",
    "--indent-width",
    "4",
    "--root",
    "$ROOT",
  ]);
  assert.equal(writeFour.status, 0, writeFour.stderr);
  assert.match(await readFile(planPath, "utf8"), /^    O1  /m);
  assert.equal(
    runCli(context, ["repair", "format", "--check", "--root", "$ROOT"]).status,
    0,
  );

  const invalidWidth = runCli(context, [
    "repair",
    "format",
    "--check",
    "--indent-width",
    "3",
    "--root",
    "$ROOT",
  ]);
  assert.equal(invalidWidth.status, 2);
  assert.match(invalidWidth.stderr, /indent-width/i);
});

test("targeted format write preserves exact CLI refusal for an unselected malformed Phase Task", async (t) => {
  const context = await createContext(t, "repair-cleanup-repository");
  const selectedPath = join(context.root, "specs/cleanup.spec");
  const phasePath = join(context.root, "workflow/tasks/Demo/P1.task");
  const selectedSource = `${(await readFile(selectedPath, "utf8")).trimEnd()}\n\n`;
  const phaseLine = "            UNKNOWN retained workflow diagnostic";
  const phaseSource = [
    "phase P1",
    "    title Foundation",
    "    tasks",
    "        T1",
    "            title Broken admission",
    "            status open",
    "            priority high",
    phaseLine,
    "",
  ].join("\n");
  await writeFile(selectedPath, selectedSource, "utf8");
  await writeFile(phasePath, phaseSource, "utf8");
  const before = await snapshotFiles(context.root);

  const result = runCli(context, [
    "repair",
    "format",
    "--write",
    "specs/cleanup.spec",
    "--root",
    "$ROOT",
    "--json",
  ]);

  assert.deepEqual(result, {
    status: 1,
    stdout: "",
    stderr:
      "workflow/tasks/Demo/P1.task:8: UNKNOWN_TASK_FIELD: Unrecognized task field: UNKNOWN.\n",
  });
  assert.deepEqual(await snapshotFiles(context.root), before);
});

async function assertInvocationCwdUnchanged(
  context: TestContext,
): Promise<void> {
  assert.deepEqual(await snapshotFiles(context.cwd), {
    "keep.txt": "file:leave the invocation directory alone\n",
  });
}

test("repair JSON keeps the established diagnostic fields while service results retain spans", async (t) => {
  const context = await createContext(t, "repair-cleanup-repository");
  const markdownPath = join(context.root, "docs", "Broken.md");
  const markdownSource =
    "# Notes\r\n\r\n```spec\r\nspec Broken\r\nstatus proposed\r\n```\r\n";
  await mkdir(dirname(markdownPath), { recursive: true });
  await writeFile(markdownPath, markdownSource, "utf8");

  const result = await withStateHome(context.stateHome, () =>
    cleanupTombstones(context.root, { dryRun: true }),
  );
  const diagnostic = result.diagnostics.find(
    ({ code, filePath }) =>
      code === "METADATA_CARDINALITY" && filePath === "docs/Broken.md",
  );
  assert.ok(diagnostic);
  assert.ok(diagnostic.start !== undefined && diagnostic.end !== undefined);
  assert.equal(
    markdownSource.slice(diagnostic.start, diagnostic.end),
    markdownSource.split(/\r?\n/)[diagnostic.line - 1],
  );

  const actual = runCli(context, [
    "repair",
    "cleanup",
    "--dry-run",
    "--root",
    "$ROOT",
    "--json",
  ]);
  assert.equal(actual.status, 1);
  assert.equal(actual.stderr, "");
  const response = JSON.parse(actual.stdout) as {
    diagnostics: readonly Record<string, unknown>[];
  };
  const responseDiagnostics = response.diagnostics.filter(
    ({ filePath }) => filePath === "docs/Broken.md",
  );
  assert.ok(responseDiagnostics.length > 0);
  for (const responseDiagnostic of responseDiagnostics)
    assert.deepEqual(Object.keys(responseDiagnostic).sort(), [
      "code",
      "filePath",
      "line",
      "message",
    ]);
});

test("workflow repair cleanup --dry-run previews removals and leaves the repository unchanged", async (t) => {
  const context = await createContext(t, "repair-cleanup-repository");
  const before = await snapshotFiles(context.root);
  const oracle = await cleanupOracle(
    context,
    "repair-cleanup-repository",
    true,
  );

  assert.equal(oracle.diagnostics.length, 0);
  assert.equal(oracle.written, false);
  assert.deepEqual(
    oracle.preview.map(({ path, action }) => [path, action]),
    [["workflow/tasks/Demo/P1.task", "update"]],
  );
  assert.equal(
    oracle.preview[0]?.after,
    await readFile(
      fixture("expected/repair-cleanup-repository/workflow/tasks/Demo/P1.task"),
      "utf8",
    ),
  );

  const actual = runCli(context, [
    "repair",
    "cleanup",
    "--dry-run",
    "--root",
    "$ROOT",
    "--json",
  ]);
  assertCliOutput(
    actual,
    jsonOutput("repair cleanup", context.root, oracle),
    "cleanup dry-run",
  );
  assert.deepEqual(
    await snapshotFiles(context.root),
    before,
    "dry-run must not write repository files",
  );
  await assertInvocationCwdUnchanged(context);
});

test("workflow repair cleanup removes only unreferenced marked tombstones and keeps spec.index valid", async (t) => {
  const context = await createContext(t, "repair-cleanup-repository");
  const oracle = await cleanupOracle(context, "repair-cleanup-repository");

  assert.deepEqual(
    oracle.diagnostics,
    [],
    "an unrelated fenced Markdown spec must not be projected twice during cleanup",
  );
  assert.equal(oracle.written, true);
  assert.deepEqual(
    oracle.preview.map(({ path, action }) => [path, action]),
    [["workflow/tasks/Demo/P1.task", "update"]],
  );

  const actual = runCli(context, [
    "repair",
    "cleanup",
    "--root",
    "$ROOT",
    "--json",
  ]);
  assertCliOutput(
    actual,
    jsonOutput("repair cleanup", context.root, oracle),
    "cleanup write",
  );
  assert.deepEqual(
    await snapshotFiles(context.root),
    await snapshotFiles(fixture("expected/repair-cleanup-repository")),
    "only T1 is removed; referenced, unmarked, and non-tombstone records remain",
  );
  assert.equal(
    await readFile(join(context.root, "spec.index"), "utf8"),
    "specs/cleanup.spec\n",
  );

  const check = runCli(context, ["check", "--root", "$ROOT", "--json"]);
  assertCliOutput(
    check,
    checkOutput(context.root),
    "post-cleanup repository check",
  );
  await assertInvocationCwdUnchanged(context);
});

test("cleanup and migration print exact human success output", async (t) => {
  await t.test("cleanup dry-run", async (subtest) => {
    const context = await createContext(subtest, "repair-cleanup-repository");
    const before = await snapshotFiles(context.root);
    const actual = runCli(context, [
      "repair",
      "cleanup",
      "--dry-run",
      "--root",
      "$ROOT",
    ]);
    assertCliOutput(
      actual,
      {
        status: 0,
        stdout: "Would remove 2 tombstones.\n",
        stderr: "",
      },
      "cleanup human dry-run output",
    );
    assert.deepEqual(await snapshotFiles(context.root), before);
  });

  await t.test("cleanup", async (subtest) => {
    const context = await createContext(subtest, "repair-cleanup-repository");
    const actual = runCli(context, ["repair", "cleanup", "--root", "$ROOT"]);
    assertCliOutput(
      actual,
      {
        status: 0,
        stdout: "Cleanup removed 2 tombstones.\n",
        stderr: "",
      },
      "cleanup human output",
    );
    assert.deepEqual(
      await snapshotFiles(context.root),
      await snapshotFiles(fixture("expected/repair-cleanup-repository")),
    );
  });

  await t.test("spec-reference migration dry-run", async (subtest) => {
    const context = await createContext(subtest, "repair-migrate-repository");
    const before = await snapshotFiles(context.root);
    const actual = runCli(context, [
      "repair",
      "migrate",
      "spec-refs",
      "--dry-run",
      "--root",
      "$ROOT",
    ]);
    assertCliOutput(
      actual,
      {
        status: 0,
        stdout: "Would migrate spec references in 2 files.\n",
        stderr: "",
      },
      "migration human dry-run output",
    );
    assert.deepEqual(await snapshotFiles(context.root), before);
  });

  await t.test("spec-reference migration", async (subtest) => {
    const context = await createContext(subtest, "repair-migrate-repository");
    const actual = runCli(context, [
      "repair",
      "migrate",
      "spec-refs",
      "--root",
      "$ROOT",
    ]);
    assertCliOutput(
      actual,
      {
        status: 0,
        stdout: "Migrated spec references in 2 files.\n",
        stderr: "",
      },
      "migration human output",
    );
    assert.deepEqual(
      await snapshotFiles(context.root),
      await snapshotFiles(fixture("expected/repair-migrate-repository")),
    );
  });
});

test("workflow repair cleanup retains a tombstone referenced from a fenced Markdown spec", async (t) => {
  const context = await createContext(
    t,
    "repair-cleanup-markdown-reference-repository",
  );
  const before = await snapshotFiles(context.root);
  const oracle = await cleanupOracle(
    context,
    "repair-cleanup-markdown-reference-repository",
  );

  assert.deepEqual(oracle.diagnostics, []);
  assert.equal(oracle.written, false);
  assert.deepEqual(oracle.preview, []);

  const actual = runCli(context, [
    "repair",
    "cleanup",
    "--root",
    "$ROOT",
    "--json",
  ]);
  assertCliOutput(
    actual,
    jsonOutput("repair cleanup", context.root, oracle),
    "Markdown reference retention",
  );
  assert.deepEqual(
    await snapshotFiles(context.root),
    before,
    "the Markdown reference keeps T1 in place",
  );
  assert.match(
    await readFile(join(context.root, "workflow/tasks/Demo/P1.task"), "utf8"),
    /^        T1$/m,
  );
  await assertInvocationCwdUnchanged(context);
});

test("workflow repair migrate spec-refs --dry-run previews every file and leaves the repository unchanged", async (t) => {
  const context = await createContext(t, "repair-migrate-repository");
  const before = await snapshotFiles(context.root);
  const oracle = await migrationOracle(
    context,
    "repair-migrate-repository",
    true,
  );

  assert.equal(oracle.diagnostics.length, 0);
  assert.equal(oracle.written, false);
  assert.deepEqual(
    oracle.preview.map(({ path }) => path),
    ["docs/migration.md", "specs/MigrationSlice.spec"],
  );
  for (const change of oracle.preview) {
    assert.equal(
      change.after,
      await readFile(
        fixture(`expected/repair-migrate-repository/${change.path}`),
        "utf8",
      ),
    );
  }

  const actual = runCli(context, [
    "repair",
    "migrate",
    "spec-refs",
    "--dry-run",
    "--root",
    "$ROOT",
    "--json",
  ]);
  assertCliOutput(
    actual,
    jsonOutput("repair migrate spec-refs", context.root, oracle),
    "migration dry-run",
  );
  assert.deepEqual(
    await snapshotFiles(context.root),
    before,
    "dry-run must not write repository files",
  );
  await assertInvocationCwdUnchanged(context);
});

test("workflow repair migrate spec-refs migrates multiple files and keeps spec.index valid", async (t) => {
  const context = await createContext(t, "repair-migrate-repository");
  const oracle = await migrationOracle(context, "repair-migrate-repository");

  assert.equal(oracle.diagnostics.length, 0);
  assert.equal(oracle.written, true);
  assert.deepEqual(
    oracle.preview.map(({ path }) => path),
    ["docs/migration.md", "specs/MigrationSlice.spec"],
  );

  const actual = runCli(context, [
    "repair",
    "migrate",
    "spec-refs",
    "--root",
    "$ROOT",
    "--json",
  ]);
  assertCliOutput(
    actual,
    jsonOutput("repair migrate spec-refs", context.root, oracle),
    "migration write",
  );
  assert.deepEqual(
    await snapshotFiles(context.root),
    await snapshotFiles(fixture("expected/repair-migrate-repository")),
    "both the .spec file and fenced Markdown spec are migrated",
  );
  assert.equal(
    await readFile(join(context.root, "spec.index"), "utf8"),
    "specs/MigrationSlice.spec\n",
  );

  const check = runCli(context, ["check", "--root", "$ROOT", "--json"]);
  assertCliOutput(
    check,
    checkOutput(context.root),
    "post-migration repository check",
  );
  await assertInvocationCwdUnchanged(context);
});

test("ambiguous spec-reference migration reports diagnostics and performs zero writes", async (t) => {
  const context = await createContext(t, "repair-migrate-ambiguous-repository");
  const before = await snapshotFiles(context.root);
  const oracle = await migrationOracle(
    context,
    "repair-migrate-ambiguous-repository",
  );

  assert.equal(oracle.written, false);
  assert.ok(
    oracle.diagnostics.some(({ code }) => code === "MIGRATION_AMBIGUOUS_FIELD"),
    "ambiguous fields must be reported",
  );
  assert.ok(
    oracle.diagnostics.some(
      ({ code }) => code === "MIGRATION_AMBIGUOUS_REFERENCE",
    ),
    "ambiguous references must be reported",
  );
  assert.deepEqual(
    oracle.preview.map(({ path }) => path),
    ["specs/A/Eligible.spec", "specs/Z/Ambiguous.spec"],
    "candidate previews may include ambiguous files while the repository write is refused",
  );

  const actual = runCli(context, [
    "repair",
    "migrate",
    "spec-refs",
    "--root",
    "$ROOT",
    "--json",
  ]);
  assertCliOutput(
    actual,
    jsonOutput("repair migrate spec-refs", context.root, oracle),
    "ambiguous migration",
  );
  assert.deepEqual(
    await snapshotFiles(context.root),
    before,
    "ambiguity must leave every file unchanged",
  );
  await assertInvocationCwdUnchanged(context);
});

async function createInvalidLockDirectory(context: TestContext): Promise<void> {
  const workflowState = join(context.stateHome, "workflow");
  const target = join(context.sandbox, "lock-target");
  await mkdir(workflowState, { recursive: true });
  await mkdir(target, { recursive: true });
  await symlink(target, join(workflowState, "locks"), "dir");
}

test("cleanup and migration report lock setup failures on stderr without repository writes", async (t) => {
  const cases = [
    {
      name: "cleanup",
      repositoryFixture: "repair-cleanup-repository",
      args: ["repair", "cleanup", "--root", "$ROOT", "--json"],
    },
    {
      name: "spec-reference migration",
      repositoryFixture: "repair-migrate-repository",
      args: ["repair", "migrate", "spec-refs", "--root", "$ROOT", "--json"],
    },
  ] as const;

  for (const scenario of cases) {
    await t.test(scenario.name, async (subtest) => {
      const context = await createContext(subtest, scenario.repositoryFixture);
      const before = await snapshotFiles(context.root);
      await createInvalidLockDirectory(context);

      const actual = runCli(context, scenario.args);
      assertCliOutput(
        actual,
        {
          status: 1,
          stdout: "",
          stderr: "Workflow lock directory must be a real directory.\n",
        },
        `${scenario.name} lock error`,
      );
      assert.deepEqual(await snapshotFiles(context.root), before);
      await assertInvocationCwdUnchanged(context);
    });
  }
});

test("cleanup and migration report transaction preflight failures without changing target bytes", async (t) => {
  const cases = [
    {
      name: "cleanup",
      repositoryFixture: "repair-cleanup-repository",
      relativePath: "workflow/tasks/Demo/P1.task",
      args: ["repair", "cleanup", "--root", "$ROOT", "--json"],
    },
    {
      name: "spec-reference migration",
      repositoryFixture: "repair-migrate-repository",
      relativePath: "specs/MigrationSlice.spec",
      args: ["repair", "migrate", "spec-refs", "--root", "$ROOT", "--json"],
    },
  ] as const;

  for (const scenario of cases) {
    await t.test(scenario.name, async (subtest) => {
      const context = await createContext(subtest, scenario.repositoryFixture);
      const targetPath = join(context.root, scenario.relativePath);
      const original = await readFile(targetPath, "utf8");
      const outsideTarget = join(context.sandbox, "outside-target");
      await writeFile(outsideTarget, original, "utf8");
      await rm(targetPath);
      await symlink(outsideTarget, targetPath, "file");
      const before = await snapshotFiles(context.root);

      const actual = runCli(context, scenario.args);
      assertCliOutput(
        actual,
        {
          status: 1,
          stdout: "",
          stderr: `Mutation target must be a regular file: ${scenario.relativePath}\n`,
        },
        `${scenario.name} transaction error`,
      );
      assert.deepEqual(
        await snapshotFiles(context.root),
        before,
        "failed preflight must preserve the symlink",
      );
      assert.equal(
        await readFile(outsideTarget, "utf8"),
        original,
        "failed preflight must preserve target bytes",
      );
      await assertInvocationCwdUnchanged(context);
    });
  }
});

test("cleanup and migration reject extra positional arguments with usage status 2", async (t) => {
  const context = await createContext(t, "repair-cleanup-repository");
  const cases = [
    {
      name: "cleanup",
      args: ["repair", "cleanup", "extra", "--root", "$ROOT"],
      usage: "workflow repair cleanup [flags]",
    },
    {
      name: "spec-reference migration",
      args: ["repair", "migrate", "spec-refs", "extra", "--root", "$ROOT"],
      usage: "workflow repair migrate spec-refs [flags]",
    },
  ] as const;

  for (const scenario of cases) {
    const actual = runCli(context, scenario.args);
    assert.equal(actual.status, 2, `${scenario.name} exit status`);
    assert.equal(actual.stdout, "", `${scenario.name} stdout`);
    assert.match(
      actual.stderr,
      /ERROR\n  Unexpected positional argument: "extra"/,
      `${scenario.name} structured parser error`,
    );
    assert.ok(
      actual.stderr.includes(`USAGE\n  ${scenario.usage}`),
      `${scenario.name} command HelpDoc`,
    );
  }
  await assertInvocationCwdUnchanged(context);
});
