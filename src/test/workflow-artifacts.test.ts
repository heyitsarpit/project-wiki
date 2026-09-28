import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  analyzeEpicArtifact,
  analyzePlanArtifact,
  analyzePhaseTasksArtifact,
  formatEpicTask,
  formatPhaseTasks,
  formatPlan,
  parseEpicTask,
  parsePhaseTasks,
  parsePlan,
  validateEpicTask,
  validatePhaseTasks,
  validatePlan,
} from "../workflow-artifacts.js";

const expectedPlanPath = fileURLToPath(
  new URL(
    "../../test/fixtures/workflow/expected/plans/RebuildWorkflow.plan",
    import.meta.url,
  ),
);
const inputPlanPath = fileURLToPath(
  new URL(
    "../../test/fixtures/workflow/input/plans/RebuildWorkflow.plan",
    import.meta.url,
  ),
);
const planRepoPath = "workflow/plans/RebuildWorkflow.plan";

function workflowSemantics<T>(value: T): unknown {
  const presentationFields = new Set(["filePath", "line", "value"]);
  if (Array.isArray(value)) return value.map(workflowSemantics);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !presentationFields.has(key))
        .map(([key, child]) => [key, workflowSemantics(child)]),
    );
  }
  return value;
}

test("a plan file projects addressable objects and preserves multiline goal text", async () => {
  const source = await readFile(expectedPlanPath, "utf8");
  const result = parsePlan(source, planRepoPath);

  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.model.id, "RebuildWorkflow");
  assert.equal(result.model.title, "Rebuild the workflow and spec system");
  assert.equal(
    result.model.goal,
    "Keep artifacts human-editable while giving agents stable IDs, graph queries, and safe CLI mutations.\n" +
      "Preserve the existing line-oriented feel while adding graph and CLI features.",
  );
  assert.deepEqual(
    result.model.outcomes.map(({ id }) => id),
    ["O1", "O2"],
  );
  assert.equal(
    result.model.outcomes[0]?.description,
    "Plans, tasks, and distributed specs resolve through IDs rather than embedded filesystem paths.",
  );
  assert.equal(
    result.model.decisions[0]?.description,
    "Multi-line content uses nested text blocks and preserves authored line breaks.\n\n" +
      "Interior blank lines in a value remain part of that value.",
  );
  assert.deepEqual(validatePlan(source, planRepoPath).diagnostics, []);
});

test("a plan formatter canonicalizes indentation while preserving paragraph blanks", async () => {
  const source = await readFile(inputPlanPath, "utf8");
  const expected = await readFile(expectedPlanPath, "utf8");

  assert.equal(formatPlan(source, planRepoPath), expected);
  assert.equal(formatPlan(expected, planRepoPath), expected);
});

test("a plan formatter soft-wraps long block lines without changing authored breaks", () => {
  const longTitle =
    "This plan proves that long inline values wrap under their field value while retaining every authored word and its source range.";
  const longLine =
    "Keep long authored prose intact while the formatter places physical lines under its one hundred column limit. " +
    "A marked continuation folds back into this same semantic line after parsing.";
  const source =
    "plan WrapWidth\n" +
    `  title ${longTitle}\n` +
    "      status proposed\n" +
    "      goal\n" +
    `            ${longLine}\n` +
    String.raw`            A literal terminal backslash is encoded as \\` +
    "\n" +
    "            A second authored line stays separate.\n" +
    "\n" +
    "            A second paragraph stays separate too.\n";
  const path = "workflow/plans/WrapWidth.plan";
  const before = parsePlan(source, path);
  const analysis = analyzePlanArtifact(source, path);
  const formatted = formatPlan(source, path);
  const after = parsePlan(formatted, path);

  assert.deepEqual(before.diagnostics, []);
  assert.deepEqual(after.diagnostics, []);
  assert.equal(after.model.title, before.model.title);
  assert.equal(after.model.goal, before.model.goal);
  const sourceTitle = analysis.sourceFields?.find(
    ({ name }) => name === "title",
  );
  assert.equal(
    source.slice(sourceTitle?.valueSpan?.start, sourceTitle?.valueSpan?.end),
    longTitle,
  );
  assert.match(formatted, /\\\n/);
  assert.ok(
    formatted.includes(
      String.raw`A literal terminal backslash is encoded as \\` + "\n",
    ),
  );
  const outputLines = formatted.split("\n");
  const titleEnd = outputLines.indexOf("status  proposed");
  assert.ok(titleEnd > 1);
  assert.ok(
    outputLines.slice(2, titleEnd).every((line) => !line.endsWith("\\")),
  );
  assert.ok(outputLines.every((line) => line.length <= 100));
  assert.equal(formatPlan(formatted, path), formatted);
});

test("ordinary inline wraps preserve a literal backslash before a word boundary", () => {
  const planTitle = `${"p".repeat(89)}\\ boundary words`;
  const planSource = [
    "plan InlineBackslash",
    `  title ${planTitle}`,
    "  status active",
    "  goal",
    "      Goal.",
    "outcomes",
    "    O1  Outcome.",
    "",
  ].join("\n");
  const planPath = "workflow/plans/InlineBackslash.plan";
  const planBefore = parsePlan(planSource, planPath);
  const planFormatted = formatPlan(planSource, planPath);
  const planAfter = parsePlan(planFormatted, planPath);

  assert.deepEqual(planBefore.diagnostics, []);
  assert.deepEqual(planAfter.diagnostics, []);
  assert.deepEqual(planAfter.model.title, planBefore.model.title);
  assert.ok(planFormatted.split("\n").every((line) => line.length <= 100));
  assert.ok(planFormatted.split("\n").some((line) => line.endsWith("\\\\")));
  assert.equal(formatPlan(planFormatted, planPath), planFormatted);

  const taskTitle = `${"t".repeat(81)}\\ boundary words`;
  const taskSource = [
    "phase P1",
    "    title Inline backslash",
    "    tasks",
    "        T1",
    `            title ${taskTitle}`,
    "            status open",
    "            priority high",
    "",
  ].join("\n");
  const taskPath = "workflow/tasks/InlineBackslash/P1.task";
  const taskBefore = parsePhaseTasks(taskSource, taskPath);
  const taskFormatted = formatPhaseTasks(taskSource, taskPath);
  const taskAfter = parsePhaseTasks(taskFormatted, taskPath);

  assert.deepEqual(taskBefore.diagnostics, []);
  assert.deepEqual(taskAfter.diagnostics, []);
  assert.deepEqual(
    taskAfter.model.tasks[0]?.title,
    taskBefore.model.tasks[0]?.title,
  );
  assert.ok(taskFormatted.split("\n").every((line) => line.length <= 100));
  assert.ok(taskFormatted.split("\n").some((line) => line.endsWith("\\\\")));
  assert.equal(formatPhaseTasks(taskFormatted, taskPath), taskFormatted);
});

test("inline wrap width includes escaped terminal backslashes", () => {
  const planTitle = `${"p".repeat(40)} ${"q".repeat(50)}\\ tail ${"r".repeat(20)}`;
  const planSource = [
    "plan InlineBackslashWidth",
    `  title ${planTitle}`,
    "  status active",
    "  goal",
    "      Goal.",
    "outcomes",
    "    O1  Outcome.",
    "",
  ].join("\n");
  const planPath = "workflow/plans/InlineBackslashWidth.plan";
  const planBefore = parsePlan(planSource, planPath);
  const planFormatted = formatPlan(planSource, planPath);
  const planAfter = parsePlan(planFormatted, planPath);

  assert.deepEqual(planBefore.diagnostics, []);
  assert.deepEqual(planAfter.diagnostics, []);
  assert.equal(planAfter.model.title, planBefore.model.title);
  assert.ok(planFormatted.split("\n").every((line) => line.length <= 100));
  assert.equal(formatPlan(planFormatted, planPath), planFormatted);

  const taskTitle = `${"t".repeat(30)} ${"u".repeat(51)}\\ tail ${"v".repeat(20)}`;
  const taskSource = [
    "phase P1",
    "    title Inline backslash width",
    "    tasks",
    "        T1",
    `            title ${taskTitle}`,
    "            status open",
    "            priority high",
    "",
  ].join("\n");
  const taskPath = "workflow/tasks/InlineBackslashWidth/P1.task";
  const taskBefore = parsePhaseTasks(taskSource, taskPath);
  const taskFormatted = formatPhaseTasks(taskSource, taskPath);
  const taskAfter = parsePhaseTasks(taskFormatted, taskPath);

  assert.deepEqual(taskBefore.diagnostics, []);
  assert.deepEqual(taskAfter.diagnostics, []);
  assert.equal(
    taskAfter.model.tasks[0]?.title,
    taskBefore.model.tasks[0]?.title,
  );
  assert.ok(taskFormatted.split("\n").every((line) => line.length <= 100));
  assert.equal(formatPhaseTasks(taskFormatted, taskPath), taskFormatted);
});

test("long inline wraps preserve repeated whitespace separators", () => {
  const planTitle =
    `${"p".repeat(89)}  keeps spaces ${"with words ".repeat(12)}`.trimEnd();
  const planSource = [
    "plan InlineSpaces",
    `  title ${planTitle}`,
    "  status active",
    "  goal",
    "      Goal.",
    "outcomes",
    "    O1  Outcome.",
    "",
  ].join("\n");
  const planPath = "workflow/plans/InlineSpaces.plan";
  const planBefore = parsePlan(planSource, planPath);
  const planFormatted = formatPlan(planSource, planPath);
  const planAfter = parsePlan(planFormatted, planPath);

  assert.deepEqual(planBefore.diagnostics, []);
  assert.deepEqual(planAfter.diagnostics, []);
  assert.equal(planAfter.model.title, planBefore.model.title);
  assert.ok(planFormatted.split("\n").every((line) => line.length <= 100));
  assert.equal(formatPlan(planFormatted, planPath), planFormatted);

  const taskTitle =
    `${"t".repeat(79)}   keeps spaces ${"with words ".repeat(12)}`.trimEnd();
  const taskSource = [
    "phase P1",
    "    title Inline spaces",
    "    tasks",
    "        T1",
    `            title ${taskTitle}`,
    "            status open",
    "            priority high",
    "",
  ].join("\n");
  const taskPath = "workflow/tasks/InlineSpaces/P1.task";
  const taskBefore = parsePhaseTasks(taskSource, taskPath);
  const taskFormatted = formatPhaseTasks(taskSource, taskPath);
  const taskAfter = parsePhaseTasks(taskFormatted, taskPath);

  assert.deepEqual(taskBefore.diagnostics, []);
  assert.deepEqual(taskAfter.diagnostics, []);
  assert.equal(
    taskAfter.model.tasks[0]?.title,
    taskBefore.model.tasks[0]?.title,
  );
  assert.ok(taskFormatted.split("\n").every((line) => line.length <= 100));
  assert.equal(formatPhaseTasks(taskFormatted, taskPath), taskFormatted);
});

test("wrapped outcome titles stay distinct from their descriptions at each ID width", async () => {
  const input = await readFile(
    new URL(
      "../../test/fixtures/workflow/input/plans/WrapWidth.plan",
      import.meta.url,
    ),
    "utf8",
  );
  const expected = await readFile(
    new URL(
      "../../test/fixtures/workflow/expected/plans/WrapWidth.plan",
      import.meta.url,
    ),
    "utf8",
  );
  const path = "workflow/plans/WrapWidth.plan";
  const before = parsePlan(input, path);
  const after = parsePlan(expected, path);
  const formattedInput = formatPlan(input, path);

  assert.deepEqual(before.diagnostics, []);
  assert.deepEqual(after.diagnostics, []);
  assert.ok(
    formattedInput.split("\n").every((line) => line.length <= 100),
    "formatted Plan lines must not exceed 100 columns",
  );
  assert.deepEqual(
    workflowSemantics(parsePlan(formattedInput, path).model),
    workflowSemantics(before.model),
  );
  assert.equal(formatPlan(formattedInput, path), formattedInput);
  assert.deepEqual(
    workflowSemantics(after.model.outcomes),
    workflowSemantics(before.model.outcomes),
  );
  assert.deepEqual(
    after.model.outcomes.map(({ title, description }) => [title, description]),
    [
      [
        "An outcome heading title that is deliberately long enough to require continuation lines and prove that the value column is derived from the actual identifier width for O1.",
        "O1 description remains separate from its wrapped heading title.",
      ],
      [
        "An outcome heading title that is deliberately long enough to require continuation lines and prove that the value column is derived from the actual identifier width for O12.",
        "O12 description remains separate from its wrapped heading title.",
      ],
      [
        "An outcome heading title that is deliberately long enough to require continuation lines and prove that the value column is derived from the actual identifier width for O100.",
        "O100 description remains separate from its wrapped heading title.",
      ],
    ],
  );
  assert.equal(formatPlan(expected, path), expected);
  assert.ok(expected.split("\n").every((line) => line.length <= 100));
});

test("the Plan codec analyzes a paired artifact once and preserves multiline text", async () => {
  const source = await readFile(inputPlanPath, "utf8");
  const expected = await readFile(expectedPlanPath, "utf8");
  let layoutParses = 0;
  let schemaDecodes = 0;

  const analysis = analyzePlanArtifact(source, planRepoPath, {
    onLayoutParse: (kind) => {
      assert.equal(kind, "plan");
      layoutParses += 1;
    },
    onSchemaDecode: (kind) => {
      assert.equal(kind, "plan");
      schemaDecodes += 1;
    },
  });

  assert.equal(layoutParses, 1);
  assert.equal(schemaDecodes, 1);
  assert.deepEqual(analysis.layout.syntaxIssues, []);
  assert.deepEqual(analysis.diagnostics, []);
  assert.equal(analysis.formatted, expected);
  assert.equal(
    analysis.model.decisions[0]?.description,
    "Multi-line content uses nested text blocks and preserves authored line breaks.\n\n" +
      "Interior blank lines in a value remain part of that value.",
  );
  assert.equal(formatPlan(analysis.formatted!, planRepoPath), expected);
});

test("workflow codec diagnostics point to the source line in their artifact", () => {
  const source = "plan Broken\n  title\n";
  const analysis = analyzePlanArtifact(source, "workflow/plans/Broken.plan");

  assert.ok(analysis.diagnostics.length > 0);
  for (const diagnostic of analysis.diagnostics) {
    const line = analysis.layout.lines.find(
      (candidate) => candidate.number === diagnostic.line,
    )!;
    assert.equal(diagnostic.filePath, "workflow/plans/Broken.plan");
    assert.deepEqual(
      { start: diagnostic.start, end: diagnostic.end },
      line.span,
    );
    assert.equal(
      source.slice(diagnostic.start, diagnostic.end),
      `${line.indentation}${line.content}`,
    );
  }
});

test("the Task codec analyzes paired Epic and phase artifacts once", async (t) => {
  await t.test("Epic", async () => {
    const source = await readFile(
      new URL(
        "../../test/fixtures/workflow/input/tasks/RebuildWorkflow/epic.task",
        import.meta.url,
      ),
      "utf8",
    );
    const expected = await readFile(
      new URL(
        "../../test/fixtures/workflow/expected/tasks/RebuildWorkflow/epic.task",
        import.meta.url,
      ),
      "utf8",
    );
    let layoutParses = 0;
    const decodedKinds: string[] = [];
    const analysis = analyzeEpicArtifact(
      source,
      "workflow/tasks/RebuildWorkflow/epic.task",
      {
        onLayoutParse: (kind) => {
          assert.equal(kind, "epic");
          layoutParses += 1;
        },
        onSchemaDecode: (kind) => decodedKinds.push(kind),
      },
    );

    assert.equal(layoutParses, 1);
    assert.deepEqual(decodedKinds, ["epic"]);
    assert.deepEqual(analysis.layout.syntaxIssues, []);
    assert.deepEqual(analysis.diagnostics, []);
    assert.equal(analysis.formatted, expected);
    assert.deepEqual(
      analysis.model.blockedBy.map(({ value }) => value),
      ["@task.RebuildWorkflow.T1A", "@task.Other.T99"],
    );
  });

  await t.test("phase tasks", async () => {
    const source = await readFile(
      new URL(
        "../../test/fixtures/workflow/input/tasks/RebuildWorkflow/P1.task",
        import.meta.url,
      ),
      "utf8",
    );
    const expected = await readFile(
      new URL(
        "../../test/fixtures/workflow/expected/tasks/RebuildWorkflow/P1.task",
        import.meta.url,
      ),
      "utf8",
    );
    let layoutParses = 0;
    const decodedKinds: string[] = [];
    const analysis = analyzePhaseTasksArtifact(
      source,
      "workflow/tasks/RebuildWorkflow/P1.task",
      {
        onLayoutParse: (kind) => {
          assert.equal(kind, "phase-tasks");
          layoutParses += 1;
        },
        onSchemaDecode: (kind) => decodedKinds.push(kind),
      },
    );

    assert.equal(layoutParses, 1);
    assert.deepEqual(decodedKinds, ["phase-tasks"]);
    assert.deepEqual(analysis.layout.syntaxIssues, []);
    assert.deepEqual(analysis.diagnostics, []);
    assert.equal(analysis.formatted, expected);
    const phaseTitleField = analysis.sourceFields?.find(
      ({ owner, ownerId, name }) =>
        owner === "phase" && ownerId === "P1" && name === "title",
    );
    assert.ok(phaseTitleField);
    assert.equal(
      source.slice(
        phaseTitleField.valueSpan?.start,
        phaseTitleField.valueSpan?.end,
      ),
      "Core model",
    );
    assert.match(
      analysis.model.tasks[0]?.description ?? "",
      /source files readable and directly editable by humans\./,
    );
    assert.deepEqual(
      analysis.model.tasks[0]?.derivesFrom.map(({ value }) => value),
      ["@plan.RebuildWorkflow.D1", "@plan.RebuildWorkflow.C1"],
    );
  });
});

test("a plan formatter preserves an authored trailing blank line", async () => {
  const canonical = await readFile(expectedPlanPath, "utf8");
  const sourceWithTrailingBlankLine = `${canonical}\n`;
  const rebuildExample = await readFile(
    new URL(
      "../../design/examples/workflow/plans/RebuildWorkflow.plan",
      import.meta.url,
    ),
    "utf8",
  );

  assert.equal(
    formatPlan(sourceWithTrailingBlankLine, planRepoPath),
    sourceWithTrailingBlankLine,
  );
  assert.ok(rebuildExample.endsWith("\n\n"));
  assert.equal(formatPlan(rebuildExample, planRepoPath), rebuildExample);
});

test("stress repository workflow examples use canonical formatting", async () => {
  const examples = [
    {
      path: "../../examples/stress-repository/workflow/plans/StressPlan.plan",
      repositoryPath: "workflow/plans/StressPlan.plan",
      format: formatPlan,
      parse: parsePlan,
    },
    {
      path: "../../examples/stress-repository/workflow/tasks/StressEpic/epic.task",
      repositoryPath: "workflow/tasks/StressEpic/epic.task",
      format: formatEpicTask,
      parse: parseEpicTask,
    },
    {
      path: "../../examples/stress-repository/workflow/tasks/StressEpic/P1.task",
      repositoryPath: "workflow/tasks/StressEpic/P1.task",
      format: formatPhaseTasks,
      parse: parsePhaseTasks,
    },
  ];

  for (const example of examples) {
    const source = await readFile(
      new URL(example.path, import.meta.url),
      "utf8",
    );
    const formatted = example.format(source, example.repositoryPath);
    assert.equal(formatted, source, example.path);
    assert.deepEqual(
      workflowSemantics(example.parse(formatted, example.repositoryPath).model),
      workflowSemantics(example.parse(source, example.repositoryPath).model),
      example.path,
    );
  }
});

test("paired CLI Plan fixtures are canonical and retain their authored goal text", async (t) => {
  const fixtures = [
    {
      path: "../../test/fixtures/cli/expected/repair-cleanup-repository/workflow/plans/Workflow.plan",
      repositoryPath: "workflow/plans/Workflow.plan",
      goal: "Keep referenced tombstones valid.",
      outcome: "Cleanup preserves live references.",
    },
    {
      path: "../../test/fixtures/cli/expected/repair-migrate-repository/workflow/plans/Roadmap.plan",
      repositoryPath: "workflow/plans/Roadmap.plan",
      goal: "Preserve the existing reference graph.",
      outcome: "Local migration remains valid.",
    },
  ];
  for (const fixture of fixtures) {
    await t.test(fixture.repositoryPath, async () => {
      const source = await readFile(
        new URL(fixture.path, import.meta.url),
        "utf8",
      );
      const parsed = parsePlan(source, fixture.repositoryPath);

      assert.deepEqual(parsed.diagnostics, []);
      assert.equal(formatPlan(source, fixture.repositoryPath), source);
      assert.equal(parsed.model.goal, fixture.goal);
      assert.equal(parsed.model.outcomes[0]?.title, fixture.outcome);
      assert.deepEqual(
        workflowSemantics(
          parsePlan(
            formatPlan(source, fixture.repositoryPath),
            fixture.repositoryPath,
          ).model,
        ),
        workflowSemantics(parsed.model),
      );
    });
  }
});

test("wrapped Epic and task CLI fixtures preserve decoded artifact content", async () => {
  const cases = [
    {
      input: "../../test/fixtures/workflow/input/tasks/WrapWidth/epic.task",
      expected:
        "../../test/fixtures/workflow/expected/tasks/WrapWidth/epic.task",
      path: "workflow/tasks/WrapWidth/epic.task",
      parse: parseEpicTask,
      format: formatEpicTask,
    },
    {
      input: "../../test/fixtures/workflow/input/tasks/WrapWidth/P1.task",
      expected: "../../test/fixtures/workflow/expected/tasks/WrapWidth/P1.task",
      path: "workflow/tasks/WrapWidth/P1.task",
      parse: parsePhaseTasks,
      format: formatPhaseTasks,
    },
  ];

  for (const fixture of cases) {
    const source = await readFile(
      fileURLToPath(new URL(fixture.input, import.meta.url)),
      "utf8",
    );
    const expected = await readFile(
      fileURLToPath(new URL(fixture.expected, import.meta.url)),
      "utf8",
    );
    const before = fixture.parse(source, fixture.path);
    const after = fixture.parse(expected, fixture.path);
    const formattedSource = fixture.format(source, fixture.path);

    assert.deepEqual(before.diagnostics, [], fixture.path);
    assert.deepEqual(after.diagnostics, [], fixture.path);
    assert.ok(
      formattedSource.split("\n").every((line) => line.length <= 100),
      `${fixture.path} formatted lines must not exceed 100 columns`,
    );
    assert.deepEqual(
      workflowSemantics(fixture.parse(formattedSource, fixture.path).model),
      workflowSemantics(before.model),
      fixture.path,
    );
    assert.equal(
      fixture.format(formattedSource, fixture.path),
      formattedSource,
      fixture.path,
    );
    assert.deepEqual(
      workflowSemantics(after.model),
      workflowSemantics(before.model),
      fixture.path,
    );
    assert.equal(
      fixture.format(expected, fixture.path),
      expected,
      fixture.path,
    );
    assert.ok(
      expected.split("\n").every((line) => line.length <= 100),
      fixture.path,
    );
  }
});

test("accepted design workflow examples use canonical formatting", async () => {
  const examples = [
    {
      path: "../../design/examples/workflow/tasks/RebuildWorkflow/epic.task",
      repositoryPath: "workflow/tasks/RebuildWorkflow/epic.task",
      format: formatEpicTask,
    },
    {
      path: "../../design/examples/workflow/tasks/RebuildWorkflow/P1.task",
      repositoryPath: "workflow/tasks/RebuildWorkflow/P1.task",
      format: formatPhaseTasks,
    },
    {
      path: "../../design/examples/workflow/tasks/RebuildWorkflow/P2.task",
      repositoryPath: "workflow/tasks/RebuildWorkflow/P2.task",
      format: formatPhaseTasks,
    },
  ];

  for (const example of examples) {
    const source = await readFile(
      new URL(example.path, import.meta.url),
      "utf8",
    );
    assert.equal(
      example.format(source, example.repositoryPath),
      source,
      example.path,
    );
  }
});

test("proposed Plan and Epic statuses preserve unlisted structurally valid values", async () => {
  const fixtures = [
    {
      input: "../../test/fixtures/workflow/input/plans/PausedWorkflow.plan",
      expected:
        "../../test/fixtures/workflow/expected/plans/PausedWorkflow.plan",
      path: "workflow/plans/PausedWorkflow.plan",
      parse: parsePlan,
      format: formatPlan,
    },
    {
      input:
        "../../test/fixtures/workflow/input/tasks/PausedWorkflow/epic.task",
      expected:
        "../../test/fixtures/workflow/expected/tasks/PausedWorkflow/epic.task",
      path: "workflow/tasks/PausedWorkflow/epic.task",
      parse: parseEpicTask,
      format: formatEpicTask,
    },
  ];

  for (const fixture of fixtures) {
    const input = await readFile(
      fileURLToPath(new URL(fixture.input, import.meta.url)),
      "utf8",
    );
    const expected = await readFile(
      fileURLToPath(new URL(fixture.expected, import.meta.url)),
      "utf8",
    );
    const parsed = fixture.parse(input, fixture.path);

    assert.deepEqual(parsed.diagnostics, []);
    assert.equal(parsed.model.status, "paused");
    assert.equal(fixture.format(input, fixture.path), expected);
  }
});

test("Plan and Epic status fields still reject empty values", async () => {
  const planSource = (await readFile(expectedPlanPath, "utf8")).replace(
    /^status\s+active$/m,
    "status",
  );
  const epicPath = fileURLToPath(
    new URL(
      "../../test/fixtures/workflow/expected/tasks/RebuildWorkflow/epic.task",
      import.meta.url,
    ),
  );
  const epicSource = (await readFile(epicPath, "utf8")).replace(
    /^status\s+active$/m,
    "status",
  );

  assert.ok(
    parsePlan(planSource, planRepoPath).diagnostics.some(
      ({ code }) => code === "PLAN_STATUS",
    ),
  );
  assert.ok(
    parseEpicTask(
      epicSource,
      "workflow/tasks/RebuildWorkflow/epic.task",
    ).diagnostics.some(({ code }) => code === "EPIC_STATUS"),
  );
});

test("Epic and phase identities come from workflow paths and typed references stay unresolved addresses", async () => {
  const epicSource = await readFile(
    fileURLToPath(
      new URL(
        "../../test/fixtures/workflow/expected/tasks/RebuildWorkflow/epic.task",
        import.meta.url,
      ),
    ),
    "utf8",
  );
  const phaseSource = await readFile(
    fileURLToPath(
      new URL(
        "../../test/fixtures/workflow/expected/tasks/RebuildWorkflow/P1.task",
        import.meta.url,
      ),
    ),
    "utf8",
  );
  const epic = parseEpicTask(
    epicSource,
    "workflow/tasks/RebuildWorkflow/epic.task",
  );
  const phase = parsePhaseTasks(
    phaseSource,
    "workflow/tasks/RebuildWorkflow/P1.task",
  );

  assert.deepEqual(epic.diagnostics, []);
  assert.equal(epic.model.id, "RebuildWorkflow");
  assert.deepEqual(
    epic.model.derivesFrom.map(({ value }) => value),
    ["@plan.RebuildWorkflow.O1", "@plan.RebuildWorkflow.O2"],
  );
  assert.equal(
    epic.model.description,
    "The repository-native workflow for planning, task graphs, specs, and code.",
  );
  assert.deepEqual(
    epic.model.blockedBy.map(({ value }) => value),
    ["@task.RebuildWorkflow.T1A", "@task.Other.T99"],
  );
  assert.deepEqual(phase.diagnostics, []);
  assert.equal(phase.model.epicId, "RebuildWorkflow");
  assert.equal(phase.model.id, "P1");
  assert.equal(phase.model.tasks[0]?.id, "T1");
  assert.ok(phase.model.tasks.some(({ id }) => id === "T1A1A2B"));
  assert.deepEqual(
    phase.model.tasks[0]?.satisfies.map(({ value }) => value),
    ["@plan.RebuildWorkflow.O1"],
  );
  assert.equal(phase.model.tasks[2]?.blockedBy[0]?.epicId, "RebuildWorkflow");
  assert.equal(phase.model.tasks[2]?.blockedBy[0]?.taskId, "T1A");
  assert.deepEqual(
    validateEpicTask(epicSource, "workflow/tasks/RebuildWorkflow/epic.task")
      .diagnostics,
    [],
  );
  assert.deepEqual(
    validatePhaseTasks(phaseSource, "workflow/tasks/RebuildWorkflow/P1.task")
      .diagnostics,
    [],
  );
  assert.deepEqual(
    phase.model.tasks[0]?.derivesFrom.map(({ value }) => value),
    ["@plan.RebuildWorkflow.D1", "@plan.RebuildWorkflow.C1"],
  );
  assert.equal(
    phase.model.tasks[0]?.description,
    "Define stable artifact IDs and the allowed reference directions.\n" +
      "Keep the source files readable and directly editable by humans.\n\n" +
      "The CLI resolves relationships by logical ID, not by path.",
  );
  assert.equal(
    phase.model.tasks[0]?.acceptance,
    "Plans, Epics, tasks, and specs have stable addressable IDs.\n" +
      "Validation enforces the allowed reference directions.",
  );
});

test("phase references accept bare same-file tasks and format redundant local qualifiers bare", () => {
  const source = [
    "phase P1",
    "    title Local references",
    "    tasks",
    "        T1",
    "            title First task",
    "            status open",
    "            priority high",
    "        T2",
    "            title Second task",
    "            status open",
    "            priority high",
    "            parent [@T1]",
    "            blocked_by [@task.Example.T1]",
    "",
  ].join("\n");
  const path = "workflow/tasks/Example/P1.task";
  const parsed = parsePhaseTasks(source, path);

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(parsed.model.tasks[1]?.parent[0]?.value, "@T1");
  assert.equal(parsed.model.tasks[1]?.blockedBy[0]?.value, "@task.Example.T1");
  assert.match(formatPhaseTasks(source, path), /parent\s+\[@T1\]/);
  assert.match(formatPhaseTasks(source, path), /blocked_by\s+\[@T1\]/);
});

test("qualified groups expand across Epic and task relationships without changing order or kind", () => {
  const epicPath = "workflow/tasks/Example/epic.task";
  const epicSource = [
    "epic Example",
    "    title Group references",
    "    status active",
    "    blocked_by @task.Blockers.{T2,T1}",
    "    derives_from @plan.Roadmap.{O2,O1}",
    "",
  ].join("\n");
  const epic = parseEpicTask(epicSource, epicPath);
  assert.deepEqual(epic.diagnostics, []);
  assert.deepEqual(
    epic.model.blockedBy.map(({ value }) => value),
    ["@task.Blockers.T2", "@task.Blockers.T1"],
  );
  assert.deepEqual(
    epic.model.derivesFrom.map(({ value }) => value),
    ["@plan.Roadmap.O2", "@plan.Roadmap.O1"],
  );
  const formattedEpic = formatEpicTask(epicSource, epicPath);
  assert.equal(formatEpicTask(formattedEpic, epicPath), formattedEpic);
  assert.match(formattedEpic, /blocked_by\s+@task\.Blockers\.\{T2,T1\}/);
  assert.match(formattedEpic, /derives_from\s+@plan\.Roadmap\.\{O2,O1\}/);

  const phasePath = "workflow/tasks/Example/P1.task";
  const phaseSource = [
    "phase P1",
    "    title Group references",
    "    tasks",
    "        T1",
    "            title First task",
    "            status done",
    "            priority high",
    "        T2",
    "            title Second task",
    "            status open",
    "            priority high",
    "        T3",
    "            title Task with grouped references",
    "            status open",
    "            priority high",
    "            parent @task.Example.{T1}",
    "            blocked_by @task.Example.{T1,T2}",
    "            derives_from @plan.Roadmap.{D1,C1}",
    "            satisfies @plan.Roadmap.{O2,O1}",
    "",
  ].join("\n");
  const phase = parsePhaseTasks(phaseSource, phasePath);
  assert.deepEqual(phase.diagnostics, []);
  const groupedTask = phase.model.tasks[2]!;
  assert.deepEqual(
    groupedTask.parent.map(({ value }) => value),
    ["@task.Example.T1"],
  );
  assert.deepEqual(
    groupedTask.blockedBy.map(({ value }) => value),
    ["@task.Example.T1", "@task.Example.T2"],
  );
  assert.deepEqual(
    groupedTask.derivesFrom.map(({ value }) => value),
    ["@plan.Roadmap.D1", "@plan.Roadmap.C1"],
  );
  assert.deepEqual(
    groupedTask.satisfies.map(({ value }) => value),
    ["@plan.Roadmap.O2", "@plan.Roadmap.O1"],
  );

  const expandedSource = phaseSource
    .replace("parent @task.Example.{T1}", "parent [@task.Example.T1]")
    .replace(
      "blocked_by @task.Example.{T1,T2}",
      "blocked_by [@task.Example.T1, @task.Example.T2]",
    )
    .replace(
      "derives_from @plan.Roadmap.{D1,C1}",
      "derives_from [@plan.Roadmap.D1, @plan.Roadmap.C1]",
    )
    .replace(
      "satisfies @plan.Roadmap.{O2,O1}",
      "satisfies [@plan.Roadmap.O2, @plan.Roadmap.O1]",
    );
  const expanded = parsePhaseTasks(expandedSource, phasePath);
  assert.deepEqual(expanded.diagnostics, []);
  assert.deepEqual(groupedTask, expanded.model.tasks[2]);

  const formattedPhase = formatPhaseTasks(phaseSource, phasePath);
  assert.equal(formatPhaseTasks(formattedPhase, phasePath), formattedPhase);
  assert.match(formattedPhase, /parent\s+\[@T1\]/);
  assert.match(formattedPhase, /blocked_by\s+\[@T1, @T2\]/);
  assert.match(formattedPhase, /derives_from\s+@plan\.Roadmap\.\{D1,C1\}/);
  assert.match(formattedPhase, /satisfies\s+@plan\.Roadmap\.\{O2,O1\}/);

  const overfullParent = phaseSource.replace(
    "parent @task.Example.{T1}",
    "parent @task.Example.{T1,T2}",
  );
  const overfullParentArray = phaseSource.replace(
    "parent @task.Example.{T1}",
    "parent [@task.Example.T1, @task.Example.T2]",
  );
  assert.deepEqual(
    validatePhaseTasks(overfullParent, phasePath).diagnostics.map(
      ({ code }) => code,
    ),
    validatePhaseTasks(overfullParentArray, phasePath).diagnostics.map(
      ({ code }) => code,
    ),
  );
  assert.ok(
    validatePhaseTasks(overfullParent, phasePath).diagnostics.some(
      ({ code }) => code === "TASK_PARENT_CARDINALITY",
    ),
  );

  const malformed = validatePhaseTasks(
    phaseSource.replace(
      "blocked_by @task.Example.{T1,T2}",
      "blocked_by @task.Example.{T1,}",
    ),
    phasePath,
  );
  assert.ok(
    malformed.diagnostics.some(({ code }) => code === "REFERENCE_ARRAY"),
  );
  assert.deepEqual(malformed.model.tasks[2]?.blockedBy, []);
});

test("phase formatter preserves task addresses in title prose", () => {
  const path = "workflow/tasks/Example/P1.task";
  const source = [
    "phase P1",
    "    title Example phase",
    "    tasks",
    "        T1",
    "            title Mentions @task.Example.T2 in prose",
    "            status open",
    "            priority high",
    "            blocked_by [@task.Example.T2]",
    "        T2",
    "            title Target",
    "            status open",
    "            priority medium",
    "",
  ].join("\n");

  const formatted = formatPhaseTasks(source, path);
  assert.match(formatted, /title\s+Mentions @task\.Example\.T2 in prose/);
  assert.match(formatted, /blocked_by\s+\[@T2\]/);
});

test("phase formatter shortens local members of cross-phase reference groups", () => {
  const path = "workflow/tasks/Example/P1.task";
  const source = [
    "phase P1",
    "    title First phase",
    "    tasks",
    "        T1",
    "            title Local task",
    "            status done",
    "            priority high",
    "        T3",
    "            title Depends across phases",
    "            status open",
    "            priority medium",
    "            blocked_by @task.Example.{T1,T2}",
    "",
  ].join("\n");

  const formatted = formatPhaseTasks(source, path);
  assert.match(formatted, /blocked_by\s+\[@T1, @task\.Example\.T2\]/);
  assert.equal(formatPhaseTasks(formatted, path), formatted);
});

test("paired Epic and phase fixtures format to their canonical four-space files", async () => {
  for (const name of ["epic.task", "P1.task", "P2.task", "P1A.task"]) {
    const path = `workflow/tasks/RebuildWorkflow/${name}`;
    const input = await readFile(
      fileURLToPath(
        new URL(
          `../../test/fixtures/workflow/input/tasks/RebuildWorkflow/${name}`,
          import.meta.url,
        ),
      ),
      "utf8",
    );
    const expected = await readFile(
      fileURLToPath(
        new URL(
          `../../test/fixtures/workflow/expected/tasks/RebuildWorkflow/${name}`,
          import.meta.url,
        ),
      ),
      "utf8",
    );
    const formatted =
      name === "epic.task"
        ? formatEpicTask(input, path)
        : formatPhaseTasks(input, path);

    assert.equal(formatted, expected, name);
    assert.equal(
      name === "epic.task"
        ? formatEpicTask(formatted, path)
        : formatPhaseTasks(formatted, path),
      expected,
      `${name} idempotence`,
    );
  }
});

test("Epic and phase formatters flatten root metadata and align nested task fields", async () => {
  const epicPath = "workflow/tasks/FormatLayout/epic.task";
  const phasePath = "workflow/tasks/FormatLayout/P1.task";
  const [epicInput, epicExpected, phaseInput, phaseExpected] =
    await Promise.all([
      readFile(
        fileURLToPath(
          new URL(
            "../../test/fixtures/workflow/input/tasks/FormatLayout/epic.task",
            import.meta.url,
          ),
        ),
        "utf8",
      ),
      readFile(
        fileURLToPath(
          new URL(
            "../../test/fixtures/workflow/expected/tasks/FormatLayout/epic.task",
            import.meta.url,
          ),
        ),
        "utf8",
      ),
      readFile(
        fileURLToPath(
          new URL(
            "../../test/fixtures/workflow/input/tasks/FormatLayout/P1.task",
            import.meta.url,
          ),
        ),
        "utf8",
      ),
      readFile(
        fileURLToPath(
          new URL(
            "../../test/fixtures/workflow/expected/tasks/FormatLayout/P1.task",
            import.meta.url,
          ),
        ),
        "utf8",
      ),
    ]);

  assert.equal(formatEpicTask(epicInput, epicPath), epicExpected);
  assert.equal(formatPhaseTasks(phaseInput, phasePath), phaseExpected);
  assert.equal(formatPhaseTasks(phaseExpected, phasePath), phaseExpected);
  assert.equal(
    parsePhaseTasks(phaseExpected, phasePath).model.tasks[0]?.description,
    "First authored line.\n\nThird authored line.",
  );
});

test("task validators enforce required fields, typed arrays, local parent scope, and tombstone reasons", () => {
  const valid = [
    "phase P1A",
    "    title Cleanup",
    "    tasks",
    "        T1",
    "            title Retain the stable task identity",
    "            status tombstone",
    "            priority medium",
    "            parent [@task.Other.T9, @task.RebuildWorkflow.T2]",
    "            blocked_by [@task.Other.T9]",
    "            derives_from [@plan.RebuildWorkflow, @plan.Other.D2]",
    "            satisfies [@plan.RebuildWorkflow.O1]",
    "            labels [cleanup, reviewed]",
    "            comment 2026-09-26T12:00:00Z",
    "                Removed after its references were migrated.",
    "            deletion_reason",
    "                Replaced by a smaller implementation task.",
    "",
  ].join("\n");
  const parsed = validatePhaseTasks(
    valid,
    "workflow/tasks/RebuildWorkflow/P1A.task",
  );
  assert.ok(
    parsed.diagnostics.some(({ code }) => code === "TASK_PARENT_CARDINALITY"),
  );
  assert.ok(parsed.diagnostics.some(({ code }) => code === "TASK_PARENT_EPIC"));
  assert.deepEqual(
    parsed.model.tasks[0]?.blockedBy.map(({ value }) => value),
    ["@task.Other.T9"],
  );
  assert.deepEqual(parsed.model.tasks[0]?.labels, ["cleanup", "reviewed"]);
  assert.equal(
    parsed.model.tasks[0]?.comments[0]?.timestamp,
    "2026-09-26T12:00:00Z",
  );
  assert.deepEqual(
    parsed.model.tasks[0]?.derivesFrom.map(({ value }) => value),
    ["@plan.RebuildWorkflow", "@plan.Other.D2"],
  );
  assert.deepEqual(
    parsed.model.tasks[0]?.satisfies.map(({ value }) => value),
    ["@plan.RebuildWorkflow.O1"],
  );

  const missingReason = valid.replace(
    "            deletion_reason\n                Replaced by a smaller implementation task.\n",
    "",
  );
  assert.ok(
    validatePhaseTasks(
      missingReason,
      "workflow/tasks/RebuildWorkflow/P1A.task",
    ).diagnostics.some(({ code }) => code === "TASK_TOMBSTONE_REASON"),
  );
  const invalidLabel = valid.replace(
    "labels [cleanup, reviewed]",
    "labels [not a-key, reviewed]",
  );
  assert.ok(
    validatePhaseTasks(
      invalidLabel,
      "workflow/tasks/RebuildWorkflow/P1A.task",
    ).diagnostics.some(({ code }) => code === "TASK_LABEL"),
  );
  const repeatedSingularLabels = valid.replace(
    "labels [cleanup, reviewed]",
    "label cleanup\n            label reviewed",
  );
  assert.ok(
    validatePhaseTasks(
      repeatedSingularLabels,
      "workflow/tasks/RebuildWorkflow/P1A.task",
    ).diagnostics.some(({ code }) => code === "DUPLICATE_TASK_FIELD"),
  );

  const oneLegacyLabel = [
    "phase P1A",
    "    title Cleanup",
    "    tasks",
    "        T1",
    "            title Keep one label",
    "            status open",
    "            priority medium",
    "            label cleanup",
    "",
  ].join("\n");
  const oneLegacyLabelAnalysis = analyzePhaseTasksArtifact(
    oneLegacyLabel,
    "workflow/tasks/RebuildWorkflow/P1A.task",
  );
  assert.ok(
    oneLegacyLabelAnalysis.sourceFields?.some(
      ({ owner, ownerId, name }) =>
        owner === "task" && ownerId === "T1" && name === "labels",
    ),
  );
  assert.ok(
    !oneLegacyLabelAnalysis.sourceFields?.some(
      ({ owner, ownerId, name }) =>
        owner === "task" && ownerId === "T1" && name === "label",
    ),
  );
  assert.match(
    formatPhaseTasks(oneLegacyLabel, "workflow/tasks/RebuildWorkflow/P1A.task"),
    /labels\s+\[cleanup\]/,
  );
});

test("artifact paths bind logical identities and plans require unique addressable objects", async () => {
  const planSource = await readFile(expectedPlanPath, "utf8");
  const phaseSource = await readFile(
    fileURLToPath(
      new URL(
        "../../test/fixtures/workflow/expected/tasks/RebuildWorkflow/P1.task",
        import.meta.url,
      ),
    ),
    "utf8",
  );
  const mismatchedPhase = parsePhaseTasks(
    phaseSource,
    "workflow/tasks/RebuildWorkflow/P2.task",
  );
  assert.ok(
    mismatchedPhase.diagnostics.some(
      ({ code }) => code === "PHASE_ID_PATH_MISMATCH",
    ),
  );

  const duplicateObject = planSource.replace(
    "    O2  The CLI answers readiness and progress questions from explicit relationships.",
    "    O1  The CLI answers readiness and progress questions from explicit relationships.",
  );
  assert.ok(
    parsePlan(duplicateObject, planRepoPath).diagnostics.some(
      ({ code }) => code === "DUPLICATE_PLAN_OBJECT_ID",
    ),
  );
});

test("tombstone fields, repeated labels, dated comments, and plan/task arrays project as typed values", async () => {
  const file = fileURLToPath(
    new URL(
      "../../test/fixtures/workflow/expected/tasks/RebuildWorkflow/P1A.task",
      import.meta.url,
    ),
  );
  const source = await readFile(file, "utf8");
  const analysis = analyzePhaseTasksArtifact(
    source,
    "workflow/tasks/RebuildWorkflow/P1A.task",
  );
  const result = parsePhaseTasks(
    source,
    "workflow/tasks/RebuildWorkflow/P1A.task",
  );
  const tombstone = result.model.tasks[0]!;

  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.model.id, "P1A");
  assert.equal(tombstone.id, "T3");
  assert.equal(tombstone.status, "tombstone");
  assert.equal(tombstone.priority, "low");
  assert.deepEqual(tombstone.parent, []);
  assert.deepEqual(
    tombstone.blockedBy.map(({ taskId }) => taskId),
    ["T1", "T99"],
  );
  assert.deepEqual(
    tombstone.derivesFrom.map(({ value }) => value),
    ["@plan.RebuildWorkflow", "@plan.Other.D2"],
  );
  assert.deepEqual(
    tombstone.satisfies.map(({ objectId }) => objectId),
    ["O2"],
  );
  assert.deepEqual(tombstone.labels, ["cleanup", "migration"]);
  assert.equal(tombstone.workType, "maintenance");
  assert.equal(tombstone.assignee, "arpit");
  assert.equal(tombstone.deferUntil, "2026-10-01");
  assert.equal(tombstone.comments[0]?.timestamp, "2026-09-26T12:00:00+05:30");
  assert.equal(
    tombstone.description,
    "Keep its logical address resolvable until incoming relationships disappear.\n\n" +
      "Cleanup can then purge the record.",
  );
  assert.equal(tombstone.deletedAt, "2026-09-26T12:05:00Z");
  assert.equal(tombstone.cleanupWhenUnreferenced, true);

  for (const [name, expected] of [
    [
      "description",
      "        description\n" +
        "            Keep its logical address resolvable until incoming relationships disappear.\n" +
        "\n" +
        "            Cleanup can then purge the record.",
    ],
    [
      "acceptance",
      "        acceptance\n" +
        "            The retained task satisfies blockers and is excluded from active-work progress.",
    ],
    [
      "comment",
      "        comment                   2026-09-26T12:00:00+05:30\n" +
        "            Cleanup was requested after migrating the incoming links.",
    ],
    [
      "deletion_reason",
      "        deletion_reason\n" +
        "            Replaced by the stable implementation task T1.",
    ],
  ] as const) {
    const fields = analysis.sourceFields?.filter(
      (field) =>
        field.owner === "task" && field.ownerId === "T3" && field.name === name,
    );
    assert.equal(fields?.length, 1, `${name} has one source field record`);
    assert.equal(
      source.slice(fields?.[0]?.span.start, fields?.[0]?.span.end),
      expected,
      `${name} source span includes its full block`,
    );
  }
});

async function fixtureFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = await Promise.all(
    entries.map(async (entry) => {
      const path = `${directory}/${entry.name}`;
      return entry.isDirectory()
        ? (await fixtureFiles(path)).map((file) => `${entry.name}/${file}`)
        : [entry.name];
    }),
  );
  return files.flat().sort();
}

test("workflow input fixtures have one expected counterpart at the same relative path", async () => {
  const input = fileURLToPath(
    new URL("../../test/fixtures/workflow/input", import.meta.url),
  );
  const expected = fileURLToPath(
    new URL("../../test/fixtures/workflow/expected", import.meta.url),
  );
  assert.deepEqual(await fixtureFiles(input), await fixtureFiles(expected));
});

test("Epic and task descriptions accept concise values and reject mixed inline and block content", async () => {
  const source = await readFile(
    fileURLToPath(
      new URL(
        "../../test/fixtures/workflow/expected/tasks/RebuildWorkflow/epic.task",
        import.meta.url,
      ),
    ),
    "utf8",
  );
  const multilineEpic = source.replace(
    "    The repository-native workflow for planning, task graphs, specs, and code.\n",
    "    First paragraph.\n\n    Second paragraph.\n",
  );
  const multilineEpicAnalysis = analyzeEpicArtifact(
    multilineEpic,
    "workflow/tasks/RebuildWorkflow/epic.task",
  );
  const descriptionFields = multilineEpicAnalysis.sourceFields?.filter(
    ({ owner, ownerId, name }) =>
      owner === "epic" &&
      ownerId === "RebuildWorkflow" &&
      name === "description",
  );
  assert.equal(descriptionFields?.length, 1);
  assert.equal(
    multilineEpic.slice(
      descriptionFields?.[0]?.span.start,
      descriptionFields?.[0]?.span.end,
    ),
    "description\n    First paragraph.\n\n    Second paragraph.",
  );
  const inline = source.replace(
    "description\n    The repository-native workflow for planning, task graphs, specs, and code.\n",
    "description A concise Epic description.\n",
  );
  const epicResult = validateEpicTask(
    inline,
    "workflow/tasks/RebuildWorkflow/epic.task",
  );
  assert.deepEqual(epicResult.diagnostics, []);
  assert.equal(epicResult.model.description, "A concise Epic description.");

  const mixedEpic = inline.replace(
    "description A concise Epic description.\n",
    "description A concise Epic description.\n    Extra multiline prose.\n",
  );
  assert.ok(
    validateEpicTask(
      mixedEpic,
      "workflow/tasks/RebuildWorkflow/epic.task",
    ).diagnostics.some(({ code }) => code === "EPIC_DESCRIPTION_BOTH"),
  );

  const phaseSource = await readFile(
    fileURLToPath(
      new URL(
        "../../test/fixtures/workflow/expected/tasks/RebuildWorkflow/P2.task",
        import.meta.url,
      ),
    ),
    "utf8",
  );
  const taskResult = parsePhaseTasks(
    phaseSource,
    "workflow/tasks/RebuildWorkflow/P2.task",
  );
  assert.deepEqual(taskResult.diagnostics, []);
  assert.equal(
    taskResult.model.tasks[0]?.description,
    "Map the command boundary for all artifact operations.",
  );

  const mixedTask = phaseSource.replace(
    "        description  Map the command boundary for all artifact operations.\n",
    "        description  concise value\n            Extra multiline prose.\n",
  );
  assert.ok(
    validatePhaseTasks(
      mixedTask,
      "workflow/tasks/RebuildWorkflow/P2.task",
    ).diagnostics.some(({ code }) => code === "TASK_DESCRIPTION_BOTH"),
  );
});

test("lowercase workflow fields and priorities format through paired fixtures", async () => {
  const path = "workflow/tasks/CanonicalWorkflow/epic.task";
  const input = await readFile(
    fileURLToPath(
      new URL(
        "../../test/fixtures/workflow/input/tasks/CanonicalWorkflow/epic.task",
        import.meta.url,
      ),
    ),
    "utf8",
  );
  const expected = await readFile(
    fileURLToPath(
      new URL(
        "../../test/fixtures/workflow/expected/tasks/CanonicalWorkflow/epic.task",
        import.meta.url,
      ),
    ),
    "utf8",
  );
  const epic = parseEpicTask(input, path);

  assert.deepEqual(epic.diagnostics, []);
  assert.deepEqual(formatEpicTask(input, path), expected);
  assert.deepEqual(epic.model.blockedBy, []);
  assert.deepEqual(
    epic.model.derivesFrom.map(({ value }) => value),
    ["@plan.RebuildWorkflow.O1"],
  );

  const phasePath = "workflow/tasks/CanonicalWorkflow/P1A.task";
  const phaseInput = await readFile(
    fileURLToPath(
      new URL(
        "../../test/fixtures/workflow/input/tasks/CanonicalWorkflow/P1A.task",
        import.meta.url,
      ),
    ),
    "utf8",
  );
  const phaseExpected = await readFile(
    fileURLToPath(
      new URL(
        "../../test/fixtures/workflow/expected/tasks/CanonicalWorkflow/P1A.task",
        import.meta.url,
      ),
    ),
    "utf8",
  );
  const phase = parsePhaseTasks(phaseInput, phasePath);

  assert.deepEqual(phase.diagnostics, []);
  assert.equal(phase.model.id, "P1A");
  assert.deepEqual(
    phase.model.tasks.map(({ priority }) => priority),
    ["low", "medium", "high", "max"],
  );
  assert.deepEqual(formatPhaseTasks(phaseInput, phasePath), phaseExpected);
});

test("workflow runtime rejects legacy field aliases and P0 through P4 priorities", () => {
  const legacyTaskFields = [
    ["PARENT", "[@T2]"],
    ["BLOCKED_BY", "[]"],
    ["DERIVES_FROM", "[@plan.RebuildWorkflow.D1]"],
    ["SATISFIES", "[@plan.RebuildWorkflow.O1]"],
    ["work-type", "implementation"],
    ["defer-until", "2026-09-27"],
    ["deleted-at", "2026-09-27T12:00:00Z"],
    ["deletion-reason", "Keep the old spelling invalid."],
    ["cleanup-when-unreferenced", "true"],
  ] as const;

  for (const [alias, value] of legacyTaskFields) {
    const source = [
      "phase P1A",
      "    title Legacy field rejection",
      "    tasks",
      "        T1",
      "            title Existing task",
      "            status open",
      "            priority high",
      `            ${alias} ${value}`,
      "",
    ].join("\n");
    assert.ok(
      parsePhaseTasks(
        source,
        "workflow/tasks/CanonicalWorkflow/P1A.task",
      ).diagnostics.some(({ code }) => code === "UNKNOWN_TASK_FIELD"),
      `accepted legacy task field ${alias}`,
    );
  }

  const legacyEpic = [
    "epic CanonicalWorkflow",
    "    title Legacy field rejection",
    "    status active",
    "    BLOCKED_BY []",
    "    DERIVES_FROM []",
    "",
  ].join("\n");
  assert.ok(
    parseEpicTask(
      legacyEpic,
      "workflow/tasks/CanonicalWorkflow/epic.task",
    ).diagnostics.some(({ code }) => code === "UNKNOWN_EPIC_FIELD"),
  );

  for (const priority of ["P0", "P1", "P2", "P3", "P4"]) {
    const source = [
      "phase P1A",
      "    title Legacy priority rejection",
      "    tasks",
      "        T1",
      "            title Existing task",
      "            status open",
      `            priority ${priority}`,
      "",
    ].join("\n");
    assert.ok(
      parsePhaseTasks(
        source,
        "workflow/tasks/CanonicalWorkflow/P1A.task",
      ).diagnostics.some(({ code }) => code === "TASK_PRIORITY"),
      `accepted legacy priority ${priority}`,
    );
  }
});
