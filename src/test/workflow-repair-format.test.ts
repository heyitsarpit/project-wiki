import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  formatWorkflowRepository,
  WorkflowFormatError,
} from "../workflow-cli/repair-format.js";
import { formatSpec } from "../formatter.js";

function fixture(path: string): string {
  return fileURLToPath(new URL(`../../test/fixtures/${path}`, import.meta.url));
}

test("format writes through the checked repository mutation lifecycle", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-format-lifecycle-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const source = await readFile(fixture("input/actor-lifecycle.spec"), "utf8");
  const target = join(root, "specs/Actor.spec");
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, source, "utf8");

  const stages: string[] = [];
  const result = await formatWorkflowRepository(root, {
    path: "specs/Actor.spec",
    write: true,
    mutationObserver: { onStage: (stage) => stages.push(stage) },
  });

  assert.deepEqual(result.files, ["specs/Actor.spec"]);
  assert.equal(result.written, true);
  assert.deepEqual(stages, [
    "lock-acquired",
    "snapshot-captured",
    "checked-admitted",
    "proposal-built",
    "validated",
    "transaction-applied",
    "postcondition-verified",
  ]);
});

test("format refuses a workflow/spec.index change after checked admission", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-format-index-race-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const source = await readFile(fixture("input/actor-lifecycle.spec"), "utf8");
  const target = join(root, "specs/Actor.spec");
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, source, "utf8");

  let injected = false;
  const format = formatWorkflowRepository(root, {
    path: "specs/Actor.spec",
    write: true,
    assertReadSnapshot: async () => {
      if (injected) return;
      injected = true;
      await writeFile(
        join(root, "workflow/spec.index"),
        "specs/External.spec\n",
      );
    },
  });

  await assert.rejects(
    format,
    /File changed after preflight: workflow\/spec\.index/,
  );
  assert.equal(injected, true);
  assert.equal(await readFile(target, "utf8"), source);
  assert.equal(
    await readFile(join(root, "workflow/spec.index"), "utf8"),
    "specs/External.spec\n",
  );
});

test("format repair surfaces injected backup cleanup warnings and retains the backup", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-format-cleanup-warning-"),
  );
  const stateHome = await mkdtemp(
    join(tmpdir(), "workflow-format-cleanup-warning-state-"),
  );
  const previousStateHome = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = stateHome;
  t.after(async () => {
    if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previousStateHome;
    await rm(stateHome, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  });

  const source = await readFile(fixture("input/actor-lifecycle.spec"), "utf8");
  const targetDirectory = join(root, "specs");
  await mkdir(targetDirectory);
  await writeFile(join(targetDirectory, "Actor.spec"), source, "utf8");

  const options = {
    path: "specs/Actor.spec",
    write: true,
    transactionOptions: {
      removeBackup: async () => {
        throw new Error("injected backup cleanup failure");
      },
    },
  } satisfies Parameters<typeof formatWorkflowRepository>[1];
  const result = await formatWorkflowRepository(root, options);

  assert.equal(result.written, true);
  assert.equal(result.cleanupWarnings.length, 1);
  assert.match(
    result.cleanupWarnings[0]!,
    /Committed specs\/Actor\.spec, but could not remove backup/,
  );
  assert.notEqual(
    await readFile(join(targetDirectory, "Actor.spec"), "utf8"),
    source,
  );

  const backup = (await readdir(targetDirectory)).find((name) =>
    name.endsWith(".bak"),
  );
  assert.ok(
    backup,
    "the committed update's backup remains visible for recovery",
  );
  assert.equal(await readFile(join(targetDirectory, backup), "utf8"), source);
});

test("format repair analyzes each artifact once while preserving fenced Markdown", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-format-codec-counts-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const spec = await readFile(fixture("input/actor-lifecycle.spec"), "utf8");
  const files: Readonly<Record<string, string>> = {
    "specs/Actor.spec": spec,
    "specs/Actor.md": `# Context\n\n\`\`\`spec\n${spec.trimEnd()}\n\`\`\`\n\nKeep this prose.\n`,
    "workflow/plans/Roadmap.plan":
      "plan Roadmap\n    title Roadmap\n    goal\n        Rebuild workflow\n",
    "workflow/tasks/Build/epic.task":
      "epic Build\n    title Build\n    status active\n",
    "workflow/tasks/Build/P1.task":
      "phase P1\n    title Foundation\n    tasks\n",
  };
  for (const [path, source] of Object.entries(files)) {
    const target = join(root, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, source, "utf8");
  }

  const layoutParses = new Map<string, number>();
  const schemaDecodes = new Map<string, number>();
  const formatCalls = new Map<string, number>();
  const result = await formatWorkflowRepository(root, {
    write: false,
    workflowArtifactCodecObserver: {
      onLayoutParse: (kind) =>
        layoutParses.set(kind, (layoutParses.get(kind) ?? 0) + 1),
      onSchemaDecode: (kind) =>
        schemaDecodes.set(kind, (schemaDecodes.get(kind) ?? 0) + 1),
      onFormat: (kind) =>
        formatCalls.set(kind, (formatCalls.get(kind) ?? 0) + 1),
    },
  });

  const expected = new Map([
    ["spec", 2],
    ["plan", 1],
    ["epic", 1],
    ["phase-tasks", 1],
  ]);
  assert.deepEqual(layoutParses, expected);
  assert.deepEqual(schemaDecodes, expected);
  assert.deepEqual(formatCalls, expected);

  const targetedLayoutParses = new Map<string, number>();
  const targetedSchemaDecodes = new Map<string, number>();
  await formatWorkflowRepository(root, {
    path: "specs/Actor.spec",
    write: false,
    workflowArtifactCodecObserver: {
      onLayoutParse: (kind) =>
        targetedLayoutParses.set(
          kind,
          (targetedLayoutParses.get(kind) ?? 0) + 1,
        ),
      onSchemaDecode: (kind) =>
        targetedSchemaDecodes.set(
          kind,
          (targetedSchemaDecodes.get(kind) ?? 0) + 1,
        ),
    },
  });

  assert.deepEqual(targetedLayoutParses, expected);
  assert.deepEqual(targetedSchemaDecodes, expected);
  assert.equal(result.written, false);
  assert.equal(
    await readFile(join(root, "specs/Actor.md"), "utf8"),
    files["specs/Actor.md"],
    "preview keeps authored Markdown bytes intact",
  );
});

test("format repair diagnostics retain Spec and workflow source offsets", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-format-source-spans-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const validSpec = await readFile(
    fixture("input/actor-lifecycle.spec"),
    "utf8",
  );
  const specLine = "unexpectedRoot retained source range";
  const specSource = `${validSpec}${validSpec.endsWith("\n") ? "" : "\n"}${specLine}\n`;
  const phaseLine = "            UNKNOWN retained workflow range";
  const phaseSource = [
    "phase P1",
    "    title Foundation",
    "    tasks",
    "        T1",
    "            title Broken admission",
    "            status open",
    "            priority high",
    phaseLine,
    "",
  ].join("\n");
  for (const [path, source] of [
    ["specs/Actor.spec", specSource],
    ["workflow/tasks/Build/P1.task", phaseSource],
  ] as const) {
    const target = join(root, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, source, "utf8");
  }

  const error = await formatWorkflowRepository(root, { write: false }).then(
    () => undefined,
    (failure: unknown) => failure,
  );
  assert.ok(error instanceof Error);
  const diagnostics = Reflect.get(error, "diagnostics");
  assert.ok(Array.isArray(diagnostics));

  for (const expected of [
    {
      path: "specs/Actor.spec",
      source: specSource,
      line: specLine,
      code: "UNKNOWN_TOP_LEVEL",
    },
    {
      path: "workflow/tasks/Build/P1.task",
      source: phaseSource,
      line: phaseLine,
      code: "UNKNOWN_TASK_FIELD",
    },
  ]) {
    const diagnostic: unknown = diagnostics.find((item: unknown) => {
      if (typeof item !== "object" || item === null) return false;
      return (
        Reflect.get(item, "filePath") === expected.path &&
        Reflect.get(item, "code") === expected.code
      );
    });
    assert.ok(
      typeof diagnostic === "object" && diagnostic !== null,
      JSON.stringify(diagnostics),
    );
    const start = expected.source.indexOf(expected.line);
    assert.equal(Reflect.get(diagnostic, "filePath"), expected.path);
    assert.equal(
      Reflect.get(diagnostic, "line"),
      expected.source.slice(0, start).split("\n").length,
    );
    assert.equal(Reflect.get(diagnostic, "start"), start);
    assert.equal(Reflect.get(diagnostic, "end"), start + expected.line.length);
    assert.equal(
      expected.source.slice(
        Reflect.get(diagnostic, "start") as number,
        Reflect.get(diagnostic, "end") as number,
      ),
      expected.line,
    );
  }
});

test("targeted format preserves diagnostics from unselected artifacts", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-format-target-diagnostics-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  const validSpec = await readFile(
    fixture("input/actor-lifecycle.spec"),
    "utf8",
  );
  const files: Readonly<Record<string, string>> = {
    "specs/Target.spec": validSpec,
    "specs/Unselected.spec": `${validSpec.trimEnd()}\nunexpectedRoot retained diagnostic\n`,
    "workflow/tasks/Build/P1.task": [
      "phase P1",
      "    title Foundation",
      "    tasks",
      "        T1",
      "            title Broken admission",
      "            status open",
      "            priority high",
      "            UNKNOWN retained workflow diagnostic",
      "",
    ].join("\n"),
  };
  for (const [path, source] of Object.entries(files)) {
    const target = join(root, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, source, "utf8");
  }

  const diagnosticsFor = async (
    options: Parameters<typeof formatWorkflowRepository>[1],
  ) => {
    const error = await formatWorkflowRepository(root, options).then(
      () => undefined,
      (failure: unknown) => failure,
    );
    assert.ok(error instanceof WorkflowFormatError);
    return error.diagnostics;
  };
  const full = await diagnosticsFor({ write: false });
  const targeted = await diagnosticsFor({
    path: "specs/Target.spec",
    write: false,
  });

  assert.deepEqual(targeted, full);
  assert.ok(
    targeted.some(({ filePath }) => filePath === "specs/Unselected.spec"),
  );
  assert.ok(
    targeted.some(
      ({ filePath }) => filePath === "workflow/tasks/Build/P1.task",
    ),
  );
});

test("targeted format writes only the selected artifact", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-format-target-write-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const validSpec = await readFile(
    fixture("input/actor-lifecycle.spec"),
    "utf8",
  );
  const selectedSpec = `${validSpec.trimEnd()}\n\n`;
  const unselectedPhase = [
    "phase P1",
    "    title Foundation",
    "    tasks",
    "        T1",
    "            title Foundation task",
    "            status open",
    "            priority high",
    "",
  ].join("\n");
  const selectedPath = join(root, "specs/Target.spec");
  const unselectedPath = join(root, "workflow/tasks/Build/P1.task");
  await mkdir(dirname(selectedPath), { recursive: true });
  await mkdir(dirname(unselectedPath), { recursive: true });
  await writeFile(selectedPath, selectedSpec, "utf8");
  await writeFile(unselectedPath, unselectedPhase, "utf8");

  const formatCalls: string[] = [];
  const layoutParses: string[] = [];
  const schemaDecodes: string[] = [];
  const result = await formatWorkflowRepository(root, {
    path: "specs/Target.spec",
    write: true,
    workflowArtifactCodecObserver: {
      onLayoutParse: (kind) => layoutParses.push(kind),
      onSchemaDecode: (kind) => schemaDecodes.push(kind),
      onFormat: (kind) => formatCalls.push(kind),
    },
  });

  assert.deepEqual(result.files, ["specs/Target.spec"]);
  assert.equal(result.written, true);
  assert.deepEqual(formatCalls, ["spec"]);
  assert.deepEqual(layoutParses, ["spec"]);
  assert.deepEqual(schemaDecodes, ["spec"]);
  assert.equal(await readFile(selectedPath, "utf8"), formatSpec(selectedSpec));
  assert.equal(await readFile(unselectedPath, "utf8"), unselectedPhase);
});

test("targeted format write reuses unselected workflow diagnostics with spans", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-format-target-write-diagnostic-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  const validSpec = await readFile(
    fixture("input/actor-lifecycle.spec"),
    "utf8",
  );
  const selectedSpec = `${validSpec.trimEnd()}\n\n`;
  const phaseLine = "            UNKNOWN retained workflow diagnostic";
  const phaseSource = [
    "phase P1",
    "    title Foundation",
    "    tasks",
    "        T1",
    "            title Broken admission",
    "            status open",
    "            priority high",
    phaseLine,
    "",
  ].join("\n");
  const selectedPath = join(root, "specs/Target.spec");
  const phasePath = join(root, "workflow/tasks/Build/P1.task");
  await mkdir(dirname(selectedPath), { recursive: true });
  await mkdir(dirname(phasePath), { recursive: true });
  await writeFile(selectedPath, selectedSpec, "utf8");
  await writeFile(phasePath, phaseSource, "utf8");

  const layoutParses: string[] = [];
  const schemaDecodes: string[] = [];
  const failure = await formatWorkflowRepository(root, {
    path: "specs/Target.spec",
    write: true,
    workflowArtifactCodecObserver: {
      onLayoutParse: (kind) => layoutParses.push(kind),
      onSchemaDecode: (kind) => schemaDecodes.push(kind),
    },
  }).then(
    () => undefined,
    (error: unknown) => error,
  );

  assert.ok(failure instanceof WorkflowFormatError);
  const start = phaseSource.indexOf(phaseLine);
  assert.deepEqual(failure.diagnostics, [
    {
      code: "UNKNOWN_TASK_FIELD",
      filePath: "workflow/tasks/Build/P1.task",
      line: 8,
      message: "Unrecognized task field: UNKNOWN.",
      start,
      end: start + phaseLine.length,
    },
  ]);
  assert.deepEqual(layoutParses, ["spec"]);
  assert.deepEqual(schemaDecodes, ["spec"]);
  assert.equal(await readFile(selectedPath, "utf8"), selectedSpec);
  assert.equal(await readFile(phasePath, "utf8"), phaseSource);
});

test("targeted format keeps transaction source rechecks for unselected files", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-format-source-race-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const source = await readFile(fixture("input/actor-lifecycle.spec"), "utf8");
  const selectedSource = `${source.trimEnd()}\n\n`;
  const phaseSource = [
    "phase P1",
    "    title Foundation",
    "    tasks",
    "        T1",
    "            title Foundation task",
    "            status open",
    "            priority high",
    "",
  ].join("\n");
  const changedPhase = `${phaseSource}    # changed after admission\n`;
  const selectedPath = join(root, "specs/Target.spec");
  const phasePath = join(root, "workflow/tasks/Build/P1.task");
  await mkdir(dirname(selectedPath), { recursive: true });
  await mkdir(dirname(phasePath), { recursive: true });
  await writeFile(selectedPath, selectedSource, "utf8");
  await writeFile(phasePath, phaseSource, "utf8");

  let injected = false;
  const format = formatWorkflowRepository(root, {
    path: "specs/Target.spec",
    write: true,
    assertReadSnapshot: async () => {
      if (injected) return;
      injected = true;
      await writeFile(phasePath, changedPhase, "utf8");
    },
  });

  await assert.rejects(
    format,
    /Repository source changed after preflight: workflow\/tasks\/Build\/P1\.task/,
  );
  assert.equal(injected, true);
  assert.equal(await readFile(selectedPath, "utf8"), selectedSource);
  assert.equal(await readFile(phasePath, "utf8"), changedPhase);
});

test("targeted format keeps exact diagnostics while rendering the selected Spec", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-format-target-phase-diagnostic-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  const validSpec = await readFile(
    fixture("input/actor-lifecycle.spec"),
    "utf8",
  );
  const selectedSpec = `${validSpec.trimEnd()}\n\n`;
  const phaseLine = "            UNKNOWN retained workflow diagnostic";
  const phaseSource = [
    "phase P1",
    "    title Foundation",
    "    tasks",
    "        T1",
    "            title Broken admission",
    "            status open",
    "            priority high",
    phaseLine,
    "",
  ].join("\n");
  for (const [path, source] of [
    ["specs/Target.spec", selectedSpec],
    ["workflow/tasks/Build/P1.task", phaseSource],
  ] as const) {
    const target = join(root, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, source, "utf8");
  }

  let selectedSpecRenderCount = 0;
  const error = await formatWorkflowRepository(root, {
    path: "specs/Target.spec",
    write: false,
    workflowArtifactCodecObserver: {
      onFormat: (kind) => {
        if (kind === "spec") selectedSpecRenderCount += 1;
      },
    },
  }).then(
    () => undefined,
    (failure: unknown) => failure,
  );

  assert.ok(error instanceof WorkflowFormatError);
  assert.equal(selectedSpecRenderCount, 1);
  const start = phaseSource.indexOf(phaseLine);
  assert.deepEqual(error.diagnostics, [
    {
      code: "UNKNOWN_TASK_FIELD",
      filePath: "workflow/tasks/Build/P1.task",
      line: 8,
      message: "Unrecognized task field: UNKNOWN.",
      start,
      end: start + phaseLine.length,
    },
  ]);
});
