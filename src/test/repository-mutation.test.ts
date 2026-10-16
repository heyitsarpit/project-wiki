import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  unlink,
} from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  checkProposedRepositoryWithSourceSnapshot,
  checkRepositoryWithSourceSnapshot,
} from "../checked-repository.js";
import {
  assertRepositorySourceChanges,
  captureRepositorySourceSnapshot,
  overlayRepositorySourceSnapshot,
  type RepositorySourceSnapshot,
} from "../repository-discovery.js";
import { withRepositoryLock } from "../repository-lock.js";
import { executeRepositoryMutation } from "../repository-mutation.js";

test("repository mutation coordinates lock, snapshot, proposal, validation, transaction, and postcondition", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-mutation-coordinator-"));
  const stateHome = await mkdtemp(join(tmpdir(), "workflow-mutation-state-"));
  const previousStateHome = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = stateHome;
  t.after(async () => {
    if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previousStateHome;
    await rm(root, { recursive: true, force: true });
    await rm(stateHome, { recursive: true, force: true });
  });
  await writeFile(join(root, "workflow/spec.index"), "", "utf8");

  const stages: string[] = [];
  let competingWriterContended = false;
  const result = await executeRepositoryMutation(
    root,
    async (context) => ({
      changes: [{ path: "mutation.marker", expected: null, content: "done\n" }],
      validate: async () => {
        assert.equal(context.checkedSnapshot.result.ok, true);
        stages.push("validate-callback");
      },
      postcondition: async (mutationContext, transaction) => {
        assert.equal(mutationContext.root, root);
        assert.equal(transaction.written, true);
        const controller = new AbortController();
        await assert.rejects(
          withRepositoryLock(root, async () => undefined, {
            signal: controller.signal,
            onContended: () => {
              competingWriterContended = true;
              controller.abort(new Error("mutation lock is still held"));
            },
          }),
        );
        stages.push("postcondition-callback");
        return "committed";
      },
    }),
    { observer: { onStage: (stage) => stages.push(stage) } },
  );

  assert.equal(result, "committed");
  assert.equal(competingWriterContended, true);
  assert.equal(await readFile(join(root, "mutation.marker"), "utf8"), "done\n");
  assert.deepEqual(stages, [
    "lock-acquired",
    "snapshot-captured",
    "checked-admitted",
    "proposal-built",
    "validate-callback",
    "validated",
    "transaction-applied",
    "postcondition-callback",
    "postcondition-verified",
  ]);
});

test("source mutation guards allow only declared target transitions", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-mutation-source-guard-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "existing.spec"), "captured\n", "utf8");
  const snapshot = await captureRepositorySourceSnapshot(root);
  const changes = [
    { path: "existing.spec", expected: "captured\n", content: "proposed\n" },
    {
      path: "workflow/tasks/Demo/P1.task",
      expected: null,
      content: "phase P1\n",
    },
  ] as const;

  await assertRepositorySourceChanges(root, snapshot, changes);
  await writeFile(join(root, "existing.spec"), "proposed\n", "utf8");
  await mkdir(join(root, "workflow/tasks/Demo"), { recursive: true });
  await writeFile(
    join(root, "workflow/tasks/Demo/P1.task"),
    "phase P1\n",
    "utf8",
  );
  await assertRepositorySourceChanges(root, snapshot, changes);
  await writeFile(join(root, "unrelated.spec"), "unexpected\n", "utf8");
  await assert.rejects(
    assertRepositorySourceChanges(root, snapshot, changes),
    /inventory changed/,
  );
});

test("repository mutation rolls back transaction faults and releases its lock", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-mutation-rollback-"));
  const stateHome = await mkdtemp(
    join(tmpdir(), "workflow-mutation-rollback-state-"),
  );
  const previousStateHome = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = stateHome;
  t.after(async () => {
    if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previousStateHome;
    await rm(root, { recursive: true, force: true });
    await rm(stateHome, { recursive: true, force: true });
  });
  await writeFile(join(root, "workflow/spec.index"), "", "utf8");
  const stages: string[] = [];
  let linkCalls = 0;
  let postconditionCalled = false;

  await assert.rejects(
    executeRepositoryMutation(
      root,
      async () => ({
        changes: [
          { path: "a.marker", expected: null, content: "first\n" },
          { path: "b.marker", expected: null, content: "second\n" },
        ],
        transactionOptions: {
          linkFile: async (from, to) => {
            linkCalls += 1;
            if (linkCalls === 2)
              throw new Error("injected coordinator install failure");
            await link(from, to);
          },
        },
        validate: async () => undefined,
        postcondition: async () => {
          postconditionCalled = true;
          return undefined;
        },
      }),
      { observer: { onStage: (stage) => stages.push(stage) } },
    ),
    /injected coordinator install failure/,
  );

  assert.equal(linkCalls, 2);
  assert.equal(postconditionCalled, false);
  assert.deepEqual(stages, [
    "lock-acquired",
    "snapshot-captured",
    "checked-admitted",
    "proposal-built",
    "validated",
  ]);
  assert.deepEqual(await readdir(root), ["workflow"]);
  await withRepositoryLock(root, async () => undefined);
});

test("repository mutation rejects invalid proposals before creating files", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-mutation-refusal-"));
  const stateHome = await mkdtemp(
    join(tmpdir(), "workflow-mutation-refusal-state-"),
  );
  const previousStateHome = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = stateHome;
  t.after(async () => {
    if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previousStateHome;
    await rm(root, { recursive: true, force: true });
    await rm(stateHome, { recursive: true, force: true });
  });
  await writeFile(join(root, "workflow/spec.index"), "", "utf8");
  const stages: string[] = [];

  await assert.rejects(
    executeRepositoryMutation(
      root,
      async () => ({
        changes: [{ path: "refused.marker", expected: null, content: "no\n" }],
        validate: async () => {
          throw new Error("proposal validation refused");
        },
        postcondition: async () => undefined,
      }),
      { observer: { onStage: (stage) => stages.push(stage) } },
    ),
    /proposal validation refused/,
  );

  assert.deepEqual(stages, [
    "lock-acquired",
    "snapshot-captured",
    "checked-admitted",
    "proposal-built",
  ]);
  assert.deepEqual(await readdir(root), ["workflow"]);
  await withRepositoryLock(root, async () => undefined);
});

test("repository mutation rechecks proposal read guards after transaction", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-mutation-read-guard-"));
  const stateHome = await mkdtemp(
    join(tmpdir(), "workflow-mutation-read-guard-state-"),
  );
  const previousStateHome = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = stateHome;
  t.after(async () => {
    if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previousStateHome;
    await rm(root, { recursive: true, force: true });
    await rm(stateHome, { recursive: true, force: true });
  });
  await writeFile(join(root, "workflow/spec.index"), "", "utf8");
  const stages: string[] = [];

  await assert.rejects(
    executeRepositoryMutation(
      root,
      async () => ({
        changes: [
          { path: "mutation.marker", expected: null, content: "done\n" },
        ],
        assertReadSnapshot: async () => {
          if (
            (await readFile(join(root, "workflow/spec.index"), "utf8")) !== ""
          ) {
            throw new Error("workflow/spec.index changed during mutation");
          }
        },
        validate: async () => undefined,
        postcondition: async () => "committed",
      }),
      {
        observer: {
          onStage: (stage) => {
            stages.push(stage);
            if (stage === "transaction-applied") {
              writeFileSync(
                join(root, "workflow/spec.index"),
                "external change\n",
              );
            }
          },
        },
      },
    ),
    /workflow\/spec.index/,
  );

  assert.deepEqual(stages, [
    "lock-acquired",
    "snapshot-captured",
    "checked-admitted",
    "proposal-built",
    "validated",
    "transaction-applied",
  ]);
  assert.equal(await readFile(join(root, "mutation.marker"), "utf8"), "done\n");
  await withRepositoryLock(root, async () => undefined);
});

test("checked source admission accepts only captured snapshots and canonical single-candidate overlays", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-mutation-overlay-"));
  const otherRoot = await mkdtemp(
    join(tmpdir(), "workflow-mutation-overlay-other-"),
  );
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(otherRoot, { recursive: true, force: true });
  });
  await writeFile(join(root, "workflow/spec.index"), "", "utf8");
  const snapshot = await captureRepositorySourceSnapshot(root);
  assert.equal(Object.isFrozen(snapshot), true);
  assert.equal(Object.isFrozen(snapshot.files), true);
  assert.throws(
    () => (snapshot.contents as Map<string, string>).set("fake.spec", "x"),
    /immutable/,
  );
  assert.throws(
    () =>
      (snapshot.contents.valueOf() as Map<string, string>).set(
        "fake.spec",
        "x",
      ),
    /immutable/,
  );
  const overlay = await overlayRepositorySourceSnapshot(
    root,
    snapshot,
    "workflow/plans/Demo.plan",
    "plan Demo\n    title Example\n",
  );
  const checked = await checkRepositoryWithSourceSnapshot(root, overlay);
  assert.deepEqual(
    checked.discovery.plans.map(({ path }) => path),
    ["workflow/plans/Demo.plan"],
  );
  await assert.rejects(
    checkRepositoryWithSourceSnapshot(root, {
      files: [],
      contents: new Map(),
    } as unknown as RepositorySourceSnapshot),
    /not captured/,
  );
  await assert.rejects(
    checkRepositoryWithSourceSnapshot(otherRoot, snapshot),
    /another root/,
  );
  await assert.rejects(
    overlayRepositorySourceSnapshot(root, snapshot, "../outside.plan", "x"),
    /canonical repository source candidate/,
  );
  assert.deepEqual([...snapshot.contents.keys()], []);
});

test("proposed checks reuse unchanged discovery and fully validate the candidate", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-proposed-reuse-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "workflow", "plans"), { recursive: true });
  await mkdir(join(root, "workflow", "tasks", "Build"), {
    recursive: true,
  });
  await mkdir(join(root, "specs"), { recursive: true });
  await writeFile(
    join(root, "workflow", "plans", "Roadmap.plan"),
    "plan Roadmap\n    title Roadmap\n    goal\n        Rebuild workflow\n",
    "utf8",
  );
  await writeFile(
    join(root, "workflow", "tasks", "Build", "epic.task"),
    "epic Build\n    title Build\n    status active\n",
    "utf8",
  );
  const deletedPhasePath = join(root, "workflow", "tasks", "Build", "P1.task");
  await writeFile(
    deletedPhasePath,
    "phase P1\n    title Foundation\n    tasks\n",
    "utf8",
  );
  await writeFile(
    join(root, "specs", "Actor.spec"),
    await readFile(
      new URL(
        "../../test/fixtures/expected/actor-lifecycle.spec",
        import.meta.url,
      ),
      "utf8",
    ),
    "utf8",
  );
  await writeFile(
    join(root, "workflow/spec.index"),
    "specs/Actor.spec\n",
    "utf8",
  );

  const parseCounts = new Map<string, number>();
  const observer = {
    onLayoutParse: (kind: string) =>
      parseCounts.set(kind, (parseCounts.get(kind) ?? 0) + 1),
  };
  const source = await captureRepositorySourceSnapshot(root);
  const checked = await checkRepositoryWithSourceSnapshot(
    root,
    source,
    observer,
  );
  assert.equal(
    checked.result.ok,
    true,
    JSON.stringify(checked.result.diagnostics),
  );

  await unlink(deletedPhasePath);
  const candidateBase = await captureRepositorySourceSnapshot(root);
  let candidate = await overlayRepositorySourceSnapshot(
    root,
    candidateBase,
    "workflow/plans/Roadmap.plan",
    "plan Roadmap\n    title Updated Roadmap\n    goal\n        Rebuild workflow safely\n",
  );
  candidate = await overlayRepositorySourceSnapshot(
    root,
    candidate,
    "workflow/plans/Addition.plan",
    "plan Addition\n    title Addition\n    goal\n        Add a proposal\n",
  );

  const proposed = await checkProposedRepositoryWithSourceSnapshot(
    root,
    candidate,
    checked,
    observer,
  );
  const coldParseCounts = new Map<string, number>();
  const cold = await checkRepositoryWithSourceSnapshot(root, candidate, {
    onLayoutParse: (kind: string) =>
      coldParseCounts.set(kind, (coldParseCounts.get(kind) ?? 0) + 1),
  });

  assert.deepEqual(proposed.result, cold.result);
  assert.deepEqual(
    proposed.discovery.plans.map(({ path }) => path),
    ["workflow/plans/Addition.plan", "workflow/plans/Roadmap.plan"],
  );
  assert.equal(
    proposed.discovery.phases.some(({ path }) => path.endsWith("P1.task")),
    false,
  );
  assert.deepEqual(
    parseCounts,
    new Map([
      ["spec", 1],
      ["plan", 3],
      ["epic", 1],
      ["phase-tasks", 1],
    ]),
  );
  assert.deepEqual(
    coldParseCounts,
    new Map([
      ["spec", 1],
      ["plan", 2],
      ["epic", 1],
    ]),
  );
});

test("proposed checked-snapshot reuse retains cross-file reference rejection", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-proposed-reference-"));
  const otherRoot = await mkdtemp(
    join(tmpdir(), "workflow-proposed-reference-other-root-"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  t.after(() => rm(otherRoot, { recursive: true, force: true }));
  await mkdir(join(root, "specs"), { recursive: true });
  const sourceText = await readFile(
    new URL(
      "../../test/fixtures/expected/actor-lifecycle.spec",
      import.meta.url,
    ),
    "utf8",
  );
  await writeFile(join(root, "specs", "Actor.spec"), sourceText, "utf8");
  await writeFile(
    join(root, "workflow/spec.index"),
    "specs/Actor.spec\n",
    "utf8",
  );
  const source = await captureRepositorySourceSnapshot(root);
  const checked = await checkRepositoryWithSourceSnapshot(root, source);
  assert.equal(
    checked.result.ok,
    true,
    JSON.stringify(checked.result.diagnostics),
  );

  const changedSpec = sourceText.replace(
    "provides     dispose",
    "derives_from  [@plan.Missing.O1]\nprovides     dispose",
  );
  const candidate = await overlayRepositorySourceSnapshot(
    root,
    source,
    "specs/Actor.spec",
    changedSpec,
  );
  const proposed = await checkProposedRepositoryWithSourceSnapshot(
    root,
    candidate,
    checked,
  );
  const cold = await checkRepositoryWithSourceSnapshot(root, candidate);

  assert.equal(proposed.result.ok, false);
  assert.ok(
    proposed.result.diagnostics.some(
      ({ code }) => code === "UNRESOLVED_PLAN_REFERENCE",
    ),
    JSON.stringify(proposed.result.diagnostics),
  );
  assert.deepEqual(proposed.result, cold.result);

  await mkdir(join(otherRoot, "specs"), { recursive: true });
  await writeFile(join(otherRoot, "specs", "Actor.spec"), sourceText, "utf8");
  await writeFile(
    join(otherRoot, "workflow/spec.index"),
    "specs/Actor.spec\n",
    "utf8",
  );
  const otherSource = await captureRepositorySourceSnapshot(otherRoot);
  let otherRootParses = 0;
  const otherRootChecked = await checkProposedRepositoryWithSourceSnapshot(
    otherRoot,
    otherSource,
    checked,
    { onLayoutParse: () => (otherRootParses += 1) },
  );
  assert.equal(otherRootChecked.result.ok, true);
  assert.equal(otherRootParses, 1);
});
