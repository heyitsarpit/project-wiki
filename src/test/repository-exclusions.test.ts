import { createArtifact } from "../workflow-cli/commands/write-create-plan-epic.js";
import { parseEpicTask, parsePhaseTasks } from "../workflow-artifacts.js";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  captureRepositorySourceSnapshot,
  isPrunedDirectory,
} from "../repository-discovery.js";
import {
  validRepositoryPlanPath,
  validRepositorySpecPath,
} from "../workflow-create-validation.js";

const ignored = [
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  ".pnpm-store",
  "bower_components",
  "build",
  "dist",
  "out",
  "target",
  "coverage",
  ".nyc_output",
  ".next",
  ".nuxt",
  ".output",
  ".svelte-kit",
  ".angular",
  ".cache",
  ".turbo",
  ".parcel-cache",
  ".vite",
  ".npm",
  ".venv",
  "venv",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".tox",
  ".nox",
  ".gradle",
];

test("standard directory exclusions match whole segments at any depth", () => {
  for (const directory of ignored) {
    assert.equal(
      isPrunedDirectory(`${directory}/Ignored.spec`),
      true,
      directory,
    );
    assert.equal(
      isPrunedDirectory(`packages/app/${directory}/Ignored.spec`),
      true,
      directory,
    );
    assert.equal(
      validRepositorySpecPath(`packages/app/${directory}/Ignored.spec`),
      false,
      directory,
    );
    assert.equal(
      validRepositoryPlanPath(`wiki/plans/${directory}/Ignored.plan`),
      false,
      directory,
    );
    assert.equal(
      isPrunedDirectory(`wiki/specs/${directory}-notes/Visible.spec`),
      false,
      directory,
    );
  }
  for (const directory of [".yarn/cache", ".yarn/unplugged"]) {
    assert.equal(isPrunedDirectory(`app/${directory}/Ignored.spec`), true);
    assert.equal(
      validRepositorySpecPath(`app/${directory}/Ignored.spec`),
      false,
    );
  }
  for (const directory of [
    "src",
    "specs",
    "wiki",
    "codebases",
    "packages",
    ".yarn/plugins",
  ]) {
    assert.equal(
      isPrunedDirectory(`${directory}/Visible.spec`),
      false,
      directory,
    );
  }
});

test("snapshot capture omits ignored trees while retaining project source folders", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-exclusions-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const directory of [...ignored, ".yarn/cache", ".yarn/unplugged"]) {
    const path = join(root, "wiki/specs/packages/app", directory, "deep/Ignored.spec");
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "Deliberately invalid generated artifact.\n");
  }
  const visible = [
    "wiki/specs/codebases/Source.spec",
    "wiki/specs/build-tools/Build.spec",
    "wiki/plans/project/Example.plan",
  ];
  for (const path of visible) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), "visible\n");
  }
  const snapshot = await captureRepositorySourceSnapshot(root);
  assert.deepEqual([...snapshot.contents.keys()].sort(), visible.sort());
});

test("ignored task directories are refused before creating artifacts", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-ignored-create-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = "epic build\ntitle Build\nstatus active\n";
  assert.ok(
    parseEpicTask(source, "wiki/tasks/build/epic.task").diagnostics.some(
      ({ code }) => code === "EPIC_PATH",
    ),
  );
  assert.ok(
    parsePhaseTasks(
      "phase P1\ntitle Phase\n",
      "wiki/tasks/build/P1.task",
    ).diagnostics.some(({ code }) => code === "PHASE_PATH"),
  );
  await assert.rejects(
    createArtifact("epic", "build", source, root),
    /ignored directory/,
  );
  assert.equal((await captureRepositorySourceSnapshot(root)).files.length, 0);
});
