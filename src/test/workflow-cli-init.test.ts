import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const cli = fileURLToPath(new URL("../workflow-cli.js", import.meta.url));

interface InitResult {
  readonly ok: boolean;
  readonly command: string;
  readonly root: string;
  readonly createdDirectories: readonly string[];
  readonly dir: string;
  readonly configWritten: boolean;
}

function invoke(args: readonly string[], cwd: string, stateHome: string) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, XDG_STATE_HOME: stateHome },
  });
}

async function makeSandbox(
  t: test.TestContext,
  prefix: string,
): Promise<string> {
  const sandbox = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  return sandbox;
}

function successfulResult(result: ReturnType<typeof invoke>): InitResult {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  return JSON.parse(result.stdout) as InitResult;
}

test("workflow init prepares an explicit root and is idempotent", async (t) => {
  const sandbox = await makeSandbox(t, "workflow-cli-init-explicit-");
  const root = join(sandbox, "repository");
  await mkdir(root);
  const resolvedRoot = resolve(root);
  const stateHome = join(sandbox, "state");

  const first = successfulResult(
    invoke(["init", "--root", root, "--json"], sandbox, stateHome),
  );
  assert.deepEqual(first, {
    ok: true,
    command: "init",
    root: resolvedRoot,
    dir: "wiki",
    createdDirectories: ["wiki", "wiki/plans", "wiki/tasks"],
    configWritten: false,
  });
  assert.deepEqual(await readdir(join(root, "wiki", "plans")), []);
  assert.deepEqual(await readdir(join(root, "wiki", "tasks")), []);

  const second = successfulResult(
    invoke(["init", "--root", root, "--json"], sandbox, stateHome),
  );
  assert.deepEqual(second, {
    ok: true,
    command: "init",
    root: resolvedRoot,
    dir: "wiki",
    createdDirectories: [],
    configWritten: false,
  });
});

test("workflow init uses the current directory when root is omitted", async (t) => {
  const sandbox = await makeSandbox(t, "workflow-cli-init-default-");
  const root = join(sandbox, "repository");
  await mkdir(root);
  const result = successfulResult(
    invoke(["init", "--json"], root, join(sandbox, "state")),
  );

  assert.equal(result.root, await realpath(root));
  assert.deepEqual(result.createdDirectories, [
    "wiki",
    "wiki/plans",
    "wiki/tasks",
  ]);
  assert.equal(result.configWritten, false);
});

test("workflow init refuses a file root without modifying it", async (t) => {
  const sandbox = await makeSandbox(t, "workflow-cli-init-file-root-");
  const rootFile = join(sandbox, "repository");
  const original = "keep this file unchanged\n";
  await writeFile(rootFile, original, "utf8");

  const result = invoke(
    ["init", "--root", rootFile, "--json"],
    sandbox,
    join(sandbox, "state"),
  );
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /Repository root must be a real directory/);
  assert.equal(await readFile(rootFile, "utf8"), original);
  await assert.rejects(lstat(join(sandbox, "wiki")), { code: "ENOENT" });
});

test("workflow init refuses symlinked roots and workflow directories safely", async (t) => {
  const sandbox = await makeSandbox(t, "workflow-cli-init-symlinks-");
  const symlinkType = process.platform === "win32" ? "junction" : "dir";
  const stateHome = join(sandbox, "state");

  const rootTarget = join(sandbox, "root-target");
  const rootAlias = join(sandbox, "root-alias");
  await mkdir(rootTarget);
  const rootSentinel = join(rootTarget, "keep.txt");
  await writeFile(rootSentinel, "root target stays unchanged\n", "utf8");
  await symlink(rootTarget, rootAlias, symlinkType);

  const rootResult = invoke(
    ["init", "--root", rootAlias, "--json"],
    sandbox,
    stateHome,
  );
  assert.equal(rootResult.status, 1);
  assert.match(rootResult.stderr, /Repository root must be a real directory/);
  assert.equal((await lstat(rootAlias)).isSymbolicLink(), true);
  assert.deepEqual(await readdir(rootTarget), ["keep.txt"]);
  assert.equal(
    await readFile(rootSentinel, "utf8"),
    "root target stays unchanged\n",
  );

  const repository = join(sandbox, "workflow-link-repository");
  const workflowTarget = join(sandbox, "workflow-target");
  await mkdir(repository);
  await mkdir(workflowTarget);
  const workflowSentinel = join(workflowTarget, "keep.txt");
  await writeFile(
    workflowSentinel,
    "workflow target stays unchanged\n",
    "utf8",
  );
  await symlink(workflowTarget, join(repository, "wiki"), symlinkType);

  const workflowResult = invoke(
    ["init", "--root", repository, "--json"],
    sandbox,
    stateHome,
  );
  assert.equal(workflowResult.status, 1);
  assert.match(
    workflowResult.stderr,
    /Refusing to initialize through a non-directory path: wiki/,
  );
  assert.equal((await lstat(join(repository, "wiki"))).isSymbolicLink(), true);
  assert.deepEqual(await readdir(workflowTarget), ["keep.txt"]);
  assert.equal(
    await readFile(workflowSentinel, "utf8"),
    "workflow target stays unchanged\n",
  );
});

test("installed skill templates stay out of initialization and repository queries", async (t) => {
  const sandbox = await makeSandbox(t, "workflow-cli-installed-skills-");
  const root = join(sandbox, "repository");
  const stateHome = join(sandbox, "state");
  const template =
    "spec SkillExample\nstatus proposed\nbasis example\nlocation example.ts\n" +
    "derives_from [@plan.Missing.O1]\n";
  const installedPaths = [
    ".agents/skills/to-spec/references/example.spec",
    ".claude/skills/to-spec/references/example.spec",
    ".cursor/skills/to-spec/references/example.spec",
    ".github/skills/to-spec/references/example.spec",
    "packages/app/.agents/skills/to-spec/references/example.spec",
  ];
  for (const path of installedPaths) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), template);
  }
  // An ordinary skills directory is still project data.
  await mkdir(join(root, "skills"), { recursive: true });
  await writeFile(
    join(root, "skills/Project.spec"),
    "spec Project\nstatus proposed\nbasis test\nlocation src/project.ts\n",
  );

  const initialized = successfulResult(
    invoke(["init", "--root", root, "--json"], sandbox, stateHome),
  );
  assert.deepEqual(initialized.createdDirectories, [
    "wiki",
    "wiki/plans",
    "wiki/tasks",
  ]);
  for (const args of [["check"], ["list", "task", "--json"]]) {
    const result = invoke([...args, "--root", root], sandbox, stateHome);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.doesNotMatch(result.stdout, /SkillExample/);
  }
  for (const path of installedPaths) {
    assert.equal(await readFile(join(root, path), "utf8"), template);
  }
});

test("create spec creates every missing parent directory", async (t) => {
  const sandbox = await makeSandbox(t, "workflow-cli-create-nested-spec-");
  const root = join(sandbox, "repository");
  const stateHome = join(sandbox, "state");
  await mkdir(root);
  successfulResult(invoke(["init", "--root", root, "--json"], sandbox, stateHome));

  const created = invoke(
    [
      "create", "spec", "--root", root,
      "--id", "Nested", "--path", "wiki/specs/a/b/Nested.spec",
      "--set", "status=proposed", "--set", "basis=test",
      "--set", "location=src/nested.ts",
    ],
    sandbox,
    stateHome,
  );
  assert.equal(created.status, 0, created.stderr);
  assert.match(
    await readFile(join(root, "wiki/specs/a/b/Nested.spec"), "utf8"),
    /^spec Nested/m,
  );
  const checked = invoke(["check", "--root", root], sandbox, stateHome);
  assert.equal(checked.status, 0, checked.stdout + checked.stderr);
});
