import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { discoverRepository } from "../repository.js";
import {
  getEpicProgress,
  getNextTask,
  getPhaseProgress,
  getTaskReadiness,
  InvalidRepositoryError,
  validateRepository,
} from "../repository-graph.js";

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

test("repository validation accepts mixed spec provenance when both targets resolve", async () => {
  const root = await mkdtemp(join(tmpdir(), "code-spec-graph-valid-provenance-"));
  try {
    const source = await readFile(fixture("expected/qualified-references.spec"), "utf8");
    const spec = source.replace(
      /^DERIVES_FROM\s+.*$/m,
      "DERIVES_FROM [@plan.AlphaPlan.O1, @task.Alpha.T1]",
    );

    await writeRepositoryFile(root, "workflow/plans/AlphaPlan.plan", planSource());
    await writeRepositoryFile(root, "workflow/tasks/Alpha/epic.task", epicSource("Alpha"));
    await writeRepositoryFile(
      root,
      "workflow/tasks/Alpha/P1.task",
      phaseSource("P1", queryTaskSource("T1", "open", "P1")),
    );
    await writeRepositoryFile(root, "specs/QualifiedReferences.spec", spec);

    assert.deepEqual(validateRepository(await discoverRepository(root)), []);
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

test("task readiness fails closed when a parent reference is unresolved", async () => {
  const root = await mkdtemp(join(tmpdir(), "code-spec-graph-invalid-parent-query-"));
  try {
    await writeRepositoryFile(root, "workflow/tasks/Alpha/epic.task", epicSource("Alpha"));
    await writeRepositoryFile(
      root,
      "workflow/tasks/Alpha/P1.task",
      phaseSource("P1", [...taskSource("T1", ["PARENT [@task.Alpha.T404]"])]),
    );

    const discovery = await discoverRepository(root);

    assert.ok(
      validateRepository(discovery).some(({ code }) => code === "UNRESOLVED_TASK_REFERENCE"),
    );
    assert.throws(
      () => getTaskReadiness(discovery, "Alpha", "T1", "2026-09-26"),
      (error: unknown) =>
        error instanceof InvalidRepositoryError &&
        error.diagnostics.some(({ code }) => code === "UNRESOLVED_TASK_REFERENCE"),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("all task queries fail closed when duplicate task IDs make progress ambiguous", async () => {
  const root = await mkdtemp(join(tmpdir(), "code-spec-graph-duplicate-query-"));
  try {
    await writeRepositoryFile(root, "workflow/tasks/Alpha/epic.task", epicSource("Alpha"));
    await writeRepositoryFile(
      root,
      "workflow/tasks/Alpha/P1.task",
      phaseSource("P1", queryTaskSource("T1", "open", "P1")),
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/Alpha/P2.task",
      phaseSource("P2", queryTaskSource("T1", "done", "P2")),
    );

    const discovery = await discoverRepository(root);

    assert.ok(validateRepository(discovery).some(({ code }) => code === "DUPLICATE_TASK_ID"));
    const queries = [
      () => getTaskReadiness(discovery, "Alpha", "T1", "2026-09-26"),
      () => getNextTask(discovery, "2026-09-26"),
      () => getEpicProgress(discovery, "Alpha"),
      () => getPhaseProgress(discovery, "Alpha", "P1"),
    ];
    for (const query of queries) {
      assert.throws(
        query,
        (error: unknown) =>
          error instanceof InvalidRepositoryError &&
          error.diagnostics.some(({ code }) => code === "DUPLICATE_TASK_ID"),
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

function queryTaskSource(
  id: string,
  status: string,
  priority: string,
  relationships: readonly string[] = [],
): string[] {
  return [
    `        ${id}`,
    "            title Example task",
    `            status ${status}`,
    `            priority ${priority}`,
    ...relationships.map((line) => `            ${line}`),
  ];
}

function planSource(): string {
  return [
    "plan AlphaPlan",
    "    title Example",
    "    goal",
    "        Example goal.",
    "    outcomes",
    "        O1 Example outcome.",
    "    decisions",
    "        D1 Example decision.",
    "",
  ].join("\n");
}

test("task readiness applies inherited blockers, tombstones, active Epics, and inclusive defer dates", async () => {
  const root = await mkdtemp(join(tmpdir(), "code-spec-graph-readiness-"));
  try {
    const alphaTasks = [
      ...queryTaskSource("T1", "open", "P1", ["BLOCKED_BY [@task.Alpha.T9]"]),
      ...queryTaskSource("T1A", "open", "P1", [
        "PARENT [@task.Alpha.T1]",
        "DERIVES_FROM [@plan.AlphaPlan.D1]",
        "SATISFIES [@plan.AlphaPlan.O1]",
      ]),
      ...queryTaskSource("T1B", "open", "P1", [
        "PARENT [@task.Alpha.T1]",
        "defer-until 2026-09-27",
      ]),
      ...queryTaskSource("T2", "open", "P1", ["BLOCKED_BY [@task.Alpha.T10]"]),
      ...queryTaskSource("T3", "draft", "P1"),
      ...queryTaskSource("T8", "tombstone", "P4", [
        "deletion-reason",
        "                Removed from active work.",
      ]),
      ...queryTaskSource("T9", "done", "P4"),
      ...queryTaskSource("T10", "in_progress", "P4"),
      ...queryTaskSource("T11", "tombstone", "P4", [
        "deletion-reason",
        "                Replaced by a retained successor.",
      ]),
      ...queryTaskSource("T12", "in_progress", "P1", ["BLOCKED_BY [@task.Alpha.T10]"]),
      ...queryTaskSource("T12A", "open", "P1", ["PARENT [@task.Alpha.T12]"]),
    ];
    await writeRepositoryFile(root, "workflow/plans/AlphaPlan.plan", planSource());
    await writeRepositoryFile(
      root,
      "workflow/tasks/Alpha/epic.task",
      epicSource("Alpha").replace("BLOCKED_BY []", "BLOCKED_BY [@task.Delta.T8]"),
    );
    await writeRepositoryFile(root, "workflow/tasks/Alpha/P1.task", phaseSource("P1", alphaTasks));
    await writeRepositoryFile(
      root,
      "workflow/tasks/Beta/epic.task",
      epicSource("Beta").replace("status active", "status paused"),
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/Beta/P1.task",
      phaseSource("P1", queryTaskSource("T1", "open", "P0")),
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/Gamma/epic.task",
      epicSource("Gamma").replace("BLOCKED_BY []", "BLOCKED_BY [@task.Alpha.T10]"),
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/Gamma/P1.task",
      phaseSource("P1", queryTaskSource("T1", "open", "P1")),
    );
    await writeRepositoryFile(root, "workflow/tasks/Delta/epic.task", epicSource("Delta"));
    await writeRepositoryFile(
      root,
      "workflow/tasks/Delta/P1.task",
      phaseSource(
        "P1",
        queryTaskSource("T8", "tombstone", "P4", [
          "deletion-reason",
          "                Removed from active work.",
        ]),
      ),
    );

    const discovery = await discoverRepository(root);

    assert.deepEqual(validateRepository(discovery), []);
    assert.equal(getTaskReadiness(discovery, "Alpha", "T1", "2026-09-26")?.ready, false);
    assert.equal(getTaskReadiness(discovery, "Alpha", "T1A", "2026-09-26")?.ready, true);
    assert.equal(getTaskReadiness(discovery, "Alpha", "T1B", "2026-09-26")?.ready, false);
    assert.equal(getTaskReadiness(discovery, "Alpha", "T1B", "2026-09-27")?.ready, true);
    assert.equal(getTaskReadiness(discovery, "Alpha", "T2", "2026-09-26")?.ready, false);
    assert.equal(getTaskReadiness(discovery, "Alpha", "T3", "2026-09-26")?.ready, false);
    assert.equal(getTaskReadiness(discovery, "Alpha", "T8", "2026-09-26")?.ready, false);
    assert.equal(getTaskReadiness(discovery, "Alpha", "T11", "2026-09-26")?.ready, false);
    assert.equal(getTaskReadiness(discovery, "Alpha", "T12A", "2026-09-26")?.ready, false);
    assert.equal(getTaskReadiness(discovery, "Beta", "T1", "2026-09-26")?.ready, false);
    assert.equal(getTaskReadiness(discovery, "Gamma", "T1", "2026-09-26")?.ready, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("next task orders ready leaves by priority and numeric OrderedKey segments", async () => {
  const root = await mkdtemp(join(tmpdir(), "code-spec-graph-next-"));
  try {
    const tasks = [
      ...queryTaskSource("T1", "open", "P1"),
      ...queryTaskSource("T1A10", "open", "P0"),
      ...queryTaskSource("T1A2", "open", "P0"),
      ...queryTaskSource("T2", "open", "P0"),
      ...queryTaskSource("T10", "open", "P0"),
    ];
    await writeRepositoryFile(root, "workflow/tasks/Alpha/epic.task", epicSource("Alpha"));
    await writeRepositoryFile(root, "workflow/tasks/Alpha/P1.task", phaseSource("P1", tasks));

    const next = getNextTask(await discoverRepository(root), "2026-09-26");

    assert.equal(next?.task.id, "T1A2");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("next task breaks a readiness tie by code-point Epic ID under every locale", async () => {
  const root = await mkdtemp(join(tmpdir(), "code-spec-graph-next-epic-order-"));
  try {
    for (const epicId of ["AI-zeta", "Ai-alpha"]) {
      await writeRepositoryFile(root, `workflow/tasks/${epicId}/epic.task`, epicSource(epicId));
      await writeRepositoryFile(
        root,
        `workflow/tasks/${epicId}/P1.task`,
        phaseSource("P1", queryTaskSource("T1", "open", "P1")),
      );
    }

    const repositoryModule = fileURLToPath(new URL("../repository.js", import.meta.url));
    const graphModule = fileURLToPath(new URL("../repository-graph.js", import.meta.url));
    const script = [
      'import { pathToFileURL } from "node:url";',
      "const { discoverRepository } = await import(pathToFileURL(process.argv[2]));",
      "const { getNextTask } = await import(pathToFileURL(process.argv[3]));",
      "const discovery = await discoverRepository(process.argv[1]);",
      'process.stdout.write(JSON.stringify(getNextTask(discovery, "2026-09-26")?.epicId));',
    ].join("\n");

    for (const locale of ["en_US.UTF-8", "tr_TR.UTF-8"]) {
      const result = spawnSync(
        process.execPath,
        ["--input-type=module", "--eval", script, root, repositoryModule, graphModule],
        {
          encoding: "utf8",
          env: { ...process.env, LANG: locale, LC_ALL: locale },
        },
      );

      assert.equal(result.status, 0, `readiness subprocess under ${locale}: ${result.stderr}`);
      assert.equal(result.stdout, '"AI-zeta"', `Epic ID tie-break under ${locale}`);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Epic and phase progress count non-tombstone leaf tasks once across phases", async () => {
  const root = await mkdtemp(join(tmpdir(), "code-spec-graph-progress-"));
  try {
    await writeRepositoryFile(root, "workflow/tasks/Alpha/epic.task", epicSource("Alpha"));
    await writeRepositoryFile(
      root,
      "workflow/tasks/Alpha/P1.task",
      phaseSource("P1", [
        ...queryTaskSource("T1", "open", "P1"),
        ...queryTaskSource("T2", "done", "P2"),
        ...queryTaskSource("T3", "tombstone", "P4", [
          "deletion-reason",
          "                Removed from active work.",
        ]),
      ]),
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/Alpha/P2.task",
      phaseSource("P2", queryTaskSource("T1A", "open", "P1", ["PARENT [@task.Alpha.T1]"])),
    );

    const discovery = await discoverRepository(root);
    const epicProgress = getEpicProgress(discovery, "Alpha");
    const parentPhaseProgress = getPhaseProgress(discovery, "Alpha", "P1");
    const childPhaseProgress = getPhaseProgress(discovery, "Alpha", "P2");

    assert.deepEqual(epicProgress, {
      totalLeafTasks: 2,
      unfinishedLeafTasks: 1,
      finishedLeafTasks: 1,
      tombstoneLeafTasks: 1,
      statusCounts: { open: 1, done: 1 },
    });
    assert.equal(parentPhaseProgress?.totalLeafTasks, 1);
    assert.equal(parentPhaseProgress?.finishedLeafTasks, 1);
    assert.equal(childPhaseProgress?.totalLeafTasks, 1);
    assert.equal(childPhaseProgress?.unfinishedLeafTasks, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
