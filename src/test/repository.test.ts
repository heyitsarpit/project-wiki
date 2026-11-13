import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test, { afterEach, beforeEach } from "node:test";

import {
  assertRepositorySourceSnapshot,
  captureRepositorySourceSnapshot,
  discoverRepository,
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

    await writeRepositoryFile(root, "wiki/specs/z/Shared.spec", spec);
    await writeRepositoryFile(root, "wiki/specs/a/Shared.spec", spec);
    await writeRepositoryFile(root, "wiki/plans/RebuildWorkflow.plan", plan);
    await writeRepositoryFile(root, "wiki/plans/archive/Legacy.plan", plan);
    await writeRepositoryFile(
      root,
      "wiki/tasks/RebuildWorkflow/epic.task",
      epic,
    );
    await writeRepositoryFile(
      root,
      "wiki/tasks/RebuildWorkflow/P1.task",
      phase,
    );
    await writeRepositoryFile(
      root,
      "wiki/tasks/RebuildWorkflow/archive/P3.task",
      phase,
    );
    // Specs outside wiki/specs are invisible, and pruned directories stay pruned inside it.
    await writeRepositoryFile(root, "specs/outside.spec", spec);
    await writeRepositoryFile(root, "src/x.spec", spec);
    await writeRepositoryFile(root, "wiki/specs/.git/hidden.spec", spec);
    await writeRepositoryFile(root, "wiki/specs/node_modules/vendor/hidden.spec", spec);
    await writeRepositoryFile(root, "wiki/specs/dist/hidden.spec", spec);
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
      ["wiki/specs/a/Shared.spec", "wiki/specs/z/Shared.spec"],
    );
    assert.deepEqual(
      discovered.plans.map(({ path }) => path),
      ["wiki/plans/RebuildWorkflow.plan", "wiki/plans/archive/Legacy.plan"],
    );
    assert.deepEqual(
      discovered.epics.map(({ path }) => path),
      ["wiki/tasks/RebuildWorkflow/epic.task"],
    );
    assert.deepEqual(
      discovered.phases.map(({ path }) => path),
      [
        "wiki/tasks/RebuildWorkflow/P1.task",
        "wiki/tasks/RebuildWorkflow/archive/P3.task",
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
    "wiki/tasks/Demo/epic.task",
    "epic Demo\n    title Demo\n    status active\n",
  );
  const originalPhase =
    "phase P1\n    title Cleanup\n    tasks\n        T1\n            title Tombstone\n            status tombstone\n            priority low\n            deletion_reason\n                It is eligible for cleanup.\n            cleanup_when_unreferenced true\n";
  const phasePath = join(root, "wiki/tasks/Demo/P1.task");
  await writeRepositoryFile(root, "wiki/tasks/Demo/P1.task", originalPhase);

  const snapshot = await captureRepositorySourceSnapshot(root);
  const discovery = await discoverRepository(root, snapshot);
  assert.equal(discovery.phases[0]?.model.tasks[0]?.line, 4);
  assert.equal(snapshot.contents.get("wiki/tasks/Demo/P1.task"), originalPhase);

  const changedPhase = `\n${originalPhase}`;
  await writeFile(phasePath, changedPhase);

  await assert.rejects(
    assertRepositorySourceSnapshot(root, snapshot),
    /Repository source changed after preflight: wiki\/tasks\/Demo\/P1\.task/,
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
    "wiki/tasks/Demo/epic.task",
    "epic Demo\n    title Demo\n    status active\n",
  );
  const snapshot = await captureRepositorySourceSnapshot(root);
  await writeRepositoryFile(
    root,
    "wiki/specs/new-reference.md",
    "# Note\n\n```spec\nspec NewReference\nstatus proposed\nbasis inferred\nlocation docs\nderives_from [@task.Demo.T1]\n```\n",
  );

  await assert.rejects(
    assertRepositorySourceSnapshot(root, snapshot),
    /Repository source inventory changed after preflight/,
  );
});
