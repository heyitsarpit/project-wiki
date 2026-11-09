import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { Effect, Option, Schema } from "effect";
import { Argument, Command, Flag } from "effect/unstable/cli";

import type {
  WorkflowEditRequest,
  WorkflowEditResult,
  WorkflowEditService,
} from "../../workflow-edit-application.js";
import {
  usageError,
  versionOrHelp,
  workflow,
  writeHelpResult,
  writeWorkflowResult,
} from "../context.js";
import type { CliExecutionState, WorkflowOptions } from "../context.js";

export const writeEditUsage =
  "Usage: workflow edit <@plan.ID|@epic.ID|@phase.EPIC.P1|@task.EPIC.T1|@spec.ID> [--set field=value] [--file field=path|-]\n";

interface EditArguments {
  readonly target: string;
  readonly set: readonly string[];
  readonly file: readonly string[];
}

interface ParsedEntries {
  readonly values: ReadonlyMap<string, readonly string[]>;
  readonly errors: readonly string[];
}

type EditTarget =
  | { readonly kind: "plan"; readonly id: string }
  | { readonly kind: "epic"; readonly id: string }
  | {
      readonly kind: "phase";
      readonly epicId: string;
      readonly phaseId: string;
    }
  | { readonly kind: "task"; readonly epicId: string; readonly taskId: string }
  | { readonly kind: "spec"; readonly id: string };

const taskStatusSchema = Schema.Literals([
  "draft",
  "open",
  "in_progress",
  "review",
  "done",
  "tombstone",
]);
const taskPrioritySchema = Schema.Literals(["low", "medium", "high", "max"]);
const cleanupWhenUnreferencedSchema = Schema.Literals(["", "true", "false"]);

const identifier = "([A-Za-z][A-Za-z0-9_-]*)";
const phaseKey = "(P\\d+(?:[A-Za-z]\\d*)*)";
const taskKey = "(T\\d+(?:[A-Za-z]\\d*)*)";

const arrayFields: Readonly<Record<EditTarget["kind"], ReadonlySet<string>>> = {
  plan: new Set(),
  epic: new Set(["blocked_by", "derives_from"]),
  phase: new Set(),
  task: new Set(["labels"]),
  spec: new Set(["derives_from"]),
};

const allowedSetFields: Readonly<
  Record<EditTarget["kind"], ReadonlySet<string>>
> = {
  plan: new Set(["title", "status", "goal"]),
  epic: new Set([
    "title",
    "status",
    "description",
    "blocked_by",
    "derives_from",
    "skill",
    "run",
    "instructions",
    "cadence",
    "stops",
    "note",
  ]),
  phase: new Set(["title", "description", "comment"]),
  task: new Set([
    "title",
    "status",
    "priority",
    "assignee",
    "labels",
    "defer_until",
    "description",
    "acceptance",
    "comment",
    "deleted_at",
    "deletion_reason",
    "cleanup_when_unreferenced",
  ]),
  spec: new Set([
    "status",
    "basis",
    "location",
    "realized_by",
    "derives_from",
    "provides",
  ]),
};

const allowedFileFields: Readonly<
  Record<EditTarget["kind"], ReadonlySet<string>>
> = {
  plan: new Set(["goal"]),
  epic: new Set([
    "description",
    "run",
    "instructions",
    "cadence",
    "stops",
    "note",
  ]),
  phase: new Set(["description", "comment"]),
  task: new Set(["description", "acceptance", "comment", "deletion_reason"]),
  spec: new Set(),
};

function parseTarget(value: string): EditTarget | undefined {
  const plan = new RegExp(`^@plan\\.${identifier}$`).exec(value);
  if (plan) return { kind: "plan", id: plan[1]! };
  const epic = new RegExp(`^@epic\\.${identifier}$`).exec(value);
  if (epic) return { kind: "epic", id: epic[1]! };
  const phase = new RegExp(`^@phase\\.${identifier}\\.${phaseKey}$`).exec(
    value,
  );
  if (phase) return { kind: "phase", epicId: phase[1]!, phaseId: phase[2]! };
  const task = new RegExp(`^@task\\.${identifier}\\.${taskKey}$`).exec(value);
  if (task) return { kind: "task", epicId: task[1]!, taskId: task[2]! };
  const spec = new RegExp(`^@spec\\.${identifier}$`).exec(value);
  if (spec) return { kind: "spec", id: spec[1]! };
  return undefined;
}

function parseEntries(values: readonly string[], flag: string): ParsedEntries {
  const entries = new Map<string, string[]>();
  const errors: string[] = [];
  for (const value of values) {
    const separator = value.indexOf("=");
    if (separator <= 0) {
      errors.push(`--${flag} must use field=value.`);
      continue;
    }
    const field = value.slice(0, separator);
    const valuesForField = entries.get(field) ?? [];
    valuesForField.push(value.slice(separator + 1));
    entries.set(field, valuesForField);
  }
  return { values: entries, errors };
}

function validateFields(
  target: EditTarget,
  setters: ParsedEntries,
  files: ParsedEntries,
): string | undefined {
  const kind = target.kind;
  if (setters.errors.length || files.errors.length)
    return [...setters.errors, ...files.errors][0];
  for (const field of setters.values.keys()) {
    if (!allowedSetFields[kind].has(field))
      return `Field ${field} is not supported for ${kind} edits.`;
    if (
      (setters.values.get(field)?.length ?? 0) > 1 &&
      !arrayFields[kind].has(field)
    ) {
      return `--set ${field} may be provided only once.`;
    }
  }
  for (const [field, values] of files.values) {
    if (!allowedFileFields[kind].has(field))
      return `File field ${field} is not supported for ${kind} edits.`;
    if (values.length > 1) return `--file ${field} may be provided only once.`;
    if (
      setters.values.has(field) &&
      !((kind === "task" || kind === "phase") && field === "comment") &&
      !(kind === "epic" && field === "note")
    )
      return `${field} cannot be provided with both --set and --file.`;
  }
  if (
    [...files.values.values()].filter((values) => values[0] === "-").length > 1
  )
    return "stdin can be used by only one --file field.";
  if (kind === "task" || kind === "phase") {
    const hasCommentTimestamp = setters.values.has("comment");
    const hasCommentText = files.values.has("comment");
    if (hasCommentTimestamp !== hasCommentText)
      return "comment requires both --set comment=<timestamp> and --file comment=<path|->.";
  }
  if (kind === "epic") {
    const hasNoteTimestamp = setters.values.has("note");
    const hasNoteText = files.values.has("note");
    if (hasNoteTimestamp !== hasNoteText)
      return "note requires both --set note=<timestamp> and --file note=<path|->.";
  }
  if (setters.values.size === 0 && files.values.size === 0)
    return "Provide at least one field to edit.";
  return undefined;
}

function valuesFor(entries: ParsedEntries, name: string): readonly string[] {
  return entries.values.get(name) ?? [];
}

function firstValue(entries: ParsedEntries, name: string): string | undefined {
  return valuesFor(entries, name)[0];
}

function clearableValue(value: string | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  return value === "" ? null : value;
}

function readFileValue(path: string): Promise<string> {
  return path === "-"
    ? Promise.resolve(readFileSync(0, "utf8"))
    : readFile(resolve(path), "utf8");
}

async function makeRequest(
  target: EditTarget,
  setters: ParsedEntries,
  files: ParsedEntries,
  root: string,
): Promise<WorkflowEditRequest> {
  switch (target.kind) {
    case "plan": {
      const goalFile = firstValue(files, "goal");
      return {
        version: 1,
        op: "write.edit.plan",
        root,
        input: {
          planId: target.id,
          fields: {
            ...(firstValue(setters, "title") === undefined
              ? {}
              : { title: firstValue(setters, "title")! }),
            ...(firstValue(setters, "status") === undefined
              ? {}
              : { status: firstValue(setters, "status")! }),
            ...(goalFile === undefined
              ? firstValue(setters, "goal") === undefined
                ? {}
                : { goal: firstValue(setters, "goal")! }
              : { goal: await readFileValue(goalFile) }),
          },
        },
      };
    }
    case "epic": {
      const descriptionFile = firstValue(files, "description");
      const blockedBy = valuesFor(setters, "blocked_by");
      const derivesFrom = valuesFor(setters, "derives_from");
      const loopTexts: Partial<
        Record<"run" | "instructions" | "cadence" | "stops", string>
      > = {};
      for (const name of ["run", "instructions", "cadence", "stops"] as const) {
        const file = firstValue(files, name);
        const value =
          file === undefined
            ? firstValue(setters, name)
            : await readFileValue(file);
        if (value !== undefined) loopTexts[name] = value;
      }
      return {
        version: 1,
        op: "write.edit.epic",
        root,
        input: {
          epicId: target.id,
          fields: {
            ...(firstValue(setters, "title") === undefined
              ? {}
              : { title: firstValue(setters, "title")! }),
            ...(firstValue(setters, "status") === undefined
              ? {}
              : { status: firstValue(setters, "status")! }),
            ...(descriptionFile === undefined
              ? firstValue(setters, "description") === undefined
                ? {}
                : { description: firstValue(setters, "description")! }
              : { description: await readFileValue(descriptionFile) }),
            ...(setters.values.has("blocked_by")
              ? { blocked_by: blockedBy }
              : {}),
            ...(setters.values.has("derives_from")
              ? { derives_from: derivesFrom }
              : {}),
            ...(firstValue(setters, "skill") === undefined
              ? {}
              : { skill: firstValue(setters, "skill")! }),
            ...loopTexts,
            ...(setters.values.has("note")
              ? {
                  note: {
                    timestamp: firstValue(setters, "note")!,
                    text: await readFileValue(firstValue(files, "note")!),
                  },
                }
              : {}),
          },
        },
      };
    }
    case "phase":
      return {
        version: 1,
        op: "write.edit.phase",
        root,
        input: {
          epicId: target.epicId,
          phaseId: target.phaseId,
          fields: {
            ...(firstValue(setters, "title") === undefined
              ? {}
              : { title: firstValue(setters, "title")! }),
            ...(firstValue(files, "description") !== undefined
              ? {
                  description: await readFileValue(
                    firstValue(files, "description")!,
                  ),
                }
              : firstValue(setters, "description") === undefined
                ? {}
                : { description: firstValue(setters, "description")! }),
            ...(setters.values.has("comment")
              ? {
                  comment: {
                    timestamp: firstValue(setters, "comment")!,
                    text: await readFileValue(firstValue(files, "comment")!),
                  },
                }
              : {}),
          },
        },
      };
    case "task": {
      const fields: Extract<
        WorkflowEditRequest,
        { readonly op: "write.edit.task" }
      >["input"]["fields"] = {
        ...(firstValue(setters, "title") === undefined
          ? {}
          : { title: firstValue(setters, "title")! }),
        ...(firstValue(setters, "status") === undefined
          ? {}
          : {
              status: Schema.decodeUnknownSync(taskStatusSchema)(
                firstValue(setters, "status")!,
              ),
            }),
        ...(firstValue(setters, "priority") === undefined
          ? {}
          : {
              priority: Schema.decodeUnknownSync(taskPrioritySchema)(
                firstValue(setters, "priority")!,
              ),
            }),
        ...(firstValue(setters, "assignee") === undefined
          ? {}
          : { assignee: clearableValue(firstValue(setters, "assignee"))! }),
        ...(setters.values.has("labels")
          ? { labels: valuesFor(setters, "labels") }
          : {}),
        ...(firstValue(setters, "defer_until") === undefined
          ? {}
          : {
              defer_until: clearableValue(firstValue(setters, "defer_until"))!,
            }),
        ...(firstValue(setters, "description") === undefined &&
        !files.values.has("description")
          ? {}
          : {
              description: clearableValue(
                firstValue(setters, "description") ??
                  (await readFileValue(firstValue(files, "description")!)),
              )!,
            }),
        ...(firstValue(setters, "acceptance") === undefined &&
        !files.values.has("acceptance")
          ? {}
          : {
              acceptance: clearableValue(
                firstValue(setters, "acceptance") ??
                  (await readFileValue(firstValue(files, "acceptance")!)),
              )!,
            }),
        ...(setters.values.has("comment")
          ? {
              comment: {
                timestamp: firstValue(setters, "comment")!,
                text: await readFileValue(firstValue(files, "comment")!),
              },
            }
          : {}),
        ...(firstValue(setters, "deleted_at") === undefined
          ? {}
          : { deleted_at: clearableValue(firstValue(setters, "deleted_at"))! }),
        ...(firstValue(setters, "deletion_reason") === undefined &&
        !files.values.has("deletion_reason")
          ? {}
          : {
              deletion_reason: clearableValue(
                firstValue(setters, "deletion_reason") ??
                  (await readFileValue(firstValue(files, "deletion_reason")!)),
              )!,
            }),
        ...(firstValue(setters, "cleanup_when_unreferenced") === undefined
          ? {}
          : {
              cleanup_when_unreferenced:
                firstValue(setters, "cleanup_when_unreferenced") === ""
                  ? null
                  : parseBoolean(
                      firstValue(setters, "cleanup_when_unreferenced")!,
                    ),
            }),
      };
      return {
        version: 1,
        op: "write.edit.task",
        root,
        input: { epicId: target.epicId, taskId: target.taskId, fields },
      };
    }
    case "spec":
      return {
        version: 1,
        op: "write.edit.spec",
        root,
        input: {
          specId: target.id,
          fields: {
            ...(firstValue(setters, "status") === undefined
              ? {}
              : { status: firstValue(setters, "status")! }),
            ...(firstValue(setters, "basis") === undefined
              ? {}
              : { basis: firstValue(setters, "basis")! }),
            ...(firstValue(setters, "location") === undefined
              ? {}
              : { location: firstValue(setters, "location")! }),
            ...(firstValue(setters, "realized_by") === undefined
              ? {}
              : { realized_by: firstValue(setters, "realized_by")! }),
            ...(setters.values.has("derives_from")
              ? { derives_from: valuesFor(setters, "derives_from") }
              : {}),
            ...(firstValue(setters, "provides") === undefined
              ? {}
              : { provides: firstValue(setters, "provides")! }),
          },
        },
      };
  }
}

function parseBoolean(value: string): boolean {
  return value === "true";
}

function editHelp(options: WorkflowOptions, state: CliExecutionState): void {
  state.exitCode = writeHelpResult(
    {
      ok: true,
      command: "edit help",
      usage: writeEditUsage.trimEnd().slice("Usage: ".length),
    },
    options,
    writeEditUsage,
  );
}

function validateTaskValues(
  target: EditTarget,
  setters: ParsedEntries,
): string | undefined {
  if (target.kind !== "task") return undefined;
  const status = firstValue(setters, "status");
  if (status !== undefined && !Schema.is(taskStatusSchema)(status)) {
    return "status must be draft, open, in_progress, review, done, or tombstone.";
  }
  const priority = firstValue(setters, "priority");
  if (priority !== undefined && !Schema.is(taskPrioritySchema)(priority))
    return "priority must be low, medium, high, or max.";
  const cleanup = firstValue(setters, "cleanup_when_unreferenced");
  if (
    cleanup !== undefined &&
    !Schema.is(cleanupWhenUnreferencedSchema)(cleanup)
  )
    return "cleanup_when_unreferenced must be true or false.";
  return undefined;
}

type WorkflowEditError = Extract<
  WorkflowEditResult,
  { readonly ok: false }
>["error"];

function renderFailure(error: WorkflowEditError): string {
  const diagnostics = error.diagnostics ?? [];
  return diagnostics.length
    ? `${error.message}\n${diagnostics
        .map(
          ({ filePath, line, code, message }) =>
            `${filePath}:${line}: ${code}: ${message}`,
        )
        .join("\n")}\n`
    : `${error.message}\n`;
}

function handleEdit(
  input: EditArguments,
  options: WorkflowOptions,
  state: CliExecutionState,
  service: WorkflowEditService,
): Effect.Effect<void> {
  if (versionOrHelp(options, state, () => editHelp(options, state)))
    return Effect.void;
  const target = parseTarget(input.target);
  if (!target)
    return Effect.sync(() => {
      state.exitCode = usageError(
        `Invalid edit target "${input.target}".`,
        writeEditUsage,
      );
    });
  const setters = parseEntries(input.set, "set");
  const files = parseEntries(input.file, "file");
  const fieldError =
    validateFields(target, setters, files) ??
    validateTaskValues(target, setters);
  if (fieldError)
    return Effect.sync(() => {
      state.exitCode = usageError(fieldError, writeEditUsage);
    });
  const rootFlag = Option.getOrUndefined(options.root);
  if (rootFlag === "")
    return Effect.sync(() => {
      state.exitCode = usageError(
        "--root requires a directory path.",
        writeEditUsage,
      );
    });
  const root = resolve(rootFlag ?? process.cwd());

  return Effect.tryPromise({
    try: async () => {
      const request = await makeRequest(target, setters, files, root);
      return { request, result: await service.execute(request) };
    },
    catch: (error) => error,
  }).pipe(
    Effect.match({
      onFailure: (error) => {
        process.stderr.write(
          `${error instanceof Error ? error.message : String(error)}\n`,
        );
        state.exitCode = 1;
      },
      onSuccess: ({ request, result }) => {
        if (result.op !== request.op) {
          process.stderr.write(
            "Workflow edit service returned a mismatched result.\n",
          );
          state.exitCode = 1;
          return;
        }
        if (!result.ok) {
          writeWorkflowResult(
            {
              ok: false,
              command: "edit",
              root,
              target: input.target,
              error: result.error,
            },
            { json: options.json, human: renderFailure(result.error) },
          );
          state.exitCode = 1;
          return;
        }
        const warningFields =
          result.data.cleanupWarnings.length === 0
            ? {}
            : options.json
              ? { warnings: result.data.cleanupWarnings }
              : {};
        if (!options.json) {
          for (const warning of result.data.cleanupWarnings)
            process.stderr.write(`Warning: ${warning}\n`);
        }
        writeWorkflowResult(
          {
            ok: true,
            command: "edit",
            root,
            target: input.target,
            path: result.data.path,
            written: result.data.written,
            ...warningFields,
          },
          {
            json: options.json,
            human: result.data.written
              ? `Edited ${input.target} at ${result.data.path}.\n`
              : `No changes for ${input.target}.\n`,
          },
        );
        state.exitCode = 0;
      },
    }),
  );
}

/** Create the write-edit command adapter without depending on the main application service. */
export function makeWriteEditCommand(
  state: CliExecutionState,
  service: WorkflowEditService,
) {
  const fields = {
    target: Argument.string("target").pipe(
      Argument.withMetavar("REFERENCE"),
      Argument.withDescription("Address the workflow artifact to edit."),
    ),
    set: Flag.atLeast(
      Flag.string("set").pipe(
        Flag.withMetavar("FIELD=VALUE"),
        Flag.withDescription("Set a scalar or list field on the artifact."),
      ),
      0,
    ),
    file: Flag.atLeast(
      Flag.string("file").pipe(
        Flag.withMetavar("FIELD=PATH|-"),
        Flag.withDescription("Read a multiline field from a file or stdin."),
      ),
      0,
    ),
  };
  return Command.make("edit", fields, (input) =>
    Effect.gen(function* () {
      const options = yield* workflow;
      yield* handleEdit(input, options, state, service);
    }),
  ).pipe(
    Command.withDescription(
      "Edit one addressed workflow artifact.\n" +
        "  Epic loop: skill, run, instructions, cadence, stops; note appends\n" +
        "  (--set note=TIMESTAMP --file note=PATH). Phase: description, comment.",
    ),
    Command.withExamples([
      {
        command: "workflow edit @task.RebuildWorkflow.T1 --set priority=high",
        description: "Raise a task's priority.",
      },
      {
        command: "workflow edit @epic.V3 --set note=2026-11-09T04:00:00Z --file note=-",
        description: "Append a note to an Epic.",
      },
      {
        command: "workflow edit @spec.Runtime --set location=runtime",
        description: "Update a specification location.",
      },
    ]),
  );
}
