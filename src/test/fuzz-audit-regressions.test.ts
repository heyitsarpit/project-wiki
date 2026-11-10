import assert from "node:assert/strict";
import {
  chmod,
  mkdir,
  mkdtemp,
  rmdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { getNextTask, validateRepository } from "../repository-graph.js";
import { parseEpicTask, parsePhaseTasks } from "../workflow-artifacts.js";
import {
  createCaseRandom,
  graphOracle,
  shrinkFuzzInput,
  expectedTreeAfterChanges,
  snapshotTree,
  assertCompleteTreeState,
  transactionRollbackOperations,
  verifyTransactionScenarioForShrinking,
  verifyCoordinatorTransactionScenarioForShrinking,
  verifySchemaDiagnosticsScenarioForShrinking,
  type GeneratedTask,
} from "../fuzz.js";

const NATURAL_TASK_IDS = ["T1", "T1A", "T1A1A2B", "T2", "T10", "T11"] as const;

test("Spec schema shrink verification ignores malformed scenario shapes", () => {
  assert.equal(
    verifySchemaDiagnosticsScenarioForShrinking(
      JSON.stringify({ kind: "spec-schema", expected: null }),
    ),
    false,
  );
  assert.equal(
    verifySchemaDiagnosticsScenarioForShrinking(
      JSON.stringify({
        kind: "spec-schema",
        source: "spec X",
        projection: {},
        expected: { admitted: false, diagnostics: [{ code: 42 }] },
      }),
    ),
    false,
  );
});

test("coordinator transaction-fault shrinker preserves checked replay inputs", async (t) => {
  const sandbox = await mkdtemp(
    join(tmpdir(), "workflow-fuzz-coordinator-shrink-"),
  );
  t.after(async () => rm(sandbox, { recursive: true, force: true }));
  const input = JSON.stringify(
    {
      kind: "coordinator-transaction-fault",
      mode: 5,
      failure: { stageInstallCall: 2, incompleteRollback: false },
      changes: [
        { path: "a-create.txt", expected: null, content: "create payload" },
        {
          path: "b-update.txt",
          expected: "before update",
          content: "after update",
        },
        { path: "c-delete.txt", expected: "before delete", content: null },
      ],
      expectedBefore: {
        "b-update.txt": "before update",
        "c-delete.txt": "before delete",
      },
      expectedAfter: {
        "a-create.txt": "create payload",
        "b-update.txt": "after update",
      },
      expectedActions: [
        { path: "a-create.txt", action: "create" },
        { path: "b-update.txt", action: "update" },
        { path: "c-delete.txt", action: "delete" },
      ],
    },
    null,
    2,
  );
  const shrunk = shrinkFuzzInput("coordinator-transaction-fault", input);

  assert.ok(shrunk.length > 0);
  assert.deepEqual(
    shrunk,
    shrinkFuzzInput("coordinator-transaction-fault", input),
  );
  assert.ok(shrunk.every((candidate) => !candidate.includes(sandbox)));
  assert.equal(
    await verifyCoordinatorTransactionScenarioForShrinking(shrunk[0]!, sandbox),
    false,
  );
});

test("case random stream is stable per replay identity and sensitive to case index", () => {
  const stream = (caseIndex: number): readonly number[] => {
    const random = createCaseRandom(24_301, "reference-graph", caseIndex);
    return Array.from({ length: 8 }, () => random.nextUint());
  };
  assert.deepEqual(stream(17), stream(17));
  assert.notDeepEqual(stream(17), stream(18));
});

test("tree snapshots observe empty directories, file modes, and symlink targets", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-fuzz-tree-snapshot-"));
  t.after(async () => rm(root, { recursive: true, force: true }));

  const emptyDirectory = join(root, "empty");
  const nestedDirectory = join(root, "nested");
  const filePath = join(nestedDirectory, "record.txt");
  const linkPath = join(root, "record-link");
  const protoPath = join(root, "__proto__");
  await mkdir(emptyDirectory);
  await mkdir(nestedDirectory);
  await writeFile(filePath, "snapshot payload\n", "utf8");
  await chmod(filePath, 0o640);
  await symlink("nested/record.txt", linkPath);
  await writeFile(protoPath, "prototype-shaped filename\n", "utf8");
  await chmod(protoPath, 0o644);

  const baseline = await snapshotTree(root);
  assert.equal(baseline.empty?.kind, "directory");
  assert.equal(
    baseline.empty?.kind === "directory"
      ? typeof baseline.empty.mode
      : undefined,
    "number",
  );
  assert.deepEqual(baseline["nested/record.txt"], {
    kind: "file",
    mode: 0o640,
    content: "snapshot payload\n",
  });
  assert.deepEqual(baseline["record-link"], {
    kind: "symlink",
    target: "nested/record.txt",
  });
  assert.equal(Object.hasOwn(baseline, "__proto__"), true);
  assert.deepEqual(baseline["__proto__"], {
    kind: "file",
    mode: 0o644,
    content: "prototype-shaped filename\n",
  });

  await chmod(filePath, 0o600);
  const changedMode = await snapshotTree(root);
  assert.notDeepEqual(changedMode, baseline);
  assert.equal(
    changedMode["nested/record.txt"]?.kind === "file"
      ? changedMode["nested/record.txt"].mode
      : undefined,
    0o600,
  );

  await rmdir(emptyDirectory);
  const removedEmptyDirectory = await snapshotTree(root);
  assert.notDeepEqual(removedEmptyDirectory, changedMode);
  assert.equal(removedEmptyDirectory.empty, undefined);

  await rm(linkPath);
  await symlink("nested/other.txt", linkPath);
  const changedLinkTarget = await snapshotTree(root);
  assert.notDeepEqual(changedLinkTarget, removedEmptyDirectory);
  assert.deepEqual(changedLinkTarget["record-link"], {
    kind: "symlink",
    target: "nested/other.txt",
  });
});

test("complete transaction snapshots reject mode, directory, symlink, and extra-entry drift", () => {
  const expected = {
    "empty-directory": { kind: "directory", mode: 0o755 },
    "record.txt": { kind: "file", mode: 0o640, content: "stable\n" },
    "record-link": { kind: "symlink", target: "record.txt" },
  } as const;
  assert.doesNotThrow(() => assertCompleteTreeState(expected, expected));
  assert.throws(() => {
    const { "empty-directory": _omitted, ...actual } = expected;
    assertCompleteTreeState(actual, expected);
  });
  assert.throws(() =>
    assertCompleteTreeState(
      {
        ...expected,
        "record.txt": { kind: "file", mode: 0o600, content: "stable\n" },
      },
      expected,
    ),
  );
  assert.throws(() =>
    assertCompleteTreeState(
      { ...expected, "record-link": { kind: "symlink", target: "other.txt" } },
      expected,
    ),
  );
  assert.throws(() =>
    assertCompleteTreeState(
      {
        ...expected,
        "unexpected-link": { kind: "symlink", target: "missing" },
      },
      expected,
    ),
  );
});

test("transaction expectations preserve prototype-shaped POSIX target names", () => {
  const empty = {};
  const expected = expectedTreeAfterChanges(empty, [
    {
      path: "__proto__",
      expected: null,
      content: "prototype-named file",
      mode: 0o600,
    },
    {
      path: "constructor",
      expected: null,
      content: "constructor-named file",
      mode: 0o640,
    },
  ]);
  assert.equal(Object.hasOwn(expected, "__proto__"), true);
  assert.deepEqual(expected["__proto__"], {
    kind: "file",
    mode: 0o600,
    content: "prototype-named file",
  });
  assert.deepEqual(expected.constructor, {
    kind: "file",
    mode: 0o640,
    content: "constructor-named file",
  });
});

function compareNaturalTaskId(left: string, right: string): number {
  const leftSegments = left.slice(1).match(/\d+|[A-Za-z]+/g) ?? [];
  const rightSegments = right.slice(1).match(/\d+|[A-Za-z]+/g) ?? [];
  for (
    let index = 0;
    index < Math.min(leftSegments.length, rightSegments.length);
    index += 1
  ) {
    const leftSegment = leftSegments[index]!;
    const rightSegment = rightSegments[index]!;
    const leftNumeric = /^\d+$/.test(leftSegment);
    const rightNumeric = /^\d+$/.test(rightSegment);
    const order =
      leftNumeric && rightNumeric
        ? leftSegment.length - rightSegment.length ||
          (leftSegment < rightSegment ? -1 : leftSegment > rightSegment ? 1 : 0)
        : leftSegment < rightSegment
          ? -1
          : leftSegment > rightSegment
            ? 1
            : 0;
    if (order !== 0) return order;
  }
  return leftSegments.length - rightSegments.length;
}

test("transaction shrink replay creates parents for nested create targets", async (t) => {
  const sandbox = await mkdtemp(
    join(tmpdir(), "workflow-fuzz-shrinker-regression-"),
  );
  t.after(async () => rm(sandbox, { recursive: true, force: true }));

  const input = JSON.stringify({
    mode: 2,
    failure: null,
    changes: [
      { path: "nested/new.txt", expected: null, content: "created" },
      { path: "updated.txt", expected: "before", content: "after" },
    ],
    expectedBefore: { "updated.txt": "before" },
    expectedAfter: { "nested/new.txt": "created", "updated.txt": "after" },
    expectedActions: [
      { path: "nested/new.txt", action: "create" },
      { path: "updated.txt", action: "update" },
    ],
  });
  const candidate = shrinkFuzzInput("transaction-fault", input).find((item) => {
    const parsed = JSON.parse(item) as {
      changes?: readonly { path: string }[];
    };
    return (
      parsed.changes?.length === 1 &&
      parsed.changes[0]?.path === "nested/new.txt"
    );
  });
  assert.ok(candidate);
  assert.equal(
    await verifyTransactionScenarioForShrinking(candidate, sandbox),
    false,
  );
});

test("graph oracle and public query order equal-priority tasks by natural ID, not source order", () => {
  for (let nextIndex = 0; nextIndex < NATURAL_TASK_IDS.length; nextIndex += 1) {
    const sourceOrder = [...NATURAL_TASK_IDS].reverse();
    const oracleTasks: GeneratedTask[] = sourceOrder.map((id) => ({
      id,
      status: NATURAL_TASK_IDS.indexOf(id) < nextIndex ? "done" : "open",
      priority: "high",
      blockers: [],
    }));
    const expected = NATURAL_TASK_IDS[nextIndex]!;
    const independentlySorted = oracleTasks
      .filter((task) => task.status === "open")
      .map(({ id }) => id)
      .sort(compareNaturalTaskId)[0];
    assert.equal(independentlySorted, expected);
    assert.equal(graphOracle(oracleTasks).nextTaskId, expected);
  }

  const sourceOrder = [...NATURAL_TASK_IDS].reverse();
  const epicPath = "workflow/tasks/Order/epic.task";
  const phasePath = "workflow/tasks/Order/P1.task";
  const epic = parseEpicTask(
    ["epic Order", "    title Order tasks", "    status active", ""].join("\n"),
    epicPath,
  );
  const phase = parsePhaseTasks(
    [
      "phase P1",
      "    title Order phase",
      "    tasks",
      ...sourceOrder.flatMap((id) => [
        `        ${id}`,
        `            title ${id}`,
        "            status open",
        "            priority high",
      ]),
      "",
    ].join("\n"),
    phasePath,
  );
  assert.deepEqual(epic.diagnostics, []);
  assert.deepEqual(phase.diagnostics, []);
  const discovery = {
    plans: [],
    epics: [{ path: epicPath, model: epic.model, diagnostics: [] }],
    logs: [],
    phases: [{ path: phasePath, model: phase.model, diagnostics: [] }],
    specs: [],
  };
  assert.deepEqual(validateRepository(discovery), []);
  assert.equal(getNextTask(discovery, "2026-09-26")?.task.id, "T1");
});

test("graph oracle derives readiness reasons and effective blockers for every task", () => {
  const tasks: readonly GeneratedTask[] = [
    { id: "T1", status: "open", priority: "medium", blockers: [2] },
    {
      id: "T1A",
      status: "open",
      priority: "high",
      parentIndex: 0,
      blockers: [3],
    },
    { id: "T2", status: "done", priority: "low", blockers: [] },
    {
      id: "T10",
      status: "open",
      priority: "max",
      blockers: [],
      deferUntil: "2026-09-27",
    },
  ];
  assert.deepEqual(graphOracle(tasks), {
    progress: {
      totalLeafTasks: 3,
      unfinishedLeafTasks: 2,
      finishedLeafTasks: 1,
      tombstoneLeafTasks: 0,
      statusCounts: { open: 2, done: 1 },
    },
    readinessByTask: [
      {
        taskId: "T1",
        ready: false,
        reasons: ["not-leaf"],
        unresolvedBlockers: [],
      },
      {
        taskId: "T1A",
        ready: false,
        reasons: ["unresolved-blocker"],
        unresolvedBlockers: ["@T10"],
      },
      {
        taskId: "T2",
        ready: false,
        reasons: ["task-not-open"],
        unresolvedBlockers: [],
      },
      {
        taskId: "T10",
        ready: false,
        reasons: ["deferred"],
        unresolvedBlockers: [],
      },
    ],
  });
});

test("deterministic transaction rollback modes include create, delete, and mixed changes", () => {
  for (const mode of [5, 6, 7]) {
    assert.deepEqual([...transactionRollbackOperations(mode)].sort(), [
      "create",
      "delete",
      "update",
    ]);
  }
  assert.deepEqual(transactionRollbackOperations(8), ["create", "create"]);
  assert.deepEqual(transactionRollbackOperations(9), ["delete", "delete"]);
});
