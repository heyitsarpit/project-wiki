import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  checkRepository,
  checkRepositoryWithDiscovery,
} from "../repository-check.js";
import {
  freezeCheckedRepositoryValue,
  readCheckedRepositorySnapshot,
} from "../checked-repository.js";
import {
  getEpicProgressDetail,
  getPhaseProgressDetail,
  getTaskReadinessDetail,
  getTaskReadinessSummaries,
  InvalidRepositoryError,
} from "../repository-graph.js";
import { executeWorkflowQueryBatch } from "../workflow-query-service.js";
import type { CheckedRepositorySnapshot } from "../checked-repository.js";

const cli = fileURLToPath(new URL("../workflow-cli.js", import.meta.url));

async function withRepository(t: test.TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "workflow-query-batch-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  return root;
}

async function writeFileAt(
  root: string,
  path: string,
  contents: string,
): Promise<void> {
  const target = join(root, path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, contents, "utf8");
}

test("checked discovery preserves the full check result and supports batch readiness", async (t) => {
  const root = await withRepository(t);
  const spec = [
    "spec CheckedSnapshot",
    "status proposed",
    "basis inferred from the checked snapshot test",
    "location design/query.md",
    "provides immutable parsed operation fields",
    "operations",
    "    inspect() -> Unit",
    "        ensures checked map values stay readable",
    "",
  ].join("\n");
  await writeFileAt(root, "specs/CheckedSnapshot.spec", spec);
  await writeFileAt(
    root,
    "workflow/spec.index",
    "specs/CheckedSnapshot.spec\n",
  );
  await writeFileAt(
    root,
    "workflow/tasks/Demo/epic.task",
    "epic Demo\n    title Demo\n    status active\n",
  );
  await writeFileAt(
    root,
    "workflow/tasks/Demo/P1.task",
    "phase P1\n    title First phase\n    tasks\n        T1\n            title First task\n            status open\n            priority high\n",
  );

  const checked = await checkRepositoryWithDiscovery(root);

  const registeredSnapshot = readCheckedRepositorySnapshot(checked);
  assert.ok(registeredSnapshot);
  assert.ok(Object.isFrozen(registeredSnapshot));
  assert.equal(
    Reflect.set(registeredSnapshot, "result", { ok: true, diagnostics: [] }),
    false,
  );
  assert.deepEqual(Object.keys(checked).sort(), ["discovery", "result"]);
  assert.ok(Object.isFrozen(checked));
  assert.ok(Object.isFrozen(checked.discovery));
  assert.ok(Object.isFrozen(checked.discovery.phases));
  assert.ok(Object.isFrozen(checked.discovery.phases[0]?.model.tasks[0]));
  assert.ok(Object.isFrozen(checked.result));
  assert.equal(
    checked.result.ok,
    true,
    JSON.stringify(checked.result.diagnostics),
  );
  assert.deepEqual(checked.result.diagnostics, []);

  const formatCalls: string[] = [];
  const queryResults = await executeWorkflowQueryBatch(
    [{ version: 1, root, op: "query.next", input: {} }],
    { onFormat: (kind) => formatCalls.push(kind) },
  );
  assert.equal(queryResults[0]?.kind, "success");
  assert.deepEqual(formatCalls, []);
  assert.deepEqual(checked.result, await checkRepository(root));
  const fields = checked.discovery.specs[0]?.model.operations[0]?.fields;
  assert.ok(fields instanceof Map);
  assert.deepEqual(fields?.get("ensures"), [
    "checked map values stay readable",
  ]);
  assert.throws(() => fields?.set("injected", ["mutation"]), /immutable/);
  assert.throws(
    () => Map.prototype.set.call(fields, "injected", ["mutation"]),
    TypeError,
  );
  const blockedSet = freezeCheckedRepositoryValue(new Set(["stable"]));
  assert.ok(blockedSet instanceof Set);
  assert.deepEqual([...blockedSet], ["stable"]);
  assert.throws(() => blockedSet.add("injected"), /immutable/);
  assert.throws(
    () => Set.prototype.add.call(blockedSet, "injected"),
    TypeError,
  );
  const summaries = getTaskReadinessSummaries(checked);
  assert.deepEqual(
    summaries.map(({ epicId, phaseId, task, ready, blocked, reasons }) => ({
      epicId,
      phaseId,
      taskId: task.id,
      ready,
      blocked,
      reasons,
    })),
    [
      {
        epicId: "Demo",
        phaseId: "P1",
        taskId: "T1",
        ready: true,
        blocked: false,
        reasons: [],
      },
    ],
  );
  assert.ok(Object.isFrozen(summaries[0]?.task));
  assert.equal(Reflect.set(summaries[0]!.task, "status", "done"), false);

  assert.throws(
    () =>
      getTaskReadinessSummaries({
        discovery: checked.discovery,
        result: checked.result,
      } as CheckedRepositorySnapshot),
    /checkRepositoryWithDiscovery/,
  );
});

test("checked snapshots retain the exact workflow/spec.index validation state", async (t) => {
  const root = await withRepository(t);
  const specPath = "specs/IndexState.spec";
  const source = [
    "spec IndexState",
    "status proposed",
    "basis verifies the checked index snapshot",
    "location test/index-state",
    "provides retained source and validation state",
    "operations",
    "    inspect() -> Unit",
    "        ensures the index capture stays immutable",
    "",
  ].join("\n");
  await writeFileAt(root, specPath, source);
  const expectedContents = `${specPath}\n`;
  await writeFileAt(root, "workflow/spec.index", expectedContents);

  const valid = await checkRepositoryWithDiscovery(root);
  const validData = readCheckedRepositorySnapshot(valid);
  assert.ok(validData);
  const validIndex = Reflect.get(validData, "specIndex") as {
    readonly expectedPaths: readonly string[];
  };
  assert.deepEqual(validIndex, {
    status: "valid",
    entryType: "regular",
    expectedPaths: [specPath],
    expectedContents,
    actualContents: expectedContents,
  });
  assert.ok(Object.isFrozen(validIndex));
  assert.ok(Object.isFrozen(validIndex.expectedPaths));

  await writeFileAt(root, "workflow/spec.index", "specs/Other.spec\n");
  const stale = await checkRepositoryWithDiscovery(root);
  const staleData = readCheckedRepositorySnapshot(stale);
  assert.ok(staleData);
  assert.deepEqual(Reflect.get(staleData, "specIndex"), {
    status: "stale",
    entryType: "regular",
    expectedPaths: [specPath],
    expectedContents,
    actualContents: "specs/Other.spec\n",
  });

  await rm(join(root, "workflow/spec.index"));
  const missing = await checkRepositoryWithDiscovery(root);
  const missingData = readCheckedRepositorySnapshot(missing);
  assert.ok(missingData);
  assert.deepEqual(Reflect.get(missingData, "specIndex"), {
    status: "missing",
    entryType: "missing",
    expectedPaths: [specPath],
    expectedContents,
  });

  await mkdir(join(root, "workflow/spec.index"));
  const nonRegular = await checkRepositoryWithDiscovery(root);
  const nonRegularData = readCheckedRepositorySnapshot(nonRegular);
  assert.ok(nonRegularData);
  assert.deepEqual(Reflect.get(nonRegularData, "specIndex"), {
    status: "not-regular",
    entryType: "directory",
    expectedPaths: [specPath],
    expectedContents,
  });
});

test("invalid checked discovery retains sorted index and graph diagnostics and fails closed", async (t) => {
  const root = await withRepository(t);
  await writeFileAt(
    root,
    "workflow/tasks/Demo/epic.task",
    "epic Demo\n    title Demo\n    status active\n",
  );
  await writeFileAt(
    root,
    "workflow/tasks/Demo/P1.task",
    [
      "phase P1",
      "    title First phase",
      "    tasks",
      "        T1",
      "            title First task",
      "            status open",
      "            priority high",
      "            blocked_by [@task.Missing.T9]",
      "",
    ].join("\n"),
  );

  const checked = await checkRepositoryWithDiscovery(root);

  assert.equal(checked.result.ok, false);
  assert.deepEqual(
    checked.result.diagnostics.map(({ filePath, code }) => ({
      filePath,
      code,
    })),
    [
      { filePath: "workflow/spec.index", code: "SPEC_INDEX_MISSING" },
      {
        filePath: "workflow/tasks/Demo/P1.task",
        code: "UNRESOLVED_TASK_REFERENCE",
      },
    ],
  );
  const instrumentation = instrumentGraphOperations();
  const errors: unknown[] = [];
  try {
    for (const read of [
      () => getTaskReadinessSummaries(checked),
      () => getTaskReadinessDetail(checked, "Demo", "T1"),
      () => getEpicProgressDetail(checked, "Demo"),
      () => getPhaseProgressDetail(checked, "Demo", "P1"),
    ]) {
      try {
        read();
      } catch (error) {
        errors.push(error);
      }
    }
  } finally {
    instrumentation.restore();
  }
  assert.equal(errors.length, 4, "invalid reads return no partial results");
  for (const error of errors) {
    assert.ok(error instanceof InvalidRepositoryError);
    assert.deepEqual(error.diagnostics, checked.result.diagnostics);
  }
  assert.equal(
    instrumentation.counts.flatMapCalls,
    0,
    "invalid checked snapshots must not build a query index",
  );
});

test("checked readiness and progress helpers share one query index per snapshot", async (t) => {
  const root = await withRepository(t);
  await writeFileAt(
    root,
    "workflow/tasks/Demo/epic.task",
    "epic Demo\n    title Demo\n    status active\n",
  );
  await writeFileAt(
    root,
    "workflow/tasks/Demo/P1.task",
    "phase P1\n    title First phase\n    tasks\n        T1\n            title First task\n            status open\n            priority high\n",
  );
  await writeFileAt(root, "workflow/spec.index", "");
  const checked = await checkRepositoryWithDiscovery(root);
  assert.equal(
    checked.result.ok,
    true,
    JSON.stringify(checked.result.diagnostics),
  );

  const instrumentation = instrumentGraphOperations();
  try {
    const summaries = getTaskReadinessSummaries(checked, "2026-09-27");
    const detail = getTaskReadinessDetail(checked, "Demo", "T1", "2026-09-27");
    const epicProgress = getEpicProgressDetail(checked, "Demo");
    const phaseProgress = getPhaseProgressDetail(checked, "Demo", "P1");

    assert.equal(summaries.length, 1);
    assert.equal(detail?.ready, true);
    assert.deepEqual(epicProgress, {
      totalLeafTasks: 1,
      unfinishedLeafTasks: 1,
      finishedLeafTasks: 0,
      tombstoneLeafTasks: 0,
      statusCounts: { open: 1 },
    });
    assert.deepEqual(phaseProgress, epicProgress);
  } finally {
    instrumentation.restore();
  }

  assert.equal(
    instrumentation.counts.flatMapCalls,
    1,
    "one checked snapshot builds one reusable graph/query index",
  );
});

interface ScaleTask {
  readonly epicId: string;
  readonly phaseId: string;
  readonly id: string;
  readonly status: string;
  readonly priority: string;
  readonly parent?: string;
  readonly blockedBy?: string;
  readonly deferUntil?: string;
}

interface ScaleFixture {
  readonly tasks: readonly ScaleTask[];
  readonly epicIds: readonly string[];
  readonly epicStatuses: ReadonlyMap<string, string>;
  readonly epicBlockers: ReadonlyMap<string, readonly string[]>;
  readonly phaseCount: number;
}

interface GraphOperationCounts {
  mapGets: number;
  mapSets: number;
  mapHas: number;
  mapVisits: number;
  setAdds: number;
  setHas: number;
  setVisits: number;
  arrayVisits: number;
  arrayCallbacks: number;
  flatMapCalls: number;
  dateConstructions: number;
}

function taskIdentity(epicId: string, taskId: string): string {
  return `${epicId}\u0000${taskId}`;
}

async function writeScaleFixture(root: string): Promise<ScaleFixture> {
  const epicIds = [
    "AChain",
    ...Array.from(
      { length: 64 },
      (_, index) => `E${String(index).padStart(2, "0")}`,
    ),
  ];
  const epicStatuses = new Map(
    epicIds.map((id) => [id, id === "E04" ? "paused" : "active"]),
  );
  const epicBlockers = new Map<string, readonly string[]>([
    ["E00", ["E01.T1"]],
  ]);
  const tasks: ScaleTask[] = [];
  let phaseCount = 0;

  for (const epicId of epicIds) {
    const blockers = epicBlockers.get(epicId) ?? [];
    const lines = [
      `epic ${epicId}`,
      "    title Scale fixture",
      `    status ${epicStatuses.get(epicId)}`,
    ];
    lines.push(
      `    blocked_by [${blockers.map((reference) => `@task.${reference}`).join(", ")}]`,
      "",
    );
    await writeFileAt(
      root,
      `workflow/tasks/${epicId}/epic.task`,
      lines.join("\n"),
    );
  }

  for (let index = 1; index <= 512; index += 1) {
    const id = `T${index}`;
    const parent = index > 1 ? `AChain.T${index - 1}` : undefined;
    const blockedBy = index === 1 ? "E00.T1" : undefined;
    const task: ScaleTask = {
      epicId: "AChain",
      phaseId: `P${index}`,
      id,
      status: "open",
      priority: "high",
      ...(parent ? { parent } : {}),
      ...(blockedBy ? { blockedBy } : {}),
    };
    tasks.push(task);
    const lines = [
      `phase ${task.phaseId}`,
      "    title Chain phase",
      "    tasks",
      `        ${id}`,
      `            title ${id} chain task`,
      "            status open",
      "            priority high",
      ...(parent ? [`            parent [@task.${parent}]`] : []),
      ...(blockedBy ? [`            blocked_by [@task.${blockedBy}]`] : []),
      "",
    ];
    await writeFileAt(
      root,
      `workflow/tasks/AChain/${task.phaseId}.task`,
      lines.join("\n"),
    );
    phaseCount += 1;
  }

  for (let epicIndex = 0; epicIndex < 64; epicIndex += 1) {
    const epicId = `E${String(epicIndex).padStart(2, "0")}`;
    const lines = ["phase P1", "    title Distributed phase", "    tasks"];
    for (let taskIndex = 1; taskIndex <= 8; taskIndex += 1) {
      const id = `T${taskIndex}`;
      const status =
        epicId === "E00" && taskIndex === 1
          ? "in_progress"
          : epicId === "E00" && taskIndex === 2
            ? "done"
            : epicId === "E05" && taskIndex === 1
              ? "done"
              : epicId === "E05" && taskIndex === 2
                ? "tombstone"
                : "open";
      const blockedBy =
        epicId === "E02" && taskIndex === 2 ? "E01.T1" : undefined;
      const deferUntil =
        epicId === "E03" && taskIndex === 1 ? "2026-09-28" : undefined;
      tasks.push({
        epicId,
        phaseId: "P1",
        id,
        status,
        priority: ["max", "high", "medium", "low", "low"][
          Math.min(taskIndex, 4)
        ]!,
        ...(blockedBy ? { blockedBy } : {}),
        ...(deferUntil ? { deferUntil } : {}),
      });
      lines.push(
        `        ${id}`,
        `            title ${epicId} ${id}`,
        `            status ${status}`,
        `            priority ${["max", "high", "medium", "low", "low"][Math.min(taskIndex, 4)]}`,
        ...(blockedBy ? [`            blocked_by [@task.${blockedBy}]`] : []),
        ...(deferUntil ? [`            defer_until ${deferUntil}`] : []),
        ...(status === "tombstone"
          ? [
              "            deletion_reason",
              "                Retained as a satisfied dependency target.",
            ]
          : []),
      );
    }
    lines.push("");
    await writeFileAt(
      root,
      `workflow/tasks/${epicId}/P1.task`,
      lines.join("\n"),
    );
    phaseCount += 1;
  }

  await writeFileAt(root, "workflow/spec.index", "");
  assert.equal(tasks.length, 1_024);
  return { tasks, epicIds, epicStatuses, epicBlockers, phaseCount };
}

function instrumentGraphOperations(): {
  readonly counts: GraphOperationCounts;
  restore(): void;
} {
  const counts: GraphOperationCounts = {
    mapGets: 0,
    mapSets: 0,
    mapHas: 0,
    mapVisits: 0,
    setAdds: 0,
    setHas: 0,
    setVisits: 0,
    arrayVisits: 0,
    arrayCallbacks: 0,
    flatMapCalls: 0,
    dateConstructions: 0,
  };
  const originalMapGet = Reflect.get(Map.prototype, "get") as (
    this: Map<unknown, unknown>,
    key: unknown,
  ) => unknown;
  const originalMapSet = Reflect.get(Map.prototype, "set") as (
    this: Map<unknown, unknown>,
    key: unknown,
    value: unknown,
  ) => Map<unknown, unknown>;
  const originalMapHas = Reflect.get(Map.prototype, "has") as (
    this: Map<unknown, unknown>,
    key: unknown,
  ) => boolean;
  const originalSetAdd = Reflect.get(Set.prototype, "add") as (
    this: Set<unknown>,
    value: unknown,
  ) => Set<unknown>;
  const originalSetHas = Reflect.get(Set.prototype, "has") as (
    this: Set<unknown>,
    value: unknown,
  ) => boolean;
  Map.prototype.get = function (key) {
    counts.mapGets += 1;
    return Reflect.apply(originalMapGet, this, [key]);
  };
  Map.prototype.set = function (key, value) {
    counts.mapSets += 1;
    return Reflect.apply(originalMapSet, this, [key, value]);
  };
  Map.prototype.has = function (key) {
    counts.mapHas += 1;
    return Reflect.apply(originalMapHas, this, [key]);
  };
  Set.prototype.add = function (value) {
    counts.setAdds += 1;
    return Reflect.apply(originalSetAdd, this, [value]);
  };
  Set.prototype.has = function (value) {
    counts.setHas += 1;
    return Reflect.apply(originalSetHas, this, [value]);
  };

  const mapIteratorNames = [
    "entries",
    "keys",
    "values",
    Symbol.iterator,
  ] as const;
  const originalMapIterators = mapIteratorNames.map(
    (name) =>
      [name, Object.getOwnPropertyDescriptor(Map.prototype, name)!] as const,
  );
  for (const [name, descriptor] of originalMapIterators) {
    const original = descriptor.value as (
      this: Map<unknown, unknown>,
    ) => IterableIterator<unknown>;
    Object.defineProperty(Map.prototype, name, {
      ...descriptor,
      value: function (this: Map<unknown, unknown>) {
        const iterator = Reflect.apply(
          original,
          this,
          [],
        ) as IterableIterator<unknown>;
        return countIteratorVisits(iterator, () => {
          counts.mapVisits += 1;
        });
      },
    });
  }
  const setIteratorNames = [
    "entries",
    "keys",
    "values",
    Symbol.iterator,
  ] as const;
  const originalSetIterators = setIteratorNames.map(
    (name) =>
      [name, Object.getOwnPropertyDescriptor(Set.prototype, name)!] as const,
  );
  for (const [name, descriptor] of originalSetIterators) {
    const original = descriptor.value as (
      this: Set<unknown>,
    ) => IterableIterator<unknown>;
    Object.defineProperty(Set.prototype, name, {
      ...descriptor,
      value: function (this: Set<unknown>) {
        const iterator = Reflect.apply(
          original,
          this,
          [],
        ) as IterableIterator<unknown>;
        return countIteratorVisits(iterator, () => {
          counts.setVisits += 1;
        });
      },
    });
  }

  const arrayIteratorDescriptor = Object.getOwnPropertyDescriptor(
    Array.prototype,
    Symbol.iterator,
  )!;
  const originalArrayIterator = arrayIteratorDescriptor.value as (
    this: unknown[],
  ) => IterableIterator<unknown>;
  Object.defineProperty(Array.prototype, Symbol.iterator, {
    ...arrayIteratorDescriptor,
    value: function (this: unknown[]) {
      const iterator = Reflect.apply(
        originalArrayIterator,
        this,
        [],
      ) as IterableIterator<unknown>;
      return countIteratorVisits(iterator, () => {
        counts.arrayVisits += 1;
      });
    },
  });
  const callbackNames = [
    "map",
    "filter",
    "flatMap",
    "forEach",
    "some",
    "every",
    "find",
  ] as const;
  const originalArrayCallbacks = callbackNames.map(
    (name) =>
      [name, Object.getOwnPropertyDescriptor(Array.prototype, name)!] as const,
  );
  for (const [name, descriptor] of originalArrayCallbacks) {
    const original = descriptor.value as (
      this: unknown[],
      callback: (value: unknown, index: number, array: unknown[]) => unknown,
      thisArg?: unknown,
    ) => unknown;
    Object.defineProperty(Array.prototype, name, {
      ...descriptor,
      value: function (
        this: unknown[],
        callback: (value: unknown, index: number, array: unknown[]) => unknown,
        thisArg?: unknown,
      ) {
        if (name === "flatMap") counts.flatMapCalls += 1;
        const tracked = (value: unknown, index: number, array: unknown[]) => {
          counts.arrayCallbacks += 1;
          return callback.call(thisArg, value, index, array);
        };
        return Reflect.apply(original, this, [tracked, thisArg]);
      },
    });
  }
  const originalDate = globalThis.Date;
  globalThis.Date = new Proxy(originalDate, {
    construct(target, args, newTarget) {
      counts.dateConstructions += 1;
      return Reflect.construct(target, args, newTarget);
    },
  });

  return {
    counts,
    restore() {
      Map.prototype.get = originalMapGet;
      Map.prototype.set = originalMapSet;
      Map.prototype.has = originalMapHas;
      Set.prototype.add = originalSetAdd;
      Set.prototype.has = originalSetHas;
      for (const [name, descriptor] of originalMapIterators)
        Object.defineProperty(Map.prototype, name, descriptor);
      for (const [name, descriptor] of originalSetIterators)
        Object.defineProperty(Set.prototype, name, descriptor);
      Object.defineProperty(
        Array.prototype,
        Symbol.iterator,
        arrayIteratorDescriptor,
      );
      for (const [name, descriptor] of originalArrayCallbacks)
        Object.defineProperty(Array.prototype, name, descriptor);
      globalThis.Date = originalDate;
    },
  };
}

function countIteratorVisits<T>(
  iterator: Iterator<T>,
  visit: () => void,
): IterableIterator<T> {
  return {
    next() {
      const item = iterator.next();
      if (!item.done) visit();
      return item;
    },
    return(value?: unknown) {
      return iterator.return ? iterator.return(value) : { done: true, value };
    },
    [Symbol.iterator]() {
      return this;
    },
  };
}

function naturalIdCompare(left: string, right: string): number {
  const leftSegments = left.slice(1).match(/\d+|[A-Za-z]+/g) ?? [];
  const rightSegments = right.slice(1).match(/\d+|[A-Za-z]+/g) ?? [];
  for (
    let index = 0;
    index < Math.min(leftSegments.length, rightSegments.length);
    index += 1
  ) {
    const a = leftSegments[index]!;
    const b = rightSegments[index]!;
    const numericA = /^\d+$/.test(a);
    const numericB = /^\d+$/.test(b);
    const order =
      numericA && numericB ? Number(a) - Number(b) : a < b ? -1 : a > b ? 1 : 0;
    if (order !== 0) return order;
  }
  return (
    leftSegments.length - rightSegments.length ||
    (left < right ? -1 : left > right ? 1 : 0)
  );
}

function expectedScaleSummaries(fixture: ScaleFixture, asOf: string) {
  const byTask = new Map(
    fixture.tasks.map((task) => [taskIdentity(task.epicId, task.id), task]),
  );
  const children = new Set(
    fixture.tasks
      .filter(({ parent }) => parent !== undefined)
      .map(({ parent }) => parent!.replace(".", "\u0000")),
  );
  const unresolvedByTask = new Map<string, boolean>();
  const isBlocked = (task: ScaleTask): boolean => {
    const taskKey = taskIdentity(task.epicId, task.id);
    const cached = unresolvedByTask.get(taskKey);
    if (cached !== undefined) return cached;
    const path: ScaleTask[] = [];
    let cursor: ScaleTask | undefined = task;
    let unresolved = false;
    while (cursor) {
      const cursorKey = taskIdentity(cursor.epicId, cursor.id);
      const known = unresolvedByTask.get(cursorKey);
      if (known !== undefined) {
        unresolved = known;
        break;
      }
      path.push(cursor);
      cursor = cursor.parent
        ? byTask.get(cursor.parent.replace(".", "\u0000"))
        : undefined;
    }
    while (path.length) {
      const current = path.pop()!;
      const ownBlocker = current.blockedBy
        ? byTask.get(current.blockedBy.replace(".", "\u0000"))
        : undefined;
      const epicBlockers = fixture.epicBlockers.get(current.epicId) ?? [];
      unresolved =
        unresolved ||
        Boolean(
          ownBlocker &&
          ownBlocker.status !== "done" &&
          ownBlocker.status !== "tombstone",
        ) ||
        epicBlockers.some((reference) => {
          const blocker = byTask.get(reference.replace(".", "\u0000"));
          return (
            !blocker ||
            (blocker.status !== "done" && blocker.status !== "tombstone")
          );
        });
      unresolvedByTask.set(
        taskIdentity(current.epicId, current.id),
        unresolved,
      );
    }
    return unresolvedByTask.get(taskKey)!;
  };

  return [...fixture.tasks]
    .sort(
      (left, right) =>
        (left.epicId < right.epicId
          ? -1
          : left.epicId > right.epicId
            ? 1
            : 0) ||
        naturalIdCompare(left.phaseId, right.phaseId) ||
        naturalIdCompare(left.id, right.id),
    )
    .map((task) => {
      const blocked = isBlocked(task);
      const reasons = [
        ...(task.status !== "open" ? ["task-not-open"] : []),
        ...(children.has(taskIdentity(task.epicId, task.id))
          ? ["not-leaf"]
          : []),
        ...(fixture.epicStatuses.get(task.epicId) !== "active"
          ? ["epic-not-active"]
          : []),
        ...(task.deferUntil && task.deferUntil > asOf ? ["deferred"] : []),
        ...(blocked ? ["unresolved-blocker"] : []),
      ];
      return {
        epicId: task.epicId,
        phaseId: task.phaseId,
        filePath: `workflow/tasks/${task.epicId}/${task.phaseId}.task`,
        taskId: task.id,
        ready: reasons.length === 0,
        blocked,
        reasons,
      };
    });
}

test("batch readiness returns deterministic 1,024-task results with one index and bounded graph work", async (t) => {
  const root = await withRepository(t);
  const fixture = await writeScaleFixture(root);
  const codecCounts = { layoutParses: 0, schemaDecodes: 0 };
  const checked = await checkRepositoryWithDiscovery(root, {
    onLayoutParse: () => {
      codecCounts.layoutParses += 1;
    },
    onSchemaDecode: () => {
      codecCounts.schemaDecodes += 1;
    },
  });
  assert.equal(
    checked.result.ok,
    true,
    JSON.stringify(checked.result.diagnostics),
  );
  assert.equal(
    checked.discovery.phases.flatMap(({ model }) => model.tasks).length,
    1_024,
  );

  const instrumentation = instrumentGraphOperations();
  let summaries: ReturnType<typeof getTaskReadinessSummaries> = [];
  let selectedReadiness: ReturnType<typeof getTaskReadinessDetail>;
  let epicProgress: ReturnType<typeof getEpicProgressDetail>;
  let phaseProgress: ReturnType<typeof getPhaseProgressDetail>;
  try {
    summaries = getTaskReadinessSummaries(checked, "2026-09-27");
    selectedReadiness = getTaskReadinessDetail(
      checked,
      "AChain",
      "T512",
      "2026-09-27",
    );
    epicProgress = getEpicProgressDetail(checked, "AChain");
    phaseProgress = getPhaseProgressDetail(checked, "AChain", "P512");
  } finally {
    instrumentation.restore();
  }

  const nextResult = spawnSync(process.execPath, [cli, "next", "--json"], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, XDG_STATE_HOME: join(root, "state") },
    timeout: 10_000,
  });
  assert.equal(nextResult.error, undefined, "next subprocess starts");
  assert.equal(nextResult.status, 0, nextResult.stderr);
  assert.equal(nextResult.stderr, "");

  assert.equal(summaries.length, 1_024);
  assert.deepEqual(
    summaries.map(
      ({ epicId, phaseId, filePath, task, ready, blocked, reasons }) => ({
        epicId,
        phaseId,
        filePath,
        taskId: task.id,
        ready,
        blocked,
        reasons,
      }),
    ),
    expectedScaleSummaries(fixture, "2026-09-27"),
  );
  assert.ok(
    summaries.every((summary) => !("unresolvedBlockers" in summary)),
    "batch summaries do not allocate inherited blocker lists",
  );
  assert.deepEqual(
    {
      taskId: selectedReadiness?.task.id,
      ready: selectedReadiness?.ready,
      reasons: selectedReadiness?.reasons,
      unresolvedBlockers: selectedReadiness?.unresolvedBlockers,
    },
    {
      taskId: "T512",
      ready: false,
      reasons: ["unresolved-blocker"],
      unresolvedBlockers: ["@task.E00.T1"],
    },
  );
  assert.deepEqual(
    (JSON.parse(nextResult.stdout) as { readonly task: unknown }).task,
    {
      id: "T1",
      epicId: "E01",
      phaseId: "P1",
      filePath: "workflow/tasks/E01/P1.task",
      title: "E01 T1",
      status: "open",
      priority: "high",
      labels: [],
      comments: [],
      parent: [],
      blockedBy: [],
      derivesFrom: [],
      satisfies: [],
      readiness: { ready: true, reasons: [] },
    },
    "next uses the production priority/key selector and projection",
  );
  assert.deepEqual(epicProgress, {
    totalLeafTasks: 1,
    unfinishedLeafTasks: 1,
    finishedLeafTasks: 0,
    tombstoneLeafTasks: 0,
    statusCounts: { open: 1 },
  });
  assert.deepEqual(phaseProgress, epicProgress);

  const linkCount =
    fixture.tasks.filter(({ parent, blockedBy }) => parent || blockedBy)
      .length + 1;
  const graphSize =
    fixture.tasks.length +
    linkCount +
    fixture.phaseCount +
    fixture.epicIds.length;
  const counts = instrumentation.counts;
  const artifactCount = fixture.epicIds.length + fixture.phaseCount;
  assert.deepEqual(codecCounts, {
    layoutParses: artifactCount,
    schemaDecodes: artifactCount,
  });
  assert.equal(
    counts.flatMapCalls,
    1,
    "the batch query builds exactly one query index",
  );
  assert.equal(
    counts.dateConstructions,
    2,
    "list and show each validate their request date once",
  );
  assert.ok(
    counts.mapGets + counts.mapSets + counts.mapHas <= graphSize * 30,
    `Map work must remain linear: ${JSON.stringify(counts)}`,
  );
  assert.ok(
    counts.mapVisits <= graphSize * 8,
    `Map visits must remain linear: ${JSON.stringify(counts)}`,
  );
  assert.ok(
    counts.setAdds + counts.setHas + counts.setVisits <= graphSize * 20,
    `Set work must remain linear: ${JSON.stringify(counts)}`,
  );
  assert.ok(
    counts.arrayVisits + counts.arrayCallbacks <= graphSize * 30,
    `Array work must remain linear: ${JSON.stringify(counts)}`,
  );
});
