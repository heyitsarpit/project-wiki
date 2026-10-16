import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Schema } from "effect";

import {
  parseEpicTask,
  parsePhaseTasks,
  parsePlan,
} from "../workflow-artifacts.js";

interface ExpectedDiagnostic {
  readonly code: string;
  readonly filePath: string;
  readonly line: number;
  readonly path: string;
}

interface ProjectionInput {
  readonly kind: "plan" | "epic" | "phase-tasks";
  readonly filePath: string;
  readonly projection: unknown;
}

interface ProjectionDecoderResult {
  readonly admitted: boolean;
  readonly diagnostics: readonly {
    readonly code: string;
    readonly filePath: string;
    readonly line: number;
    readonly message: string;
  }[];
}

function schemaPath(message: string): string {
  const match = / at (model(?:\.[A-Za-z0-9_-]+|\[\d+\])*)\.$/.exec(message);
  return match?.[1] ?? "<missing-schema-path>";
}

async function fixtureJson<T>(relativePath: string): Promise<T> {
  const path = fileURLToPath(
    new URL(
      `../../test/fixtures/workflow/schema-diagnostics/${relativePath}`,
      import.meta.url,
    ),
  );
  return JSON.parse(await readFile(path, "utf8")) as T;
}

test("workflow schema diagnostics map nested arrays to exact artifact paths and source lines", async () => {
  const artifacts = await import("../workflow-artifacts.js");
  const decoder = Reflect.get(artifacts, "decodeWorkflowModelProjection");
  const decode = decoder as (
    kind: ProjectionInput["kind"],
    projection: unknown,
    filePath: string,
  ) => ProjectionDecoderResult;
  for (const name of ["plan-nested.json", "phase-nested.json"]) {
    const input = await fixtureJson<ProjectionInput>(`input/${name}`);
    const expected = await fixtureJson<ExpectedDiagnostic[]>(
      `expected/${name}`,
    );
    const result =
      typeof decoder === "function"
        ? decode(input.kind, input.projection, input.filePath)
        : { admitted: true, diagnostics: [] };
    const repeated =
      typeof decoder === "function"
        ? decode(input.kind, input.projection, input.filePath)
        : { admitted: true, diagnostics: [] };

    assert.deepEqual(
      result.diagnostics.map(({ code, filePath, line, message }) => ({
        code,
        filePath,
        line,
        path: schemaPath(message),
      })),
      expected,
      name,
    );
    assert.equal(result.admitted, false, name);
    assert.deepEqual(repeated, result, `${name} diagnostics are repeatable`);
  }
});

test("runtime workflow schemas admit Plan, Epic, phase, task, comment, and typed references", async () => {
  const files = await import("node:fs/promises");
  const artifacts = await import("../workflow-artifacts.js");
  const schema = (name: string): Schema.Constraint => {
    const value = Reflect.get(artifacts, name);
    assert.ok(value, `${name} is exported`);
    return value as Schema.Constraint;
  };
  const check = (name: string, value: unknown): void => {
    assert.equal(Schema.is(schema(name))(value), true, name);
  };

  const planPath = fileURLToPath(
    new URL(
      "../../test/fixtures/workflow/expected/plans/RebuildWorkflow.plan",
      import.meta.url,
    ),
  );
  const epicPath = fileURLToPath(
    new URL(
      "../../test/fixtures/workflow/expected/tasks/RebuildWorkflow/epic.task",
      import.meta.url,
    ),
  );
  const phasePath = fileURLToPath(
    new URL(
      "../../test/fixtures/workflow/expected/tasks/RebuildWorkflow/P1A.task",
      import.meta.url,
    ),
  );
  const plan = parsePlan(
    await files.readFile(planPath, "utf8"),
    "workflow/plans/RebuildWorkflow.plan",
  ).model;
  const epic = parseEpicTask(
    await files.readFile(epicPath, "utf8"),
    "workflow/tasks/RebuildWorkflow/epic.task",
  ).model;
  const phase = parsePhaseTasks(
    await files.readFile(phasePath, "utf8"),
    "workflow/tasks/RebuildWorkflow/P1A.task",
  ).model;
  const task = phase.tasks[0]!;

  check("PlanModelSchema", plan);
  assert.equal(
    Schema.is(schema("PlanModelSchema"))({
      ...plan,
      verification: [
        {
          id: "V1",
          title: "Run the focused checks.",
          line: 1,
        },
      ],
    }),
    true,
  );
  assert.equal(
    Schema.is(schema("PlanModelSchema"))({ ...plan, verification: [1] }),
    false,
  );
  check("PlanObjectSchema", plan.outcomes[0]!);
  check("EpicModelSchema", epic);
  check("PhaseTasksModelSchema", phase);
  check("TaskModelSchema", task);
  check("TaskCommentSchema", task.comments[0]!);
  check("WorkflowTaskReferenceSchema", task.blockedBy[0]!);
  check("WorkflowPlanReferenceSchema", task.derivesFrom[0]!);
  check("WorkflowReferenceSchema", task.blockedBy[0]!);

  const invalidStatus = parsePlan(
    (await files.readFile(planPath, "utf8")).replace(
      "status  active",
      "status",
    ),
    "workflow/plans/RebuildWorkflow.plan",
  );
  assert.ok(
    invalidStatus.diagnostics.some(({ code }) => code === "PLAN_STATUS"),
  );
  check("PlanModelSchema", invalidStatus.model);
});
