import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { discoverRepository } from "../repository.js";
import { validateRepository } from "../repository-graph.js";

function fixture(path: string): string {
  return fileURLToPath(new URL(`../../test/fixtures/${path}`, import.meta.url));
}

async function writeRepositoryFile(root: string, path: string, source: string): Promise<void> {
  const absolutePath = join(root, path);
  await mkdir(dirname(absolutePath), { recursive: true });
  await writeFile(absolutePath, source, "utf8");
}

test("repository validation resolves logical IDs and reports source paths and lines", async () => {
  const root = await mkdtemp(join(tmpdir(), "code-spec-graph-references-"));
  try {
    const plan = await readFile(fixture("workflow/expected/plans/RebuildWorkflow.plan"), "utf8");
    const epic = await readFile(
      fixture("workflow/expected/tasks/RebuildWorkflow/epic.task"),
      "utf8",
    );
    const phase = [
      "phase P3",
      "    title Reference checks",
      "    tasks",
      "        T90",
      "            title Exercise graph reference validation",
      "            status open",
      "            priority P1",
      "            PARENT [@plan.RebuildWorkflow.O1]",
      "            BLOCKED_BY [@task.RebuildWorkflow.T100]",
      "            DERIVES_FROM [@plan.RebuildWorkflow.O99]",
      "            SATISFIES [@plan.RebuildWorkflow.D1]",
      "",
    ].join("\n");
    const spec = await readFile(fixture("expected/qualified-references.spec"), "utf8");

    await writeRepositoryFile(root, "workflow/plans/RebuildWorkflow.plan", plan);
    await writeRepositoryFile(root, "workflow/tasks/RebuildWorkflow/epic.task", epic);
    await writeRepositoryFile(root, "workflow/tasks/RebuildWorkflow/P3.task", phase);
    await writeRepositoryFile(root, "specs/QualifiedReferences.spec", spec);

    const diagnostics = validateRepository(await discoverRepository(root));
    const has = (code: string, filePath: string, line: number) =>
      diagnostics.some(
        (diagnostic) =>
          diagnostic.code === code && diagnostic.filePath === filePath && diagnostic.line === line,
      );

    assert.ok(has("INVALID_TASK_REFERENCE", "workflow/tasks/RebuildWorkflow/P3.task", 8));
    assert.ok(has("UNRESOLVED_TASK_REFERENCE", "workflow/tasks/RebuildWorkflow/P3.task", 9));
    assert.ok(
      has("UNRESOLVED_PLAN_OBJECT_REFERENCE", "workflow/tasks/RebuildWorkflow/P3.task", 10),
    );
    assert.ok(has("INVALID_PLAN_REFERENCE", "workflow/tasks/RebuildWorkflow/P3.task", 11));
    assert.ok(has("UNRESOLVED_TASK_REFERENCE", "specs/QualifiedReferences.spec", 5));
    assert.ok(has("UNRESOLVED_TASK_REFERENCE", "workflow/tasks/RebuildWorkflow/epic.task", 7));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

function epicSource(id: string): string {
  return [`epic ${id}`, "    title Example", "    status active", "    BLOCKED_BY []", ""].join(
    "\n",
  );
}

function phaseSource(id: string, tasks: readonly string[]): string {
  return [`phase ${id}`, "    title Example", "    tasks", ...tasks, ""].join("\n");
}

function taskSource(id: string, extra: readonly string[] = []): string[] {
  return [
    `        ${id}`,
    "            title Example task",
    "            status open",
    "            priority P1",
    ...extra.map((line) => `            ${line}`),
  ];
}

test("repository IDs are unique across artifacts while parent scope stays inside an Epic", async () => {
  const root = await mkdtemp(join(tmpdir(), "code-spec-graph-identities-"));
  try {
    const plan = [
      "plan AlphaPlan",
      "    title Example",
      "    goal",
      "        Example goal.",
      "    outcomes",
      "        O1 Example outcome.",
      "",
    ].join("\n");
    const spec = await readFile(fixture("expected/qualified-references.spec"), "utf8");
    const alphaOne = phaseSource("P1", [...taskSource("T1")]);
    const alphaTwo = phaseSource("P2", [...taskSource("T2", ["PARENT [@task.Alpha.T1]"])]);
    const alphaThree = phaseSource("P3", [...taskSource("T2")]);
    const betaOne = phaseSource("P1", [...taskSource("T1")]);
    const betaTwo = phaseSource("P2", [...taskSource("T2", ["PARENT [@task.Alpha.T1]"])]);

    await writeRepositoryFile(root, "workflow/plans/AlphaPlan.plan", plan);
    await writeRepositoryFile(root, "workflow/plans/copies/AlphaPlan.plan", plan);
    await writeRepositoryFile(root, "workflow/tasks/Alpha/epic.task", epicSource("Alpha"));
    await writeRepositoryFile(root, "workflow/tasks/Alpha/P1.task", alphaOne);
    await writeRepositoryFile(root, "workflow/tasks/Alpha/P2.task", alphaTwo);
    await writeRepositoryFile(root, "workflow/tasks/Alpha/P3.task", alphaThree);
    await writeRepositoryFile(root, "workflow/tasks/Beta/epic.task", epicSource("Beta"));
    await writeRepositoryFile(root, "workflow/tasks/Beta/P1.task", betaOne);
    await writeRepositoryFile(root, "workflow/tasks/Beta/P2.task", betaTwo);
    await writeRepositoryFile(root, "specs/first/QualifiedReferences.spec", spec);
    await writeRepositoryFile(root, "specs/second/QualifiedReferences.spec", spec);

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
    const codes = new Set(diagnostics.map(({ code }) => code));

    assert.ok(codes.has("DUPLICATE_PLAN_ID"));
    assert.ok(codes.has("DUPLICATE_SPEC_ID"));
    assert.ok(codes.has("DUPLICATE_EPIC_ID"));
    assert.ok(codes.has("DUPLICATE_PHASE_ID"));
    assert.ok(codes.has("DUPLICATE_TASK_ID"));
    assert.ok(
      diagnostics.some(
        ({ code, filePath }) =>
          code === "TASK_PARENT_EPIC" && filePath === "workflow/tasks/Beta/P2.task",
      ),
    );
    assert.ok(
      !diagnostics.some(
        ({ code, filePath }) =>
          code === "UNRESOLVED_TASK_REFERENCE" && filePath === "workflow/tasks/Alpha/P2.task",
      ),
      "a child can resolve its parent in another phase of the same Epic",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("repository validation rejects parent, direct blocker, and inherited blocker cycles", async () => {
  const root = await mkdtemp(join(tmpdir(), "code-spec-graph-cycles-"));
  try {
    const cycleTasks = [
      ...taskSource("T1", ["PARENT [@task.Alpha.T2]"]),
      ...taskSource("T2", ["PARENT [@task.Alpha.T1]"]),
      ...taskSource("T3", ["BLOCKED_BY [@task.Alpha.T4]"]),
      ...taskSource("T4", ["BLOCKED_BY [@task.Alpha.T3]"]),
      ...taskSource("T5", ["BLOCKED_BY [@task.Alpha.T6]"]),
      ...taskSource("T6", ["PARENT [@task.Alpha.T5]"]),
    ];
    await writeRepositoryFile(root, "workflow/tasks/Alpha/epic.task", epicSource("Alpha"));
    await writeRepositoryFile(root, "workflow/tasks/Alpha/P1.task", phaseSource("P1", cycleTasks));

    const diagnostics = validateRepository(await discoverRepository(root));

    assert.ok(diagnostics.some(({ code }) => code === "TASK_PARENT_CYCLE"));
    assert.ok(diagnostics.some(({ code }) => code === "TASK_BLOCKER_CYCLE"));
    assert.ok(
      diagnostics.some(
        ({ code, filePath, line }) =>
          code === "TASK_EFFECTIVE_BLOCKER_CYCLE" &&
          filePath === "workflow/tasks/Alpha/P1.task" &&
          line === 28,
      ),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
