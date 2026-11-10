import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { discoverRepository } from "../repository.js";
import type { RepositoryDiscovery } from "../repository.js";
import {
  getEpicProgress,
  getNextTask,
  getPhaseProgress,
  getTaskReadiness,
  InvalidRepositoryError,
  validateRepository,
} from "../repository-graph.js";
import { parseEpicTask, parsePhaseTasks } from "../workflow-artifacts.js";

function fixture(path: string): string {
  return fileURLToPath(new URL(`../../test/fixtures/${path}`, import.meta.url));
}

async function writeRepositoryFile(
  root: string,
  path: string,
  source: string,
): Promise<void> {
  const absolutePath = join(root, path);
  await mkdir(dirname(absolutePath), { recursive: true });
  await writeFile(absolutePath, source, "utf8");
}

test("repository validation resolves logical IDs and reports source paths and lines", async () => {
  const root = await mkdtemp(join(tmpdir(), "code-spec-graph-references-"));
  try {
    const plan = await readFile(
      fixture("workflow/expected/plans/RebuildWorkflow.plan"),
      "utf8",
    );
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
      "            priority high",
      "            parent [@plan.RebuildWorkflow.O1]",
      "            blocked_by [@task.RebuildWorkflow.T100]",
      "            derives_from [@plan.RebuildWorkflow.O99]",
      "            satisfies [@plan.RebuildWorkflow.D1]",
      "",
    ].join("\n");
    const spec = await readFile(
      fixture("expected/qualified-references.spec"),
      "utf8",
    );

    await writeRepositoryFile(
      root,
      "workflow/plans/RebuildWorkflow.plan",
      plan,
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/RebuildWorkflow/epic.task",
      epic,
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/RebuildWorkflow/P3.task",
      phase,
    );
    await writeRepositoryFile(root, "specs/QualifiedReferences.spec", spec);

    const diagnostics = validateRepository(await discoverRepository(root));
    const has = (code: string, filePath: string, line: number) =>
      diagnostics.some(
        (diagnostic) =>
          diagnostic.code === code &&
          diagnostic.filePath === filePath &&
          diagnostic.line === line,
      );

    assert.ok(
      has(
        "INVALID_TASK_REFERENCE",
        "workflow/tasks/RebuildWorkflow/P3.task",
        8,
      ),
    );
    assert.ok(
      has(
        "UNRESOLVED_TASK_REFERENCE",
        "workflow/tasks/RebuildWorkflow/P3.task",
        9,
      ),
    );
    assert.ok(
      has(
        "UNRESOLVED_PLAN_OBJECT_REFERENCE",
        "workflow/tasks/RebuildWorkflow/P3.task",
        10,
      ),
    );
    assert.ok(
      has(
        "INVALID_PLAN_REFERENCE",
        "workflow/tasks/RebuildWorkflow/P3.task",
        11,
      ),
    );
    assert.ok(
      has("UNRESOLVED_TASK_REFERENCE", "specs/QualifiedReferences.spec", 5),
    );
    assert.ok(
      has(
        "UNRESOLVED_TASK_REFERENCE",
        "workflow/tasks/RebuildWorkflow/epic.task",
        7,
      ),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("repository validation accepts mixed spec provenance when both targets resolve", async () => {
  const root = await mkdtemp(
    join(tmpdir(), "code-spec-graph-valid-provenance-"),
  );
  try {
    const source = await readFile(
      fixture("expected/qualified-references.spec"),
      "utf8",
    );
    const spec = source.replace(
      /^derives_from\s+.*$/m,
      "derives_from [@plan.AlphaPlan.O1, @task.Alpha.T1]",
    );

    await writeRepositoryFile(
      root,
      "workflow/plans/AlphaPlan.plan",
      planSource(),
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/Alpha/epic.task",
      epicSource("Alpha"),
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/Alpha/P1.task",
      phaseSource("P1", queryTaskSource("T1", "open", "high")),
    );
    await writeRepositoryFile(root, "specs/QualifiedReferences.spec", spec);

    assert.deepEqual(validateRepository(await discoverRepository(root)), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("repository validation resolves repeated plan references across artifact kinds", async () => {
  const root = await mkdtemp(
    join(tmpdir(), "code-spec-graph-plan-reference-index-"),
  );
  try {
    const plan = [
      "plan AlphaPlan",
      "    title Example",
      "    goal",
      "        Example goal.",
      "    outcomes",
      "        O1 Example outcome.",
      "    decisions",
      "        D1 Example decision.",
      "    constraints",
      "        C1 Example constraint.",
      "    questions",
      "        Q1 Example question.",
      "    verification",
      "        V1 Example verification target.",
      "",
    ].join("\n");
    const validObjectIds = ["O1", "D1", "C1", "Q1", "V1"];
    const unresolvedObjectIds = ["O99", "D99", "C99", "Q99", "V99"];
    const repeated = (values: readonly string[]) =>
      Array.from({ length: 4 }, () => values).flat();
    const allReferences = repeated([...validObjectIds, ...unresolvedObjectIds]);
    const outcomeReferences = repeated(["O1", "O99"]);
    const referenceArray = (objectIds: readonly string[]) =>
      `[@plan.AlphaPlan.{${objectIds.join(",")}}]`;
    const epic = [
      "epic Alpha",
      "title Example",
      "status active",
      `derives_from @plan.AlphaPlan.{${allReferences.join(",")}}`,
      "blocked_by []",
      "",
    ].join("\n");
    const phase = [
      "phase P1",
      "    title Example",
      "    tasks",
      ...queryTaskSource("T1", "open", "high", [
        `derives_from ${referenceArray(allReferences)}`,
        `satisfies ${referenceArray(outcomeReferences)}`,
      ]),
      "",
    ].join("\n");
    const spec = (
      await readFile(fixture("expected/qualified-references.spec"), "utf8")
    ).replace(
      /^derives_from\s+.*$/m,
      `derives_from ${referenceArray(allReferences)}`,
    );

    await writeRepositoryFile(root, "workflow/plans/AlphaPlan.plan", plan);
    await writeRepositoryFile(root, "workflow/tasks/Alpha/epic.task", epic);
    await writeRepositoryFile(root, "workflow/tasks/Alpha/P1.task", phase);
    await writeRepositoryFile(root, "specs/QualifiedReferences.spec", spec);

    const discovery = await discoverRepository(root);
    const expectedDiagnosticsFor = (
      filePath: string,
      line: number,
      objectIds: readonly string[],
    ) =>
      objectIds.map((objectId) => ({
        code: "UNRESOLVED_PLAN_OBJECT_REFERENCE",
        filePath,
        line,
        message: `Plan object reference @plan.AlphaPlan.${objectId} does not resolve.`,
      }));
    const expectedDiagnostics = [
      ...expectedDiagnosticsFor(
        "specs/QualifiedReferences.spec",
        5,
        repeated(unresolvedObjectIds),
      ),
      ...expectedDiagnosticsFor(
        "workflow/tasks/Alpha/P1.task",
        8,
        repeated(unresolvedObjectIds),
      ),
      ...expectedDiagnosticsFor(
        "workflow/tasks/Alpha/P1.task",
        9,
        repeated(["O99"]),
      ),
      ...expectedDiagnosticsFor(
        "workflow/tasks/Alpha/epic.task",
        4,
        repeated(unresolvedObjectIds),
      ),
    ];

    assert.deepEqual(validateRepository(discovery), expectedDiagnostics);

    const planModel = discovery.plans[0]!.model;
    Object.assign(planModel, {
      outcomes: [
        ...planModel.outcomes,
        { id: "O99", title: "Added outcome", line: 20 },
      ],
    });
    assert.deepEqual(
      validateRepository(discovery),
      expectedDiagnostics.filter(
        ({ message }) =>
          message !==
          "Plan object reference @plan.AlphaPlan.O99 does not resolve.",
      ),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("bare task references resolve only inside their physical phase file", async () => {
  const root = await mkdtemp(
    join(tmpdir(), "code-spec-graph-local-task-reference-"),
  );
  try {
    await writeRepositoryFile(
      root,
      "workflow/tasks/Alpha/epic.task",
      epicSource("Alpha"),
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/Alpha/P1.task",
      phaseSource("P1", taskSource("T1")),
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/Alpha/P2.task",
      phaseSource("P2", taskSource("T2", ["parent [@T1]"])),
    );

    const diagnostics = validateRepository(await discoverRepository(root));

    assert.deepEqual(
      diagnostics.map(({ code, filePath }) => ({ code, filePath })),
      [
        {
          code: "UNRESOLVED_TASK_REFERENCE",
          filePath: "workflow/tasks/Alpha/P2.task",
        },
      ],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

function epicSource(id: string): string {
  return [
    `epic ${id}`,
    "    title Example",
    "    status active",
    "    blocked_by []",
    "",
  ].join("\n");
}

function phaseSource(id: string, tasks: readonly string[]): string {
  return [`phase ${id}`, "    title Example", "    tasks", ...tasks, ""].join(
    "\n",
  );
}

function taskSource(id: string, extra: readonly string[] = []): string[] {
  return [
    `        ${id}`,
    "            title Example task",
    "            status open",
    "            priority high",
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
    const spec = await readFile(
      fixture("expected/qualified-references.spec"),
      "utf8",
    );
    const alphaOne = phaseSource("P1", [...taskSource("T1")]);
    const alphaTwo = phaseSource("P2", [
      ...taskSource("T2", ["parent [@task.Alpha.T1]"]),
    ]);
    const alphaThree = phaseSource("P3", [...taskSource("T2")]);
    const betaOne = phaseSource("P1", [...taskSource("T1")]);
    const betaTwo = phaseSource("P2", [
      ...taskSource("T2", ["parent [@task.Alpha.T1]"]),
    ]);

    await writeRepositoryFile(root, "workflow/plans/AlphaPlan.plan", plan);
    await writeRepositoryFile(
      root,
      "workflow/plans/copies/AlphaPlan.plan",
      plan,
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/Alpha/epic.task",
      epicSource("Alpha"),
    );
    await writeRepositoryFile(root, "workflow/tasks/Alpha/P1.task", alphaOne);
    await writeRepositoryFile(root, "workflow/tasks/Alpha/P2.task", alphaTwo);
    await writeRepositoryFile(root, "workflow/tasks/Alpha/P3.task", alphaThree);
    await writeRepositoryFile(
      root,
      "workflow/tasks/Beta/epic.task",
      epicSource("Beta"),
    );
    await writeRepositoryFile(root, "workflow/tasks/Beta/P1.task", betaOne);
    await writeRepositoryFile(root, "workflow/tasks/Beta/P2.task", betaTwo);
    await writeRepositoryFile(
      root,
      "specs/first/QualifiedReferences.spec",
      spec,
    );
    await writeRepositoryFile(
      root,
      "specs/second/QualifiedReferences.spec",
      spec,
    );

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
          code === "TASK_PARENT_EPIC" &&
          filePath === "workflow/tasks/Beta/P2.task",
      ),
    );
    assert.ok(
      !diagnostics.some(
        ({ code, filePath }) =>
          code === "UNRESOLVED_TASK_REFERENCE" &&
          filePath === "workflow/tasks/Alpha/P2.task",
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
      ...taskSource("T1", ["parent [@task.Alpha.T2]"]),
      ...taskSource("T2", ["parent [@task.Alpha.T1]"]),
      ...taskSource("T3", ["blocked_by [@task.Alpha.T4]"]),
      ...taskSource("T4", ["blocked_by [@task.Alpha.T3]"]),
      ...taskSource("T5", ["blocked_by [@task.Alpha.T6]"]),
      ...taskSource("T6", ["parent [@task.Alpha.T5]"]),
    ];
    await writeRepositoryFile(
      root,
      "workflow/tasks/Alpha/epic.task",
      epicSource("Alpha"),
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/Alpha/P1.task",
      phaseSource("P1", cycleTasks),
    );

    const diagnostics = validateRepository(await discoverRepository(root));

    assert.ok(diagnostics.some(({ code }) => code === "TASK_PARENT_CYCLE"));
    assert.ok(diagnostics.some(({ code }) => code === "TASK_BLOCKER_CYCLE"));
    assert.deepEqual(
      diagnostics.filter(({ code }) => code === "TASK_EFFECTIVE_BLOCKER_CYCLE"),
      [
        {
          code: "TASK_EFFECTIVE_BLOCKER_CYCLE",
          filePath: "workflow/tasks/Alpha/P1.task",
          line: 28,
          message:
            "Effective blocking relationship cycle: @task.Alpha.T6 -> @task.Alpha.T6.",
        },
      ],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Epic inherited blockers remain part of effective-cycle validation", async () => {
  const root = await mkdtemp(join(tmpdir(), "code-spec-graph-epic-cycle-"));
  try {
    await writeRepositoryFile(
      root,
      "workflow/tasks/Alpha/epic.task",
      epicSource("Alpha").replace(
        "blocked_by []",
        "blocked_by [@task.Beta.T1]",
      ),
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/Beta/epic.task",
      epicSource("Beta"),
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/Alpha/P1.task",
      phaseSource("P1", queryTaskSource("T1", "open", "high")),
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/Beta/P1.task",
      phaseSource(
        "P1",
        queryTaskSource("T1", "open", "high", ["blocked_by [@task.Alpha.T1]"]),
      ),
    );

    const effectiveCycles = validateRepository(
      await discoverRepository(root),
    ).filter(({ code }) => code === "TASK_EFFECTIVE_BLOCKER_CYCLE");

    assert.deepEqual(effectiveCycles, [
      {
        code: "TASK_EFFECTIVE_BLOCKER_CYCLE",
        filePath: "workflow/tasks/Beta/P1.task",
        line: 8,
        message:
          "Effective blocking relationship cycle: @task.Alpha.T1 -> @task.Beta.T1 -> @task.Alpha.T1.",
      },
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("duplicate Epic IDs retain first-artifact blocker semantics during cycle validation", () => {
  const firstPath = "workflow/tasks/Alpha/epic.task";
  const duplicatePath = "workflow/tasks/Copy/epic.task";
  const first = parseEpicTask(epicSource("Alpha"), firstPath);
  const duplicate = parseEpicTask(
    epicSource("Alpha").replace("blocked_by []", "blocked_by [@task.Alpha.T1]"),
    firstPath,
  );
  const phases: RepositoryDiscovery["phases"][number][] = [];
  addLargeGraphPhase(phases, "Alpha", queryTaskSource("T1", "open", "high"));

  assert.deepEqual(
    validateRepository({
      plans: [],
      epics: [
        { path: firstPath, model: first.model, diagnostics: first.diagnostics },
        {
          path: duplicatePath,
          model: duplicate.model,
          diagnostics: duplicate.diagnostics,
        },
      ],
      logs: [],
      phases,
      specs: [],
    }),
    [
      {
        code: "DUPLICATE_EPIC_ID",
        filePath: duplicatePath,
        line: 1,
        message: `Epic ID Alpha is already declared in ${firstPath}.`,
      },
    ],
  );
});

test("task readiness fails closed when a parent reference is unresolved", async () => {
  const root = await mkdtemp(
    join(tmpdir(), "code-spec-graph-invalid-parent-query-"),
  );
  try {
    await writeRepositoryFile(
      root,
      "workflow/tasks/Alpha/epic.task",
      epicSource("Alpha"),
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/Alpha/P1.task",
      phaseSource("P1", [...taskSource("T1", ["parent [@task.Alpha.T404]"])]),
    );

    const discovery = await discoverRepository(root);

    assert.ok(
      validateRepository(discovery).some(
        ({ code }) => code === "UNRESOLVED_TASK_REFERENCE",
      ),
    );
    assert.throws(
      () => getTaskReadiness(discovery, "Alpha", "T1", "2026-09-26"),
      (error: unknown) =>
        error instanceof InvalidRepositoryError &&
        error.diagnostics.some(
          ({ code }) => code === "UNRESOLVED_TASK_REFERENCE",
        ),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("all task queries fail closed when duplicate task IDs make progress ambiguous", async () => {
  const root = await mkdtemp(
    join(tmpdir(), "code-spec-graph-duplicate-query-"),
  );
  try {
    await writeRepositoryFile(
      root,
      "workflow/tasks/Alpha/epic.task",
      epicSource("Alpha"),
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/Alpha/P1.task",
      phaseSource("P1", queryTaskSource("T1", "open", "high")),
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/Alpha/P2.task",
      phaseSource("P2", queryTaskSource("T1", "done", "medium")),
    );

    const discovery = await discoverRepository(root);

    assert.ok(
      validateRepository(discovery).some(
        ({ code }) => code === "DUPLICATE_TASK_ID",
      ),
    );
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
      ...queryTaskSource("T1", "open", "high", ["blocked_by [@task.Alpha.T9]"]),
      ...queryTaskSource("T1A", "open", "high", [
        "parent [@task.Alpha.T1]",
        "derives_from [@plan.AlphaPlan.D1]",
        "satisfies [@plan.AlphaPlan.O1]",
      ]),
      ...queryTaskSource("T1B", "open", "high", [
        "parent [@task.Alpha.T1]",
        "defer_until 2026-09-27",
      ]),
      ...queryTaskSource("T2", "open", "high", [
        "blocked_by [@task.Alpha.T10]",
      ]),
      ...queryTaskSource("T3", "draft", "high"),
      ...queryTaskSource("T8", "tombstone", "low", [
        "deletion_reason",
        "                Removed from active work.",
      ]),
      ...queryTaskSource("T9", "done", "low"),
      ...queryTaskSource("T10", "in_progress", "low"),
      ...queryTaskSource("T11", "tombstone", "low", [
        "deletion_reason",
        "                Replaced by a retained successor.",
      ]),
      ...queryTaskSource("T12", "in_progress", "high", [
        "blocked_by [@task.Alpha.T10]",
      ]),
      ...queryTaskSource("T12A", "open", "high", ["parent [@task.Alpha.T12]"]),
    ];
    await writeRepositoryFile(
      root,
      "workflow/plans/AlphaPlan.plan",
      planSource(),
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/Alpha/epic.task",
      epicSource("Alpha").replace(
        "blocked_by []",
        "blocked_by [@task.Delta.T8]",
      ),
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/Alpha/P1.task",
      phaseSource("P1", alphaTasks),
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/Beta/epic.task",
      epicSource("Beta").replace("status active", "status paused"),
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/Beta/P1.task",
      phaseSource("P1", queryTaskSource("T1", "open", "max")),
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/Gamma/epic.task",
      epicSource("Gamma").replace(
        "blocked_by []",
        "blocked_by [@task.Alpha.T10]",
      ),
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/Gamma/P1.task",
      phaseSource("P1", queryTaskSource("T1", "open", "high")),
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/Delta/epic.task",
      epicSource("Delta"),
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/Delta/P1.task",
      phaseSource(
        "P1",
        queryTaskSource("T8", "tombstone", "low", [
          "deletion_reason",
          "                Removed from active work.",
        ]),
      ),
    );

    const discovery = await discoverRepository(root);

    assert.deepEqual(validateRepository(discovery), []);
    assert.equal(
      getTaskReadiness(discovery, "Alpha", "T1", "2026-09-26")?.ready,
      false,
    );
    assert.equal(
      getTaskReadiness(discovery, "Alpha", "T1A", "2026-09-26")?.ready,
      true,
    );
    assert.equal(
      getTaskReadiness(discovery, "Alpha", "T1B", "2026-09-26")?.ready,
      false,
    );
    assert.equal(
      getTaskReadiness(discovery, "Alpha", "T1B", "2026-09-27")?.ready,
      true,
    );
    assert.equal(
      getTaskReadiness(discovery, "Alpha", "T2", "2026-09-26")?.ready,
      false,
    );
    assert.equal(
      getTaskReadiness(discovery, "Alpha", "T3", "2026-09-26")?.ready,
      false,
    );
    assert.equal(
      getTaskReadiness(discovery, "Alpha", "T8", "2026-09-26")?.ready,
      false,
    );
    assert.equal(
      getTaskReadiness(discovery, "Alpha", "T11", "2026-09-26")?.ready,
      false,
    );
    assert.equal(
      getTaskReadiness(discovery, "Alpha", "T12A", "2026-09-26")?.ready,
      false,
    );
    assert.equal(
      getTaskReadiness(discovery, "Beta", "T1", "2026-09-26")?.ready,
      false,
    );
    assert.equal(
      getTaskReadiness(discovery, "Gamma", "T1", "2026-09-26")?.ready,
      false,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("next task orders ready leaves by priority and numeric OrderedKey segments", async () => {
  const root = await mkdtemp(join(tmpdir(), "code-spec-graph-next-"));
  try {
    const tasks = [
      ...queryTaskSource("T1", "open", "high"),
      ...queryTaskSource("T1A10", "open", "max"),
      ...queryTaskSource("T1A2", "open", "max"),
      ...queryTaskSource("T2", "open", "max"),
      ...queryTaskSource("T10", "open", "max"),
    ];
    await writeRepositoryFile(
      root,
      "workflow/tasks/Alpha/epic.task",
      epicSource("Alpha"),
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/Alpha/P1.task",
      phaseSource("P1", tasks),
    );

    const next = getNextTask(await discoverRepository(root), "2026-09-26");

    assert.equal(next?.task.id, "T1A2");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("next task uses a text tie-break for equal natural IDs regardless of declaration order", async () => {
  const root = await mkdtemp(
    join(tmpdir(), "code-spec-graph-next-leading-zero-"),
  );
  try {
    await writeRepositoryFile(
      root,
      "workflow/tasks/Alpha/epic.task",
      epicSource("Alpha"),
    );

    for (const ids of [
      ["T1", "T01"],
      ["T01", "T1"],
    ]) {
      const tasks = ids.flatMap((id) => queryTaskSource(id, "open", "high"));
      await writeRepositoryFile(
        root,
        "workflow/tasks/Alpha/P1.task",
        phaseSource("P1", tasks),
      );

      const next = getNextTask(await discoverRepository(root), "2026-09-26");

      assert.equal(next?.task.id, "T01");
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("next task breaks a readiness tie by code-point Epic ID under every locale", async () => {
  const root = await mkdtemp(
    join(tmpdir(), "code-spec-graph-next-epic-order-"),
  );
  try {
    for (const epicId of ["AI-zeta", "Ai-alpha"]) {
      await writeRepositoryFile(
        root,
        `workflow/tasks/${epicId}/epic.task`,
        epicSource(epicId),
      );
      await writeRepositoryFile(
        root,
        `workflow/tasks/${epicId}/P1.task`,
        phaseSource("P1", queryTaskSource("T1", "open", "high")),
      );
    }

    const repositoryModule = fileURLToPath(
      new URL("../repository.js", import.meta.url),
    );
    const graphModule = fileURLToPath(
      new URL("../repository-graph.js", import.meta.url),
    );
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
        [
          "--input-type=module",
          "--eval",
          script,
          root,
          repositoryModule,
          graphModule,
        ],
        {
          encoding: "utf8",
          env: { ...process.env, LANG: locale, LC_ALL: locale },
        },
      );

      assert.equal(
        result.status,
        0,
        `readiness subprocess under ${locale}: ${result.stderr}`,
      );
      assert.equal(
        result.stdout,
        '"AI-zeta"',
        `Epic ID tie-break under ${locale}`,
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Epic and phase progress count non-tombstone leaf tasks once across phases", async () => {
  const root = await mkdtemp(join(tmpdir(), "code-spec-graph-progress-"));
  try {
    await writeRepositoryFile(
      root,
      "workflow/tasks/Alpha/epic.task",
      epicSource("Alpha"),
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/Alpha/P1.task",
      phaseSource("P1", [
        ...queryTaskSource("T1", "open", "high"),
        ...queryTaskSource("T2", "done", "medium"),
        ...queryTaskSource("T3", "tombstone", "low", [
          "deletion_reason",
          "                Removed from active work.",
        ]),
      ]),
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/Alpha/P2.task",
      phaseSource(
        "P2",
        queryTaskSource("T1A", "open", "high", ["parent [@task.Alpha.T1]"]),
      ),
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

test("large graph queries preserve results with linear relationship visits", () => {
  const rawDiscovery = largeGraphDiscovery();
  assert.deepEqual(validateRepository(rawDiscovery), []);
  const { discovery, counters } = trackGraphVisits(rawDiscovery);
  const graphSize = 1_024 + 512 + 65 + 65;
  const assertLinearVisits = (query: string): void => {
    const excessive = [
      counters.parentReads > graphSize * 8
        ? `parent reads ${counters.parentReads} > ${graphSize * 8}`
        : undefined,
      counters.epicVisits > graphSize * 8
        ? `Epic visits ${counters.epicVisits} > ${graphSize * 8}`
        : undefined,
      counters.edgeVisits > graphSize * 12
        ? `edge visits ${counters.edgeVisits} > ${graphSize * 12}`
        : undefined,
      counters.derivedBlockerEdgeVisits > graphSize * 12
        ? `derived blocker edges ${counters.derivedBlockerEdgeVisits} > ${graphSize * 12}`
        : undefined,
    ].filter((issue): issue is string => issue !== undefined);
    assert.deepEqual(
      excessive,
      [],
      `${query} exceeded linear visit bounds for graph size ${graphSize}`,
    );
  };

  const chainLeaf = getTaskReadiness(discovery, "AChain", "T512", "2026-09-27");
  assert.equal(chainLeaf?.ready, true);
  assert.deepEqual(chainLeaf?.reasons, []);
  assert.deepEqual(chainLeaf?.unresolvedBlockers, []);
  assert.equal(chainLeaf?.task.id, "T512");
  assertLinearVisits("getTaskReadiness");

  resetGraphVisitCounters(counters);
  const chainRoot = getTaskReadiness(discovery, "AChain", "T1", "2026-09-27");
  assert.equal(chainRoot?.ready, false);
  assert.deepEqual(chainRoot?.reasons, ["not-leaf"]);
  assert.deepEqual(chainRoot?.unresolvedBlockers, []);
  assertLinearVisits("getTaskReadiness for a parent");

  resetGraphVisitCounters(counters);
  const next = getNextTask(discovery, "2026-09-27");
  assert.equal(next?.epicId, "E00");
  assert.equal(next?.task.id, "T2");
  assert.equal(next?.task.priority, "max");
  assert.equal(next?.ready, true);
  assert.deepEqual(next?.reasons, []);
  assert.deepEqual(next?.unresolvedBlockers, []);
  assertLinearVisits("getNextTask");

  resetGraphVisitCounters(counters);
  assert.deepEqual(getEpicProgress(discovery, "E00"), {
    totalLeafTasks: 7,
    unfinishedLeafTasks: 5,
    finishedLeafTasks: 2,
    tombstoneLeafTasks: 1,
    statusCounts: { done: 2, open: 2, in_progress: 1, review: 1, draft: 1 },
  });
  assertLinearVisits("getEpicProgress");

  resetGraphVisitCounters(counters);
  assert.deepEqual(getPhaseProgress(discovery, "E00", "P1"), {
    totalLeafTasks: 7,
    unfinishedLeafTasks: 5,
    finishedLeafTasks: 2,
    tombstoneLeafTasks: 1,
    statusCounts: { done: 2, open: 2, in_progress: 1, review: 1, draft: 1 },
  });
  assertLinearVisits("getPhaseProgress");

  resetGraphVisitCounters(counters);
  assert.deepEqual(getEpicProgress(discovery, "AChain"), {
    totalLeafTasks: 1,
    unfinishedLeafTasks: 1,
    finishedLeafTasks: 0,
    tombstoneLeafTasks: 0,
    statusCounts: { open: 1 },
  });
  assertLinearVisits("getEpicProgress for a deep chain");

  resetGraphVisitCounters(counters);
  assert.deepEqual(getPhaseProgress(discovery, "AChain", "P1"), {
    totalLeafTasks: 1,
    unfinishedLeafTasks: 1,
    finishedLeafTasks: 0,
    tombstoneLeafTasks: 0,
    statusCounts: { open: 1 },
  });
  assertLinearVisits("getPhaseProgress for a deep chain");
});

test("valid deep chains with inherited satisfied blockers derive only linear blocker edges", () => {
  const rawDiscovery = satisfiedBlockerChainDiscovery(1_024);
  const { discovery, counters } = trackGraphVisits(rawDiscovery);
  const graphSize = 1_024 + 1 + 1_024 + 1_023 + 2 + 2;

  const diagnostics = validateRepository(discovery);
  const validationVisits = counters.derivedBlockerEdgeVisits;

  resetGraphVisitCounters(counters);
  const readiness = getTaskReadiness(
    discovery,
    "AChain",
    "T1024",
    "2026-09-27",
  );
  const readinessValidationVisits = counters.derivedBlockerEdgeVisits;
  const readinessRelationshipVisits = counters.edgeVisits;

  assert.deepEqual(diagnostics, []);
  assert.equal(readiness?.epicId, "AChain");
  assert.equal(readiness?.phaseId, "P1");
  assert.equal(readiness?.filePath, "workflow/tasks/AChain/P1.task");
  assert.equal(readiness?.ready, true);
  assert.deepEqual(readiness?.reasons, []);
  assert.deepEqual(readiness?.unresolvedBlockers, []);
  assert.equal(readiness?.task.id, "T1024");
  assert.equal(readiness?.task.status, "open");
  assert.ok(
    validationVisits <= graphSize * 12,
    `validateRepository derived ${validationVisits} blocker edges for graph size ${graphSize}`,
  );
  assert.ok(
    readinessValidationVisits <= graphSize * 12,
    `getTaskReadiness validation derived ${readinessValidationVisits} blocker edges for graph size ${graphSize}`,
  );
  assert.ok(
    readinessRelationshipVisits <= graphSize * 12,
    `getTaskReadiness enumerated ${readinessRelationshipVisits} graph relationships for graph size ${graphSize}`,
  );
});

function largeGraphDiscovery(): RepositoryDiscovery {
  const epics: RepositoryDiscovery["epics"][number][] = [];
  const phases: RepositoryDiscovery["phases"][number][] = [];
  const epicIds = [
    "AChain",
    ...Array.from(
      { length: 64 },
      (_, index) => `E${String(index).padStart(2, "0")}`,
    ),
  ];

  for (const epicId of epicIds) {
    const path = `workflow/tasks/${epicId}/epic.task`;
    const parsed = parseEpicTask(
      [
        `epic ${epicId}`,
        "    title Example",
        "    status active",
        "    blocked_by []",
        "",
      ].join("\n"),
      path,
    );
    epics.push({ path, model: parsed.model, diagnostics: parsed.diagnostics });
  }

  const chainTasks: string[] = [];
  for (let index = 1; index <= 512; index += 1) {
    const id = `T${index}`;
    const parent =
      index > 1 ? `            parent [@task.AChain.T${index - 1}]` : undefined;
    const blocker =
      index === 1 ? "            blocked_by [@task.E00.T1]" : undefined;
    chainTasks.push(
      [
        `        ${id}`,
        "            title Chain task",
        "            status open",
        index === 512
          ? "            priority max"
          : "            priority high",
        ...(parent ? [parent] : []),
        ...(blocker ? [blocker] : []),
      ].join("\n"),
    );
  }
  addLargeGraphPhase(phases, "AChain", chainTasks);

  for (let epicIndex = 0; epicIndex < 64; epicIndex += 1) {
    const epicId = `E${String(epicIndex).padStart(2, "0")}`;
    const tasks: string[] = [];
    for (let taskIndex = 1; taskIndex <= 8; taskIndex += 1) {
      const taskId = `T${taskIndex}`;
      const isFirstEpic = epicIndex === 0;
      const status =
        isFirstEpic && taskIndex === 1
          ? "done"
          : isFirstEpic && taskIndex === 3
            ? "tombstone"
            : isFirstEpic && taskIndex === 4
              ? "in_progress"
              : isFirstEpic && taskIndex === 5
                ? "done"
                : isFirstEpic && taskIndex === 6
                  ? "review"
                  : isFirstEpic && taskIndex === 7
                    ? "draft"
                    : "open";
      const priority =
        isFirstEpic && taskIndex === 2
          ? "max"
          : ["max", "high", "medium", "low", "low"][Math.min(taskIndex, 4)]!;
      tasks.push(
        [
          `        ${taskId}`,
          "            title Scaled task",
          `            status ${status}`,
          `            priority ${priority}`,
          ...(status === "tombstone"
            ? [
                "            deletion_reason",
                "                Removed from active work.",
              ]
            : []),
        ].join("\n"),
      );
    }
    addLargeGraphPhase(phases, epicId, tasks);
  }

  return { plans: [], epics, logs: [], phases, specs: [] };
}

function satisfiedBlockerChainDiscovery(
  taskCount: number,
): RepositoryDiscovery {
  const epics: RepositoryDiscovery["epics"][number][] = [];
  const phases: RepositoryDiscovery["phases"][number][] = [];

  for (const epicId of ["AChain", "ZBlocker"]) {
    const path = `workflow/tasks/${epicId}/epic.task`;
    const parsed = parseEpicTask(epicSource(epicId), path);
    epics.push({ path, model: parsed.model, diagnostics: parsed.diagnostics });
  }

  const tasks: string[] = [];
  for (let index = 1; index <= taskCount; index += 1) {
    const parent =
      index > 1 ? `            parent [@task.AChain.T${index - 1}]` : undefined;
    tasks.push(
      [
        `        T${index}`,
        "            title Chain task",
        "            status open",
        "            priority high",
        "            blocked_by [@task.ZBlocker.T1]",
        ...(parent ? [parent] : []),
      ].join("\n"),
    );
  }
  addLargeGraphPhase(phases, "AChain", tasks);
  addLargeGraphPhase(phases, "ZBlocker", queryTaskSource("T1", "done", "low"));
  return { plans: [], epics, logs: [], phases, specs: [] };
}

function addLargeGraphPhase(
  phases: RepositoryDiscovery["phases"][number][],
  epicId: string,
  taskSources: readonly string[],
): void {
  const path = `workflow/tasks/${epicId}/P1.task`;
  const parsed = parsePhaseTasks(
    [
      `phase P1`,
      "    title Scaled phase",
      "    tasks",
      ...taskSources,
      "",
    ].join("\n"),
    path,
  );
  assert.deepEqual(
    parsed.diagnostics,
    [],
    `synthetic phase ${epicId} should parse`,
  );
  phases.push({ path, model: parsed.model, diagnostics: parsed.diagnostics });
}

interface GraphVisitCounters {
  parentReads: number;
  epicVisits: number;
  edgeVisits: number;
  derivedBlockerEdgeVisits: number;
}

function resetGraphVisitCounters(counters: GraphVisitCounters): void {
  counters.parentReads = 0;
  counters.epicVisits = 0;
  counters.edgeVisits = 0;
  counters.derivedBlockerEdgeVisits = 0;
}

function trackGraphVisits(discovery: RepositoryDiscovery): {
  readonly discovery: RepositoryDiscovery;
  readonly counters: GraphVisitCounters;
} {
  const counters: GraphVisitCounters = {
    parentReads: 0,
    epicVisits: 0,
    edgeVisits: 0,
    derivedBlockerEdgeVisits: 0,
  };
  const trackBlockerReference = <T extends object>(reference: T): T =>
    new Proxy(reference, {
      get(target, property, receiver) {
        if (property === "line") counters.derivedBlockerEdgeVisits += 1;
        return Reflect.get(target, property, receiver);
      },
    });
  const trackEdges = <T>(
    edges: readonly T[],
    blockers = false,
  ): readonly T[] => {
    const trackReference = (reference: T): T => {
      if (blockers && typeof reference === "object" && reference !== null) {
        return trackBlockerReference(reference) as T;
      }
      return reference;
    };
    return new Proxy(edges, {
      get(target, property, receiver) {
        if (property === Symbol.iterator) {
          return function* () {
            for (let index = 0; index < target.length; index += 1) {
              counters.edgeVisits += 1;
              yield trackReference(target[index]!);
            }
          };
        }
        if (typeof property === "string" && /^\d+$/.test(property)) {
          counters.edgeVisits += 1;
          return trackReference(Reflect.get(target, property, receiver));
        }
        return Reflect.get(target, property, receiver);
      },
    });
  };
  const phases = discovery.phases.map((artifact) => ({
    ...artifact,
    model: {
      ...artifact.model,
      tasks: artifact.model.tasks.map(
        (task) =>
          new Proxy(task, {
            get(target, property, receiver) {
              if (property === "parent") {
                counters.parentReads += 1;
                return trackEdges(Reflect.get(target, property, receiver));
              }
              if (property === "blockedBy") {
                return trackEdges(
                  Reflect.get(target, property, receiver),
                  true,
                );
              }
              return Reflect.get(target, property, receiver);
            },
          }),
      ),
    },
  }));
  const epicArtifacts = discovery.epics.map((artifact) => ({
    ...artifact,
    model: new Proxy(artifact.model, {
      get(target, property, receiver) {
        if (property === "blockedBy") {
          return trackEdges(Reflect.get(target, property, receiver), true);
        }
        return Reflect.get(target, property, receiver);
      },
    }),
  }));
  const epics = new Proxy(epicArtifacts, {
    get(target, property, receiver) {
      if (property === Symbol.iterator) {
        return function* () {
          for (let index = 0; index < target.length; index += 1) {
            counters.epicVisits += 1;
            yield target[index]!;
          }
        };
      }
      if (typeof property === "string" && /^\d+$/.test(property))
        counters.epicVisits += 1;
      return Reflect.get(target, property, receiver);
    },
  });
  return { discovery: { ...discovery, epics, phases }, counters };
}

test("next task orders max, high, medium, then low priorities", async () => {
  const root = await mkdtemp(join(tmpdir(), "code-spec-graph-priority-ranks-"));
  try {
    const path = "workflow/tasks/Alpha/P1.task";
    const priorities = ["low", "medium", "high", "max"] as const;
    const tasks = priorities.flatMap((priority, index) =>
      queryTaskSource(`T${index + 1}`, "open", priority),
    );
    await writeRepositoryFile(
      root,
      "workflow/tasks/Alpha/epic.task",
      epicSource("Alpha"),
    );
    await writeRepositoryFile(root, path, phaseSource("P1", tasks));

    const observed: string[] = [];
    for (const expected of ["T4:max", "T3:high", "T2:medium", "T1:low"]) {
      const next = getNextTask(await discoverRepository(root), "2026-09-27");
      assert.ok(next);
      observed.push(`${next.task.id}:${next.task.priority}`);
      const current = await readFile(join(root, path), "utf8");
      const taskStart = current.indexOf(`        ${next.task.id}\n`);
      const statusLine = current.indexOf(
        "            status open\n",
        taskStart,
      );
      assert.notEqual(taskStart, -1);
      assert.notEqual(statusLine, -1);
      await writeFile(
        join(root, path),
        `${current.slice(0, statusLine)}            status done\n${current.slice(statusLine + "            status open\n".length)}`,
      );
      assert.equal(observed.at(-1), expected);
    }
    assert.deepEqual(observed, ["T4:max", "T3:high", "T2:medium", "T1:low"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
