import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { analyzeSpecArtifact } from "../formatter.js";
import {
  analyzeEpicArtifact,
  analyzePhaseTasksArtifact,
  analyzePlanArtifact,
} from "../workflow-artifacts.js";

const cli = fileURLToPath(new URL("../workflow-cli.js", import.meta.url));

async function createRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  await mkdir(join(root, "specs"), { recursive: true });
  await mkdir(join(root, "workflow", "plans"), { recursive: true });
  await mkdir(join(root, "workflow", "tasks"), { recursive: true });
  await writeFile(join(root, "spec.index"), "", "utf8");
  return root;
}

function runCreate(root: string, args: readonly string[], stdin?: string) {
  const stateHome = join(root, "state");
  return spawnSync(process.execPath, [cli, ...args, "--root", root], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, XDG_STATE_HOME: stateHome },
    ...(stdin === undefined ? {} : { input: stdin }),
    timeout: 10_000,
  });
}

function assertSourceRange(
  source: string,
  diagnostic: {
    readonly line: number;
    readonly start?: number;
    readonly end?: number;
  },
  expectedLine: string,
): void {
  assert.equal(source.slice(diagnostic.start, diagnostic.end), expectedLine);
}

test("Spec and workflow create refusals retain analyzer source ranges and stable CLI diagnostics", async (t) => {
  const cases = [
    {
      kind: "Spec",
      prefix: "workflow-create-spec-spans-",
      path: "specs/New.spec",
      source:
        "spec New\nstatus proposed\nbasis test\nlocation src/new\n\nunknownField x\n",
      diagnostic: analyzeSpecArtifact(
        "spec New\nstatus proposed\nbasis test\nlocation src/new\n\nunknownField x\n",
        { filePath: "specs/New.spec" },
      ).diagnostics.find(({ code }) => code === "UNKNOWN_TOP_LEVEL")!,
      line: 6,
      code: "UNKNOWN_TOP_LEVEL",
      expectedLine: "unknownField x",
      args: [
        "write",
        "create",
        "spec",
        "--id",
        "New",
        "--path",
        "specs/New.spec",
        "--set",
        "status=proposed",
        "--set",
        "basis=test",
        "--set",
        "location=src/new",
        "--file",
        "body=-",
      ],
      stdin: "unknownField x\n",
    },
    {
      kind: "Plan",
      prefix: "workflow-create-plan-spans-",
      path: "workflow/plans/New.plan",
      source: "plan New\n    title \n    goal\n        Goal\n",
      diagnostic: analyzePlanArtifact(
        "plan New\n    title \n    goal\n        Goal\n",
        "workflow/plans/New.plan",
      ).diagnostics.find(
        ({ code, line }) => code === "PLAN_TITLE" && line === 2,
      )!,
      line: 2,
      code: "PLAN_TITLE",
      expectedLine: "    title ",
      args: [
        "write",
        "create",
        "plan",
        "--id",
        "New",
        "--set",
        "title=",
        "--file",
        "goal=-",
      ],
      stdin: "Goal\n",
    },
    {
      kind: "Epic",
      prefix: "workflow-create-epic-spans-",
      path: "workflow/tasks/New/epic.task",
      source: "epic New\n    title \n    status active\n",
      diagnostic: analyzeEpicArtifact(
        "epic New\n    title \n    status active\n",
        "workflow/tasks/New/epic.task",
      ).diagnostics.find(({ code }) => code === "EPIC_TITLE")!,
      line: 2,
      code: "EPIC_TITLE",
      expectedLine: "    title ",
      args: [
        "write",
        "create",
        "epic",
        "--id",
        "New",
        "--set",
        "title=",
        "--set",
        "status=active",
      ],
    },
    {
      kind: "Phase",
      prefix: "workflow-create-phase-spans-",
      path: "workflow/tasks/Demo/P1.task",
      source: "phase P1\n    title \n\n    tasks\n",
      diagnostic: analyzePhaseTasksArtifact(
        "phase P1\n    title \n\n    tasks\n",
        "workflow/tasks/Demo/P1.task",
      ).diagnostics.find(({ code }) => code === "PHASE_TITLE")!,
      line: 2,
      code: "PHASE_TITLE",
      expectedLine: "    title ",
      args: [
        "write",
        "create",
        "phase",
        "--epic",
        "Demo",
        "--id",
        "P1",
        "--set",
        "title=",
      ],
    },
    {
      kind: "Task",
      prefix: "workflow-create-task-spans-",
      path: "workflow/tasks/Demo/P1.task",
      source:
        "phase P1\n    title Phase\n\n    tasks\n        T1\n            title Task\n            status invalid\n            priority high\n",
      diagnostic: analyzePhaseTasksArtifact(
        "phase P1\n    title Phase\n\n    tasks\n        T1\n            title Task\n            status invalid\n            priority high\n",
        "workflow/tasks/Demo/P1.task",
      ).diagnostics.find(({ code }) => code === "TASK_STATUS")!,
      line: 7,
      code: "TASK_STATUS",
      expectedLine: "            status invalid",
      args: [
        "write",
        "create",
        "task",
        "--epic",
        "Demo",
        "--phase",
        "P1",
        "--id",
        "T1",
        "--set",
        "title=Task",
        "--set",
        "status=invalid",
        "--set",
        "priority=high",
      ],
    },
  ] as const;

  for (const scenario of cases) {
    await t.test(scenario.kind, async (scenarioTest) => {
      const root = await createRoot(scenario.prefix);
      scenarioTest.after(async () =>
        rm(root, { recursive: true, force: true }),
      );
      if (scenario.kind === "Phase" || scenario.kind === "Task") {
        await mkdir(join(root, "workflow", "tasks", "Demo"), {
          recursive: true,
        });
        await writeFile(
          join(root, "workflow", "tasks", "Demo", "epic.task"),
          "epic Demo\n    title Demo\n    status active\n",
          "utf8",
        );
        if (scenario.kind === "Task")
          await writeFile(
            join(root, scenario.path),
            "phase P1\n    title Phase\n\n    tasks\n",
            "utf8",
          );
      }

      assert.ok(scenario.diagnostic, `${scenario.kind} analysis diagnostic`);
      assert.equal(scenario.diagnostic.line, scenario.line);
      assertSourceRange(
        scenario.source,
        scenario.diagnostic,
        scenario.expectedLine,
      );

      const result = runCreate(
        root,
        scenario.args,
        "stdin" in scenario ? scenario.stdin : undefined,
      );
      assert.equal(
        result.error,
        undefined,
        result.error?.message ?? "CLI should spawn",
      );
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.match(
        result.stderr,
        new RegExp(
          `${scenario.path.replaceAll("/", "\\/")}:${scenario.line}: ${scenario.code}:`,
        ),
      );
      if (scenario.kind === "Task") {
        assert.equal(
          await readFile(join(root, scenario.path), "utf8"),
          "phase P1\n    title Phase\n\n    tasks\n",
        );
      } else {
        await assert.rejects(readFile(join(root, scenario.path), "utf8"), {
          code: "ENOENT",
        });
      }
    });
  }
});
