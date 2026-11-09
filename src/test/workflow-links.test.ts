import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { checkRepository } from "../repository-check.js";
import { createWorkflowApplicationService } from "../workflow-application.js";
import { writeFile } from "./helpers/index-file.js";

const plan = [
  "plan Road",
  "title  Road",
  "goal",
  "    Ship the road. See @plan.Road.O1 and @epic.V3.",
  "",
  "outcomes",
  "    O1  The road is open.",
  "",
].join("\n");

const epic = (description: string) =>
  [
    "epic         V3",
    "title        Flow",
    "status       active",
    "description",
    ...description.split("\n").map((line) => (line ? `    ${line}` : "")),
    "",
  ].join("\n");

const phase = (description: string) =>
  [
    "phase P1",
    "title First",
    "tasks",
    "    T1",
    "        title        First task",
    "        status       open",
    "        priority     high",
    "        description",
    ...description
      .split("\n")
      .map((line) => (line ? `            ${line}` : "")),
    "        comment      2026-11-09T03:15:00Z",
    "            Follows @T1 and @task.V3.T1.",
    "",
  ].join("\n");

async function repository(
  t: test.TestContext,
  files: Record<string, string>,
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "workflow-prose-references-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  for (const [path, contents] of Object.entries({
    "workflow/spec.index": "",
    "workflow/plans/Road.plan": plan,
    ...files,
  })) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), contents, "utf8");
  }
  return root;
}

test("prose references that resolve, and non-references, pass check", async (t) => {
  const root = await repository(t, {
    "workflow/tasks/V3/epic.task": epic(
      [
        "Goal: @plan.Road.O1, @plan.Road, @plan.Road.{O1}.",
        "Apply `skill:policy-testing`; mail a@b.com; ping @policy-testing.",
        "Code is ignored: `@plan.Road.O99`.",
        "```",
        "@plan.Missing.O1",
        "```",
      ].join("\n"),
    ),
    "workflow/tasks/V3/P1.task": phase("Builds @plan.Road.O1 for @epic.V3."),
  });

  const result = await checkRepository(root);

  assert.deepEqual(result.diagnostics, []);
});

test("a dangling plan object in prose fails check", async (t) => {
  const root = await repository(t, {
    "workflow/tasks/V3/epic.task": epic(
      "Tracks @plan.X.O99 and @plan.Road.O99.",
    ),
    "workflow/tasks/V3/P1.task": phase("Builds @plan.Road.O1."),
  });

  const result = await checkRepository(root);

  assert.equal(result.ok, false);
  assert.deepEqual(
    result.diagnostics.map(({ code, filePath, message }) => ({
      code,
      filePath,
      message,
    })),
    [
      {
        code: "UNRESOLVED_PROSE_REFERENCE",
        filePath: "workflow/tasks/V3/epic.task",
        message: "Prose reference @plan.X.O99 does not resolve.",
      },
      {
        code: "UNRESOLVED_PROSE_REFERENCE",
        filePath: "workflow/tasks/V3/epic.task",
        message: "Prose reference @plan.Road.O99 does not resolve.",
      },
    ],
  );
});

test("a dangling reference in an Epic loop section or note fails check", async (t) => {
  const root = await repository(t, {
    "workflow/tasks/V3/epic.task": [
      epic("Fine.").trimEnd(),
      "skill        to-loop@9b1dd09",
      "instructions",
      "    Follow @plan.Road.O7.",
      "note 2026-11-09T03:15:00Z",
      "    Call for the user's read about @task.V3.T9.",
      "",
    ].join("\n"),
    "workflow/tasks/V3/P1.task": phase("Builds @plan.Road.O1."),
  });

  const result = await checkRepository(root);

  assert.deepEqual(
    result.diagnostics.map(({ line, message }) => `${line} ${message}`),
    [
      "8 Prose reference @plan.Road.O7 does not resolve.",
      "10 Prose reference @task.V3.T9 does not resolve.",
    ],
  );
});

test("a dangling reference in a phase card or phase comment fails check", async (t) => {
  const root = await repository(t, {
    "workflow/tasks/V3/epic.task": epic("Fine."),
    "workflow/tasks/V3/P1.task": phase("Builds @plan.Road.O1.").replace(
      "title First\n",
      "title First\ndescription\n    Gate: @plan.Road.D4.\ncomment 2026-11-09T03:15:00Z\n    After @T3.\n",
    ),
  });

  const result = await checkRepository(root);

  assert.deepEqual(
    result.diagnostics.map(({ line, message }) => `${line} ${message}`),
    [
      "4 Prose reference @plan.Road.D4 does not resolve.",
      "6 Prose reference @T3 does not resolve.",
    ],
  );
});

test("dangling and malformed prose references fail in Tasks, comments and Specs", async (t) => {
  const spec = (
    await readFile(
      new URL(
        "../../test/fixtures/expected/actor-lifecycle.spec",
        import.meta.url,
      ),
      "utf8",
    )
  ).replace(/^(\s+must\s+.*)$/m, "$1 See @R99 and @spec.Nowhere.");
  const root = await repository(t, {
    "specs/Actor.spec": spec,
    "workflow/spec.index": "specs/Actor.spec\n",
    "workflow/tasks/V3/epic.task": epic("Fine."),
    "workflow/tasks/V3/P1.task": phase(
      "Needs @T9, @task.V3.P1.T7, @epic.V4 and @task.Gone.T1.",
    ),
  });

  const result = await checkRepository(root);
  const prose = result.diagnostics.filter(({ code }) =>
    /PROSE_REFERENCE$/.test(code),
  );

  assert.deepEqual(
    prose.map(
      ({ code, filePath, message }) => `${filePath} ${code} ${message}`,
    ),
    [
      "specs/Actor.spec UNRESOLVED_PROSE_REFERENCE Prose reference @R99 does not resolve.",
      "specs/Actor.spec UNRESOLVED_PROSE_REFERENCE Prose reference @spec.Nowhere does not resolve.",
      "workflow/tasks/V3/P1.task MALFORMED_PROSE_REFERENCE Prose reference @task.V3.P1.T7 is not a valid reference.",
      "workflow/tasks/V3/P1.task UNRESOLVED_PROSE_REFERENCE Prose reference @T9 does not resolve.",
      "workflow/tasks/V3/P1.task UNRESOLVED_PROSE_REFERENCE Prose reference @epic.V4 does not resolve.",
      "workflow/tasks/V3/P1.task UNRESOLVED_PROSE_REFERENCE Prose reference @task.Gone.T1 does not resolve.",
    ],
  );
});

test("a Plan's prose may link a Spec and a Task, and dangling ones still fail", async (t) => {
  const spec = await readFile(
    new URL(
      "../../test/fixtures/expected/actor-lifecycle.spec",
      import.meta.url,
    ),
    "utf8",
  );
  const files = {
    "specs/Actor.spec": spec,
    "workflow/spec.index": "specs/Actor.spec\n",
    "workflow/tasks/V3/epic.task": epic("Fine."),
    "workflow/tasks/V3/P1.task": phase("Builds @plan.Road.O1."),
  };
  const root = await repository(t, {
    ...files,
    "workflow/plans/Road.plan": plan.replace(
      "Ship the road.",
      "Ship the road per @spec.ActorLeaseDisposal and @task.V3.T1.",
    ),
  });
  assert.deepEqual((await checkRepository(root)).diagnostics, []);

  const dangling = await repository(t, {
    ...files,
    "workflow/plans/Road.plan": plan.replace(
      "Ship the road.",
      "See @spec.Nowhere and @task.V3.T9.",
    ),
  });
  assert.deepEqual(
    (await checkRepository(dangling)).diagnostics.map(({ code }) => code),
    ["UNRESOLVED_PROSE_REFERENCE", "UNRESOLVED_PROSE_REFERENCE"],
  );
});

async function linkLines(root: string, target: string) {
  const result = await createWorkflowApplicationService().execute({
    version: 1,
    op: "query.links",
    root,
    input: { mode: "links", target },
  });
  if (!result.ok) throw new Error(result.error.message);
  return (result.data.links ?? []).map(
    ({ filePath, line, via }) => `${filePath}:${line} ${via}`,
  );
}

test("a link in multi-line prose is reported on the line it is written on, once per line", async (t) => {
  const root = await repository(t, {
    "workflow/tasks/V3/epic.task": epic(
      [
        "Opening line without links.",
        "First cite @plan.Road.O1 here and again @plan.Road.O1 here.",
        "Plain line.",
        "Run `skill:build-a-loop` is code; use skill:build-a-loop.",
        "```",
        "@plan.Road.O1",
        "```",
        "Third cite @plan.Road.O1 closes.",
      ].join("\n"),
    ),
    "workflow/tasks/V3/P1.task": phase("Builds @plan.Road.O1."),
  });

  assert.deepEqual(await linkLines(root, "@plan.Road.O1"), [
    "workflow/plans/Road.plan:4 prose",
    "workflow/tasks/V3/P1.task:9 prose",
    "workflow/tasks/V3/epic.task:6 prose",
    "workflow/tasks/V3/epic.task:12 prose",
  ]);
  assert.deepEqual(await linkLines(root, "skill:build-a-loop"), [
    "workflow/tasks/V3/epic.task:8 prose",
  ]);
});

test("a dangling prose link is diagnosed at its written line", async (t) => {
  const root = await repository(t, {
    "workflow/tasks/V3/epic.task": epic(
      ["One.", "Two.", "Three @plan.Road.O99 here."].join("\n"),
    ),
    "workflow/tasks/V3/P1.task": phase("Builds @plan.Road.O1."),
  });

  const result = await checkRepository(root);

  assert.deepEqual(
    result.diagnostics.map(({ filePath, line }) => [filePath, line]),
    [["workflow/tasks/V3/epic.task", 7]],
  );
});
