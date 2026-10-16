import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createArtifact } from "../workflow-cli/commands/write-create-plan-epic.js";
import {
  createPhase,
  createTask,
} from "../workflow-cli/commands/write-create-phase-task.js";
import { createSpec } from "../workflow-cli/commands/write-create-spec.js";

const expectedStages = [
  "lock-acquired",
  "snapshot-captured",
  "checked-admitted",
  "proposal-built",
  "validated",
  "transaction-applied",
  "postcondition-verified",
];

const epicSource = "epic Demo\n    title Demo\n    status active\n";
const phaseSource = "phase P1\n    title Build\n\n    tasks\n";

interface TestRepository {
  readonly root: string;
  readonly cleanup: () => Promise<void>;
}

async function makeRepository(
  prefix: string,
  options: { readonly withEpic?: boolean; readonly withPhase?: boolean } = {},
): Promise<TestRepository> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  await mkdir(join(root, "workflow", "plans"), { recursive: true });
  await mkdir(join(root, "workflow", "tasks"), { recursive: true });
  await mkdir(join(root, "specs"), { recursive: true });
  await writeFile(join(root, "workflow/spec.index"), "", "utf8");
  if (options.withEpic || options.withPhase) {
    await mkdir(join(root, "workflow", "tasks", "Demo"), {
      recursive: true,
    });
    await writeFile(
      join(root, "workflow", "tasks", "Demo", "epic.task"),
      epicSource,
      "utf8",
    );
  }
  if (options.withPhase) {
    await writeFile(
      join(root, "workflow", "tasks", "Demo", "P1.task"),
      phaseSource,
      "utf8",
    );
  }
  return { root, cleanup: () => rm(root, { recursive: true, force: true }) };
}

function stageObserver(stages: string[], onStage?: (stage: string) => void) {
  return {
    onStage: (stage: string) => {
      stages.push(stage);
      onStage?.(stage);
    },
  };
}

test("all create route helpers report the coordinator lifecycle in order", async (t) => {
  const cases = [
    {
      name: "plan",
      run: async (root: string, stages: string[]) =>
        createArtifact(
          "plan",
          "LifecyclePlan",
          "plan LifecyclePlan\n    title Lifecycle plan\n    goal\n        Capture the intended outcome.\n",
          root,
          stageObserver(stages),
        ),
    },
    {
      name: "epic",
      run: async (root: string, stages: string[]) =>
        createArtifact(
          "epic",
          "LifecycleEpic",
          "epic LifecycleEpic\n    title Lifecycle epic\n    status active\n",
          root,
          stageObserver(stages),
        ),
    },
    {
      name: "phase",
      setup: { withEpic: true },
      run: async (root: string, stages: string[]) =>
        createPhase(
          "Demo",
          undefined,
          "Lifecycle phase",
          root,
          undefined,
          stageObserver(stages),
        ),
    },
    {
      name: "task",
      setup: { withPhase: true },
      run: async (root: string, stages: string[]) =>
        createTask(
          "Demo",
          "P1",
          undefined,
          new Map([
            ["title", "Lifecycle task"],
            ["status", "open"],
            ["priority", "medium"],
          ]),
          new Map(),
          root,
          undefined,
          stageObserver(stages),
        ),
    },
    {
      name: "spec",
      run: async (root: string, stages: string[]) =>
        createSpec(
          "LifecycleSpec",
          "specs/LifecycleSpec.spec",
          "spec LifecycleSpec\nstatus proposed\nbasis lifecycle test\nlocation src/workflow.ts\n",
          root,
          stageObserver(stages),
        ),
    },
  ];

  for (const route of cases) {
    await t.test(route.name, async (routeTest) => {
      const repository = await makeRepository(
        `workflow-create-lifecycle-${route.name}-`,
        route.setup,
      );
      routeTest.after(repository.cleanup);
      const stages: string[] = [];

      await route.run(repository.root, stages);

      assert.deepEqual(stages, expectedStages);
    });
  }
});

test("create validation refuses a target that appears before transaction preflight", async (t) => {
  const cases = [
    {
      name: "plan",
      path: "workflow/plans/Injected.plan",
      setup: {},
      run: (root: string, observer: ReturnType<typeof stageObserver>) =>
        createArtifact(
          "plan",
          "Injected",
          "plan Injected\n    title Injected plan\n    goal\n        Keep the external target.\n",
          root,
          observer,
        ),
    },
    {
      name: "phase",
      path: "workflow/tasks/Demo/P1.task",
      setup: { withEpic: true },
      run: (root: string, observer: ReturnType<typeof stageObserver>) =>
        createPhase("Demo", "P1", "Injected phase", root, undefined, observer),
    },
    {
      name: "spec",
      path: "specs/Injected.spec",
      setup: {},
      run: (root: string, observer: ReturnType<typeof stageObserver>) =>
        createSpec(
          "Injected",
          "specs/Injected.spec",
          "spec Injected\nstatus proposed\nbasis transaction test\nlocation src/workflow.ts\n",
          root,
          observer,
        ),
    },
  ];

  for (const route of cases) {
    await t.test(route.name, async (routeTest) => {
      const repository = await makeRepository(
        `workflow-create-refusal-${route.name}-`,
        route.setup,
      );
      routeTest.after(repository.cleanup);
      const stages: string[] = [];
      const external = "external writer owns this file\n";

      await assert.rejects(
        route.run(
          repository.root,
          stageObserver(stages, (stage) => {
            if (stage === "validated") {
              writeFileSync(join(repository.root, route.path), external);
            }
          }),
        ),
      );

      assert.deepEqual(stages, [...expectedStages.slice(0, 5)]);
      assert.equal(
        await readFile(join(repository.root, route.path), "utf8"),
        external,
        "transaction refusal preserves the competing target",
      );
      if (route.name === "spec") {
        assert.equal(
          await readFile(join(repository.root, "workflow/spec.index"), "utf8"),
          "",
          "refusal leaves workflow/spec.index unchanged",
        );
      }
    });
  }
});

test("post-transaction source drift prevents create success postconditions", async (t) => {
  const cases = [
    {
      name: "plan",
      path: "workflow/plans/Drifted.plan",
      setup: {},
      run: (root: string, observer: ReturnType<typeof stageObserver>) =>
        createArtifact(
          "plan",
          "Drifted",
          "plan Drifted\n    title Drifted plan\n    goal\n        Verify the committed target.\n",
          root,
          observer,
        ),
    },
    {
      name: "phase",
      path: "workflow/tasks/Demo/P1.task",
      setup: { withEpic: true },
      run: (root: string, observer: ReturnType<typeof stageObserver>) =>
        createPhase("Demo", "P1", "Drifted phase", root, undefined, observer),
    },
    {
      name: "spec",
      path: "specs/Drifted.spec",
      setup: {},
      run: (root: string, observer: ReturnType<typeof stageObserver>) =>
        createSpec(
          "Drifted",
          "specs/Drifted.spec",
          "spec Drifted\nstatus proposed\nbasis postcondition test\nlocation src/workflow.ts\n",
          root,
          observer,
        ),
    },
  ];

  for (const route of cases) {
    await t.test(route.name, async (routeTest) => {
      const repository = await makeRepository(
        `workflow-create-postcondition-${route.name}-`,
        route.setup,
      );
      routeTest.after(repository.cleanup);
      const stages: string[] = [];
      const external = "external mutation after transaction\n";

      await assert.rejects(
        route.run(
          repository.root,
          stageObserver(stages, (stage) => {
            if (stage === "transaction-applied") {
              writeFileSync(join(repository.root, route.path), external);
            }
          }),
        ),
        /Repository source (?:changed|inventory changed) after preflight/,
      );

      assert.deepEqual(stages, expectedStages.slice(0, 6));
      assert.equal(
        await readFile(join(repository.root, route.path), "utf8"),
        external,
        "postcondition detects and preserves the competing write",
      );
    });
  }
});

test("plan and epic postconditions reject workflow/spec.index drift after commit", async (t) => {
  for (const kind of ["plan", "epic"] as const) {
    await t.test(kind, async (routeTest) => {
      const repository = await makeRepository(
        `workflow-create-index-postcondition-${kind}-`,
      );
      routeTest.after(repository.cleanup);
      const stages: string[] = [];
      const externalIndex = "external.spec\n";
      const path =
        kind === "plan"
          ? "workflow/plans/IndexGuard.plan"
          : "workflow/tasks/IndexGuard/epic.task";
      const source =
        kind === "plan"
          ? "plan IndexGuard\n    title Index guard\n    goal\n        Keep the index stable.\n"
          : "epic IndexGuard\n    title Index guard\n    status active\n";

      await assert.rejects(
        createArtifact(
          kind,
          "IndexGuard",
          source,
          repository.root,
          stageObserver(stages, (stage) => {
            if (stage === "transaction-applied") {
              writeFileSync(
                join(repository.root, "workflow/spec.index"),
                externalIndex,
              );
            }
          }),
        ),
        /Repository source changed after preflight: workflow\/spec.index/,
      );

      assert.deepEqual(stages, expectedStages.slice(0, 6));
      assert.equal(
        await readFile(join(repository.root, "workflow/spec.index"), "utf8"),
        externalIndex,
        "postcondition preserves the competing index write",
      );
      assert.ok(
        (await readFile(join(repository.root, path), "utf8")).length > 0,
        "the committed artifact remains available for drift diagnosis",
      );
    });
  }
});
