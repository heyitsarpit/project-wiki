import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { Effect } from "effect";
import { CliConfig, Command } from "effect/unstable/cli";

import { executeWorkflowEditRequest } from "../workflow-edit-application.js";
import { makeWriteEditCommand } from "../workflow-cli/commands/write-edit.js";
import { workflow } from "../workflow-cli/context.js";

const planFixture = fileURLToPath(
  new URL(
    "../../test/fixtures/workflow/input/plans/RebuildWorkflow.plan",
    import.meta.url,
  ),
);

const epicSource =
  "epic RebuildWorkflow\n" +
  "    title Original Epic\n" +
  "    status active\n";

const phaseSource =
  "phase P1\n" +
  "    title Initial phase\n\n" +
  "    tasks\n" +
  "        T1\n" +
  "            title Initial task\n" +
  "            status open\n" +
  "            priority low\n";

test("write edit rejects multiple stdin fields and accepts stdin with a named file", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-edit-stdin-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const taskDirectory = join(root, "workflow", "tasks", "RebuildWorkflow");
  await mkdir(taskDirectory, { recursive: true });
  await writeFile(join(root, "workflow/spec.index"), "", "utf8");
  await writeFile(join(taskDirectory, "epic.task"), epicSource, "utf8");
  const taskPath = join(taskDirectory, "P1.task");
  await writeFile(taskPath, phaseSource, "utf8");
  const before = await readFile(taskPath);
  const acceptancePath = join(root, "acceptance.md");
  await writeFile(acceptancePath, "Named file acceptance.\n", "utf8");
  const runner = `
    import { Effect } from "effect";
    import { CliConfig, Command } from "effect/unstable/cli";
    import { executeWorkflowEditRequest } from ${JSON.stringify(new URL("../workflow-edit-application.js", import.meta.url).href)};
    import { makeWriteEditCommand } from ${JSON.stringify(new URL("../workflow-cli/commands/write-edit.js", import.meta.url).href)};
    import { workflow } from ${JSON.stringify(new URL("../workflow-cli/context.js", import.meta.url).href)};
    const state = { exitCode: 0 };
    const cli = workflow.pipe(
      Command.withHandler(() => Effect.void),
      Command.withSubcommands([makeWriteEditCommand(state, { execute: executeWorkflowEditRequest })]),
    );
    await Effect.runPromise(Command.runWith(cli, { version: "0.1.0", renderErrors: false })(process.argv.slice(1)).pipe(Effect.provide(CliConfig.layer({ builtIns: [] }))));
    process.exitCode = state.exitCode;
  `;
  const invoke = (acceptanceFile: string) =>
    spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        runner,
        "edit",
        "@task.RebuildWorkflow.T1",
        "--file",
        "description=-",
        "--file",
        `acceptance=${acceptanceFile}`,
        "--root",
        root,
        "--json",
      ],
      {
        input: "Stdin description.\n",
        encoding: "utf8",
        env: { ...process.env, XDG_STATE_HOME: join(root, "state") },
      },
    );

  const rejected = invoke("-");
  assert.equal(rejected.status, 2, rejected.stderr);
  assert.match(rejected.stderr, /stdin can be used by only one --file field\./);
  assert.deepEqual(await readFile(taskPath), before);

  const accepted = invoke(acceptancePath);
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal((JSON.parse(accepted.stdout) as { ok: boolean }).ok, true);
  const updated = await readFile(taskPath, "utf8");
  assert.match(updated, /description\n\s+Stdin description\./);
  assert.match(updated, /acceptance\n\s+Named file acceptance\./);
});

test("write edit reads multiline files and preserves ordered set values", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-edit-cli-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "workflow", "plans"), { recursive: true });
  await mkdir(join(root, "workflow", "tasks", "RebuildWorkflow"), {
    recursive: true,
  });
  await writeFile(join(root, "workflow/spec.index"), "", "utf8");
  const original = await readFile(planFixture, "utf8");
  const path = join(root, "workflow", "plans", "RebuildWorkflow.plan");
  await writeFile(path, original, "utf8");
  const epicPath = join(
    root,
    "workflow",
    "tasks",
    "RebuildWorkflow",
    "epic.task",
  );
  const taskPath = join(
    root,
    "workflow",
    "tasks",
    "RebuildWorkflow",
    "P1.task",
  );
  await writeFile(epicPath, epicSource, "utf8");
  await writeFile(taskPath, phaseSource, "utf8");
  const goalPath = join(root, "new-goal.md");
  await writeFile(goalPath, "First goal line.\n\nSecond goal line.\n", "utf8");
  const commentPath = join(root, "comment.md");
  await writeFile(
    commentPath,
    "First comment line.\nSecond comment line.\n",
    "utf8",
  );

  const state = { exitCode: 0 };
  const cli = workflow.pipe(
    Command.withHandler(() => Effect.void),
    Command.withSubcommands([
      makeWriteEditCommand(state, { execute: executeWorkflowEditRequest }),
    ]),
  );
  let stdout = "";
  const originalStdoutWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout +=
      typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    return true;
  }) as typeof process.stdout.write;
  try {
    const invoke = async (args: readonly string[]) => {
      const program = Command.runWith(cli, {
        version: "0.1.0",
        renderErrors: false,
      })(args).pipe(Effect.provide(CliConfig.layer({ builtIns: [] })));
      await Effect.runPromise(program as Effect.Effect<void, never>);
    };
    await invoke([
      "edit",
      "@plan.RebuildWorkflow",
      "--set",
      "title=Edited by CLI",
      "--file",
      `goal=${goalPath}`,
      "--root",
      root,
      "--json",
    ]);
    await invoke([
      "edit",
      "@epic.RebuildWorkflow",
      "--set",
      "derives_from=@plan.RebuildWorkflow.O1",
      "--set",
      "derives_from=@plan.RebuildWorkflow.O2",
      "--root",
      root,
      "--json",
    ]);
    await invoke([
      "edit",
      "@task.RebuildWorkflow.T1",
      "--set",
      "labels=first",
      "--set",
      "labels=second",
      "--set",
      "comment=2026-09-28T10:00:00Z",
      "--file",
      `comment=${commentPath}`,
      "--root",
      root,
      "--json",
    ]);
  } finally {
    process.stdout.write = originalStdoutWrite;
  }

  assert.equal(state.exitCode, 0);
  assert.deepEqual(
    stdout
      .trim()
      .split("\n")
      .map((line) => (JSON.parse(line) as { readonly ok: boolean }).ok),
    [true, true, true],
  );
  const updated = await readFile(path, "utf8");
  assert.match(updated, /title    Edited by CLI\n/);
  assert.match(
    updated,
    /goal\n          First goal line\.\n\n          Second goal line\.\n/,
  );
  assert.equal(
    updated.slice(updated.indexOf("      outcomes")),
    original.slice(original.indexOf("      outcomes")),
  );
  assert.match(
    await readFile(epicPath, "utf8"),
    /derives_from \[@plan\.RebuildWorkflow\.O1, @plan\.RebuildWorkflow\.O2\]\n/,
  );
  const updatedTask = await readFile(taskPath, "utf8");
  assert.match(updatedTask, /labels \[first, second\]\n/);
  assert.match(
    updatedTask,
    /comment 2026-09-28T10:00:00Z\n                First comment line\.\n                Second comment line\.\n/,
  );
});
