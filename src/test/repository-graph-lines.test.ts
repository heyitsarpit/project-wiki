import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { discoverRepository } from "../repository.js";
import { validateRepository } from "../repository-graph.js";

async function writeRepositoryFile(
  root: string,
  path: string,
  source: string,
): Promise<void> {
  const absolutePath = join(root, path);
  await mkdir(dirname(absolutePath), { recursive: true });
  await writeFile(absolutePath, source, "utf8");
}

test("duplicate plan, Epic, and phase IDs report their declaration line after leading blanks", async () => {
  const root = await mkdtemp(join(tmpdir(), "code-spec-graph-identity-lines-"));
  try {
    const plan = [
      "",
      "",
      "plan AlphaPlan",
      "    title Example",
      "    goal",
      "        Example goal.",
      "",
    ].join("\n");
    const epic = [
      "",
      "",
      "epic Alpha",
      "    title Example",
      "    status active",
      "",
    ].join("\n");
    const phase = [
      "",
      "",
      "phase P1",
      "    title Example",
      "    tasks",
      "",
    ].join("\n");

    await writeRepositoryFile(root, "workflow/plans/AlphaPlan.plan", plan);
    await writeRepositoryFile(
      root,
      "workflow/plans/copies/AlphaPlan.plan",
      plan,
    );
    await writeRepositoryFile(root, "workflow/tasks/Alpha/epic.task", epic);
    await writeRepositoryFile(root, "workflow/tasks/Alpha/P1.task", phase);

    const discovery = await discoverRepository(root);
    const duplicateSnapshot = {
      ...discovery,
      epics: [
        ...discovery.epics,
        { ...discovery.epics[0]!, path: "workflow/tasks/Copy/epic.task" },
      ],
      phases: [
        ...discovery.phases,
        { ...discovery.phases[0]!, path: "workflow/tasks/Alpha/P1-copy.task" },
      ],
    };
    const diagnostics = validateRepository(duplicateSnapshot);
    const sourceLines = (code: string, filePath: string) =>
      diagnostics.find(
        (diagnostic) =>
          diagnostic.code === code && diagnostic.filePath === filePath,
      )?.line;

    assert.equal(
      sourceLines("DUPLICATE_PLAN_ID", "workflow/plans/copies/AlphaPlan.plan"),
      3,
    );
    assert.equal(
      sourceLines("DUPLICATE_EPIC_ID", "workflow/tasks/Copy/epic.task"),
      3,
    );
    assert.equal(
      sourceLines("DUPLICATE_PHASE_ID", "workflow/tasks/Alpha/P1-copy.task"),
      3,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
