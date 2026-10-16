import assert from "node:assert/strict";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
} from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test, { afterEach, beforeEach } from "node:test";

import {
  assertRepositorySourceSnapshot,
  captureRepositorySourceSnapshot,
  discoverRepository,
  repairSpecIndex,
} from "../repository.js";

function fixture(path: string): string {
  return fileURLToPath(new URL(`../../test/fixtures/${path}`, import.meta.url));
}

let previousStateHome: string | undefined;
let temporaryStateHome: string | undefined;

beforeEach(async () => {
  previousStateHome = process.env.XDG_STATE_HOME;
  temporaryStateHome = await mkdtemp(
    join(tmpdir(), "code-spec-repository-lock-state-"),
  );
  process.env.XDG_STATE_HOME = temporaryStateHome;
});

afterEach(async () => {
  if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME;
  else process.env.XDG_STATE_HOME = previousStateHome;
  if (temporaryStateHome !== undefined) {
    await rm(temporaryStateHome, { recursive: true, force: true });
  }
  previousStateHome = undefined;
  temporaryStateHome = undefined;
});

async function writeRepositoryFile(
  root: string,
  relativePath: string,
  source: string,
): Promise<void> {
  const absolutePath = join(root, relativePath);
  await mkdir(dirname(absolutePath), { recursive: true });
  await writeFile(absolutePath, source, "utf8");
}

test("repository discovery finds sorted distributed specs and workflow files independent of the index", async () => {
  const root = await mkdtemp(join(tmpdir(), "code-spec-repository-discovery-"));
  const external = `${root}-outside`;
  try {
    const spec = await readFile(
      fixture("expected/qualified-references.spec"),
      "utf8",
    );
    const plan = await readFile(
      fixture("workflow/expected/plans/RebuildWorkflow.plan"),
      "utf8",
    );
    const epic = await readFile(
      fixture("workflow/expected/tasks/RebuildWorkflow/epic.task"),
      "utf8",
    );
    const phase = await readFile(
      fixture("workflow/expected/tasks/RebuildWorkflow/P1.task"),
      "utf8",
    );

    await writeRepositoryFile(root, "z/Shared.spec", spec);
    await writeRepositoryFile(root, "a/Shared.spec", spec);
    await writeRepositoryFile(
      root,
      "workflow/plans/RebuildWorkflow.plan",
      plan,
    );
    await writeRepositoryFile(root, "workflow/plans/archive/Legacy.plan", plan);
    await writeRepositoryFile(
      root,
      "workflow/tasks/RebuildWorkflow/epic.task",
      epic,
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/RebuildWorkflow/P1.task",
      phase,
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/RebuildWorkflow/archive/P3.task",
      phase,
    );
    await writeRepositoryFile(
      root,
      "workflow/spec.index",
      "stale/Removed.spec\n",
    );
    await writeRepositoryFile(root, ".git/hidden.spec", spec);
    await writeRepositoryFile(root, "node_modules/vendor/hidden.spec", spec);
    await writeRepositoryFile(root, "dist/hidden.spec", spec);
    await writeRepositoryFile(root, "src/language/generated/hidden.spec", spec);
    await writeRepositoryFile(root, "test/fixtures/input/hidden.spec", spec);
    await writeRepositoryFile(
      root,
      "docs/embedded.md",
      `before\n\`\`\`spec\n${spec}\`\`\`\nafter\n`,
    );
    await mkdir(external, { recursive: true });
    await writeFile(join(external, "external.spec"), spec, "utf8");
    await symlink(external, join(root, "linked"), "dir");

    const discovered = await discoverRepository(root);

    assert.deepEqual(
      discovered.specs.map(({ path }) => path),
      ["a/Shared.spec", "z/Shared.spec"],
    );
    assert.deepEqual(
      discovered.plans.map(({ path }) => path),
      [
        "workflow/plans/RebuildWorkflow.plan",
        "workflow/plans/archive/Legacy.plan",
      ],
    );
    assert.deepEqual(
      discovered.epics.map(({ path }) => path),
      ["workflow/tasks/RebuildWorkflow/epic.task"],
    );
    assert.deepEqual(
      discovered.phases.map(({ path }) => path),
      [
        "workflow/tasks/RebuildWorkflow/P1.task",
        "workflow/tasks/RebuildWorkflow/archive/P3.task",
      ],
    );
  } finally {
    await Promise.all([
      rm(root, { recursive: true, force: true }),
      rm(external, { recursive: true, force: true }),
    ]);
  }
});

test("captured discovery bytes reject a phase edit before source-span preparation", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "code-spec-repository-source-snapshot-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeRepositoryFile(
    root,
    "workflow/tasks/Demo/epic.task",
    "epic Demo\n    title Demo\n    status active\n",
  );
  const originalPhase =
    "phase P1\n    title Cleanup\n    tasks\n        T1\n            title Tombstone\n            status tombstone\n            priority low\n            deletion_reason\n                It is eligible for cleanup.\n            cleanup_when_unreferenced true\n";
  const phasePath = join(root, "workflow/tasks/Demo/P1.task");
  await writeRepositoryFile(root, "workflow/tasks/Demo/P1.task", originalPhase);

  const snapshot = await captureRepositorySourceSnapshot(root);
  const discovery = await discoverRepository(root, snapshot);
  assert.equal(discovery.phases[0]?.model.tasks[0]?.line, 4);
  assert.equal(
    snapshot.contents.get("workflow/tasks/Demo/P1.task"),
    originalPhase,
  );

  const changedPhase = `\n${originalPhase}`;
  await writeFile(phasePath, changedPhase);

  await assert.rejects(
    assertRepositorySourceSnapshot(root, snapshot),
    /Repository source changed after preflight: workflow\/tasks\/Demo\/P1\.task/,
  );
  assert.equal(await readFile(phasePath, "utf8"), changedPhase);
  assert.match(await readFile(phasePath, "utf8"), /\n        T1\n/);
});

test("repository snapshots detect newly added spec and Markdown candidates", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "code-spec-repository-source-inventory-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeRepositoryFile(
    root,
    "workflow/tasks/Demo/epic.task",
    "epic Demo\n    title Demo\n    status active\n",
  );
  const snapshot = await captureRepositorySourceSnapshot(root);
  await writeRepositoryFile(
    root,
    "notes/new-reference.md",
    "# Note\n\n```spec\nspec NewReference\nstatus proposed\nbasis inferred\nlocation docs\nderives_from [@task.Demo.T1]\n```\n",
  );

  await assert.rejects(
    assertRepositorySourceSnapshot(root, snapshot),
    /Repository source inventory changed after preflight/,
  );
});

test("index repair preflights every spec and preserves the existing index bytes on errors", async () => {
  const root = await mkdtemp(join(tmpdir(), "code-spec-index-preflight-"));
  const originalIndex = Buffer.from("old.spec\r\nopaque\0bytes\n", "utf8");
  try {
    await writeRepositoryFile(
      root,
      "src/broken.spec",
      "spec Broken\n\tstatus proposed\n",
    );
    await writeRepositoryFile(
      root,
      "docs/incomplete.spec",
      "spec Incomplete\n",
    );
    await writeRepositoryFile(
      root,
      "workflow/spec.index",
      originalIndex.toString("utf8"),
    );

    const result = await repairSpecIndex(root);

    assert.equal(result.written, false);
    assert.ok(
      result.diagnostics.some(
        ({ code }) => code === "SYNTAX_PARSER" || code === "SYNTAX_LEXER",
      ),
    );
    assert.ok(
      result.diagnostics.some(
        ({ code }) => code !== "SYNTAX_PARSER" && code !== "SYNTAX_LEXER",
      ),
    );
    assert.deepEqual(
      await readFile(join(root, "workflow/spec.index")),
      originalIndex,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("index repair dry run previews a stale index without changing its bytes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "code-spec-index-dry-run-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const spec = await readFile(
    fixture("expected/qualified-references.spec"),
    "utf8",
  );
  const oldIndex = "specs/Removed.spec\n";
  await writeRepositoryFile(root, "src/Existing.spec", spec);
  await writeRepositoryFile(root, "workflow/spec.index", oldIndex);

  const options = { dryRun: true } as Parameters<typeof repairSpecIndex>[1];
  const result = await repairSpecIndex(root, options);

  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(result.paths, ["src/Existing.spec"]);
  assert.equal(result.written, false);
  assert.deepEqual(result.preview, [
    {
      path: "workflow/spec.index",
      action: "update",
      before: oldIndex,
      after: "src/Existing.spec\n",
    },
  ]);
  assert.equal(
    await readFile(join(root, "workflow/spec.index"), "utf8"),
    oldIndex,
  );
});

test("index repair returns cleanup warnings and retains a recovery backup", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "code-spec-index-cleanup-warning-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  const spec = await readFile(
    fixture("expected/qualified-references.spec"),
    "utf8",
  );
  const oldIndex = "specs/Removed.spec\n";
  await writeRepositoryFile(root, "src/Existing.spec", spec);
  await writeRepositoryFile(root, "workflow/spec.index", oldIndex);

  const options = {
    transactionOptions: {
      removeBackup: async () => {
        throw new Error("injected backup cleanup failure");
      },
    },
  } satisfies Parameters<typeof repairSpecIndex>[1];
  const result = await repairSpecIndex(root, options);

  assert.equal(result.written, true);
  assert.equal(result.cleanupWarnings.length, 1);
  assert.match(
    result.cleanupWarnings[0]!,
    /Committed workflow\/spec\.index, but could not remove backup/,
  );
  assert.equal(
    await readFile(join(root, "workflow/spec.index"), "utf8"),
    "src/Existing.spec\n",
  );
  const backup = (await readdir(join(root, "workflow"))).find((name) =>
    name.endsWith(".bak"),
  );
  assert.ok(backup, "the committed index backup remains visible for recovery");
  assert.equal(
    await readFile(join(root, "workflow", backup), "utf8"),
    oldIndex,
  );
});

test("index dry run rejects a target race without replacing competing bytes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "code-spec-index-dry-run-race-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const spec = await readFile(
    fixture("expected/qualified-references.spec"),
    "utf8",
  );
  await writeRepositoryFile(root, "src/Existing.spec", spec);
  const indexPath = join(root, "workflow/spec.index");
  await writeFile(indexPath, "specs/Removed.spec\n", "utf8");
  const competingIndex = "concurrent writer's index\n";

  await assert.rejects(
    repairSpecIndex(root, {
      dryRun: true,
      assertReadSnapshot: async () =>
        writeFile(indexPath, competingIndex, "utf8"),
    }),
    /File changed after preflight: workflow\/spec\.index/,
  );

  assert.equal(await readFile(indexPath, "utf8"), competingIndex);
  assert.equal(await readFile(join(root, "src/Existing.spec"), "utf8"), spec);
  assert.deepEqual(
    (await readdir(root)).filter(
      (path) => path.endsWith(".tmp") || path.endsWith(".bak"),
    ),
    [],
  );
});

test("index repair rejects duplicate spec IDs before writing", async () => {
  const root = await mkdtemp(join(tmpdir(), "code-spec-index-duplicate-"));
  const originalIndex = Buffer.from("keep this index\n", "utf8");
  try {
    const spec = await readFile(
      fixture("expected/qualified-references.spec"),
      "utf8",
    );
    await writeRepositoryFile(root, "src/first/Shared.spec", spec);
    await writeRepositoryFile(root, "src/second/Shared.spec", spec);
    await writeRepositoryFile(
      root,
      "workflow/spec.index",
      originalIndex.toString("utf8"),
    );

    const result = await repairSpecIndex(root);

    assert.equal(result.written, false);
    assert.equal(
      result.diagnostics.filter(({ code }) => code === "DUPLICATE_SPEC_ID")
        .length,
      1,
    );
    assert.deepEqual(
      await readFile(join(root, "workflow/spec.index")),
      originalIndex,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("index repair writes sorted POSIX paths only and is idempotent", async () => {
  const root = await mkdtemp(join(tmpdir(), "code-spec-index-repair-"));
  try {
    const first = await readFile(
      fixture("expected/qualified-references.spec"),
      "utf8",
    );
    const second = first.replaceAll("QualifiedReferences", "SecondReferences");
    await writeRepositoryFile(root, "src/z/Shared.spec", first);
    await writeRepositoryFile(root, "src/a/Shared.spec", second);
    await writeRepositoryFile(
      root,
      "docs/guide.md",
      `\`\`\`spec\n${first}\`\`\`\n`,
    );
    await writeRepositoryFile(root, "workflow/spec.index", "stale\n");
    await chmod(join(root, "workflow/spec.index"), 0o640);

    const firstRepair = await repairSpecIndex(root);

    assert.deepEqual(firstRepair.diagnostics, []);
    assert.equal(firstRepair.written, true);
    assert.equal(
      (await stat(join(root, "workflow/spec.index"))).mode & 0o777,
      0o640,
    );
    assert.deepEqual(firstRepair.paths, [
      "src/a/Shared.spec",
      "src/z/Shared.spec",
    ]);
    assert.equal(
      await readFile(join(root, "workflow/spec.index"), "utf8"),
      "src/a/Shared.spec\nsrc/z/Shared.spec\n",
    );

    const secondRepair = await repairSpecIndex(root);
    assert.deepEqual(secondRepair.diagnostics, []);
    assert.equal(secondRepair.written, false);
    assert.equal(
      await readFile(join(root, "workflow/spec.index"), "utf8"),
      "src/a/Shared.spec\nsrc/z/Shared.spec\n",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("index repair refuses a symlink without changing its target", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "code-spec-index-symlink-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const spec = await readFile(
    fixture("expected/qualified-references.spec"),
    "utf8",
  );
  const target = join(root, "outside.index");
  await writeRepositoryFile(root, "src/Existing.spec", spec);
  await writeFile(target, "operator index\n", "utf8");
  await mkdir(join(root, "workflow"), { recursive: true });
  await symlink(target, join(root, "workflow/spec.index"));

  await assert.rejects(
    repairSpecIndex(root),
    /non-regular workflow\/spec.index/,
  );
  assert.equal(await readFile(target, "utf8"), "operator index\n");
});

test("index repair refuses a source inventory addition at the staged snapshot boundary", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "code-spec-index-inventory-race-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const spec = await readFile(
    fixture("expected/qualified-references.spec"),
    "utf8",
  );
  await writeRepositoryFile(root, "src/Existing.spec", spec);

  let snapshotChecks = 0;
  const repair = repairSpecIndex(root, {
    assertReadSnapshot: async () => {
      snapshotChecks += 1;
      if (snapshotChecks === 2) {
        await writeRepositoryFile(
          root,
          "src/Added.spec",
          spec.replace("QualifiedReferences", "Added"),
        );
      }
    },
  });

  await assert.rejects(
    repair,
    /Repository source inventory changed after preflight/,
  );
  assert.equal(snapshotChecks, 2);
  await assert.rejects(readFile(join(root, "workflow/spec.index")), {
    code: "ENOENT",
  });
});

test("index repair preserves a source edit made at the staged snapshot boundary", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "code-spec-index-source-race-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const spec = await readFile(
    fixture("expected/qualified-references.spec"),
    "utf8",
  );
  const sourcePath = join(root, "src/Existing.spec");
  await writeRepositoryFile(root, "src/Existing.spec", spec);

  const concurrentSource = `${spec}\n# external edit\n`;
  let snapshotChecks = 0;
  const repair = repairSpecIndex(root, {
    assertReadSnapshot: async () => {
      snapshotChecks += 1;
      if (snapshotChecks === 2)
        await writeFile(sourcePath, concurrentSource, "utf8");
    },
  });

  await assert.rejects(
    repair,
    /Repository source changed after preflight: src\/Existing\.spec/,
  );
  assert.equal(snapshotChecks, 2);
  await assert.rejects(readFile(join(root, "workflow/spec.index")), {
    code: "ENOENT",
  });
  assert.equal(await readFile(sourcePath, "utf8"), concurrentSource);
});

test("index repair does not overwrite an index edit made at the staged snapshot boundary", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "code-spec-index-target-race-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const spec = await readFile(
    fixture("expected/qualified-references.spec"),
    "utf8",
  );
  const indexPath = join(root, "workflow/spec.index");
  await writeRepositoryFile(root, "src/Existing.spec", spec);
  await writeFile(indexPath, "old.index\n", "utf8");

  const concurrentIndex = "operator-maintained.index\n";
  let snapshotChecks = 0;
  const repair = repairSpecIndex(root, {
    assertReadSnapshot: async () => {
      snapshotChecks += 1;
      if (snapshotChecks === 2)
        await writeFile(indexPath, concurrentIndex, "utf8");
    },
  });

  await assert.rejects(
    repair,
    /File changed after preflight: workflow\/spec\.index/,
  );
  assert.equal(snapshotChecks, 2);
  assert.equal(await readFile(indexPath, "utf8"), concurrentIndex);
});

test("idempotent index repair detects an index edit after its snapshot", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "code-spec-index-no-op-race-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const spec = await readFile(
    fixture("expected/qualified-references.spec"),
    "utf8",
  );
  const indexPath = join(root, "workflow/spec.index");
  await writeRepositoryFile(root, "src/Existing.spec", spec);
  await writeFile(indexPath, "src/Existing.spec\n", "utf8");
  const concurrentIndex = "operator-maintained.index\n";

  await assert.rejects(
    repairSpecIndex(root, {
      assertReadSnapshot: async () =>
        writeFile(indexPath, concurrentIndex, "utf8"),
    }),
    /File changed after preflight: workflow\/spec\.index/,
  );
  assert.equal(await readFile(indexPath, "utf8"), concurrentIndex);
});

test("index repair uses one checked admission and the shared mutation lifecycle", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "code-spec-index-mutation-coordinator-"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const spec = await readFile(fixture("input/actor-lifecycle.spec"), "utf8");
  await writeRepositoryFile(root, "src/Actor.spec", spec);
  await writeRepositoryFile(root, "workflow/spec.index", "stale/Entry.spec\n");

  const stages: string[] = [];
  const layouts: string[] = [];
  const decodes: string[] = [];
  const result = await repairSpecIndex(root, {
    mutationObserver: { onStage: (stage) => stages.push(stage) },
    artifactObserver: {
      onLayoutParse: (kind) => layouts.push(kind),
      onSchemaDecode: (kind) => decodes.push(kind),
    },
  });

  assert.equal(result.written, true);
  assert.deepEqual(stages, [
    "lock-acquired",
    "snapshot-captured",
    "checked-admitted",
    "proposal-built",
    "validated",
    "transaction-applied",
    "postcondition-verified",
  ]);
  assert.deepEqual(layouts, ["spec"]);
  assert.deepEqual(decodes, ["spec"]);
});

test("index migrates a legacy root index atomically and remains idempotent", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-index-migration-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "spec.index"), "obsolete.spec\n");
  const preview = await repairSpecIndex(root, { dryRun: true });
  assert.deepEqual(
    preview.preview.map(({ path, action }) => ({ path, action })),
    [
      { path: "spec.index", action: "delete" },
      { path: "workflow/spec.index", action: "create" },
    ],
  );
  assert.equal(
    await readFile(join(root, "spec.index"), "utf8"),
    "obsolete.spec\n",
  );
  assert.deepEqual(await readdir(root), ["spec.index"]);
  await repairSpecIndex(root);
  assert.equal(await readFile(join(root, "workflow/spec.index"), "utf8"), "");
  assert.deepEqual(await readdir(root), ["workflow"]);
  assert.equal((await repairSpecIndex(root)).written, false);
});

test("index migration refuses legacy symlinks and workflow symlink parents", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-index-migration-safety-"),
  );
  const outside = await mkdtemp(
    join(tmpdir(), "workflow-index-migration-outside-"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const target = join(outside, "operator.index");
  await writeFile(target, "keep\n");
  await symlink(target, join(root, "spec.index"));
  await assert.rejects(repairSpecIndex(root), /non-regular root spec.index/);
  assert.deepEqual(await readdir(root), ["spec.index"]);
  await rm(join(root, "spec.index"));
  await symlink(outside, join(root, "workflow"), "dir");
  await assert.rejects(repairSpecIndex(root), /non-directory workflow/);
  assert.equal(await readFile(target, "utf8"), "keep\n");
});

test("index migration rolls back both locations when installation fails", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-index-migration-rollback-"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "spec.index"), "old.spec\n");
  let snapshots = 0;
  await assert.rejects(
    repairSpecIndex(root, {
      assertReadSnapshot: async () => {
        if (++snapshots === 4) throw new Error("injected snapshot failure");
      },
    }),
    /injected snapshot failure/,
  );
  assert.equal(await readFile(join(root, "spec.index"), "utf8"), "old.spec\n");
  assert.deepEqual(await readdir(root), ["spec.index"]);
});

test("idempotent index repair rejects a workflow parent swapped for a symlink", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-index-parent-race-"));
  const outside = await mkdtemp(
    join(tmpdir(), "workflow-index-parent-target-"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await repairSpecIndex(root);
  await writeFile(join(outside, "spec.index"), "");
  let swapped = false;
  await assert.rejects(
    repairSpecIndex(root, {
      assertReadSnapshot: async () => {
        if (swapped) return;
        swapped = true;
        await rm(join(root, "workflow"), { recursive: true });
        await symlink(outside, join(root, "workflow"), "dir");
      },
    }),
    /non-directory workflow/,
  );
  assert.equal(await readFile(join(outside, "spec.index"), "utf8"), "");
});
