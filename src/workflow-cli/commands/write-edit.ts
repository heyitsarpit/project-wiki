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
import { refusalText, uniqueDiagnostics } from "../diagnostics.js";
import { parseFieldFlags } from "../field-values.js";

export const writeEditUsage =
  "Usage: workflow edit <@plan.ID|@epic.ID|@phase.EPIC.P1|@task.EPIC.T1|@spec.ID> [--set field=value] [--file field=path|-] [--text field=text] [--now]\n";

interface EditArguments {
  readonly target: string;
  readonly set: readonly string[];
  readonly file: readonly string[];
  readonly text: readonly string[];
  readonly now: boolean;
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

const stampedField: Readonly<Record<EditTarget["kind"], string | undefined>> = {
  plan: undefined,
  epic: "note",
  phase: "comment",
  task: "comment",
  spec: undefined,
};

function validateFields(
  target: EditTarget,
  setters: ParsedEntries,
  files: ParsedEntries,
  texts: ParsedEntries,
  now: boolean,
): string | undefined {
  const kind = target.kind;
  const errors = [...setters.errors, ...files.errors, ...texts.errors];
  if (errors.length) return errors[0];
  for (const field of setters.values.keys()) {
    if (!allowedSetFields[kind].has(field))
      return `Field ${field} is not supported for ${kind} edits.`;
  }
  for (const [flag, entries] of [
    ["file", files],
    ["text", texts],
  ] as const) {
    for (const field of entries.values.keys()) {
      if (!allowedFileFields[kind].has(field))
        return `--${flag} ${field} is not supported for ${kind} edits.`;
    }
  }
  const stamped = stampedField[kind];
  for (const field of [...files.values.keys(), ...texts.values.keys()]) {
    if (files.values.has(field) && texts.values.has(field))
      return `${field} cannot be provided with both --file and --text.`;
    if (setters.values.has(field) && field !== stamped)
      return `${field} cannot be provided with both --set and --file or --text.`;
  }
  if (
    [...files.values.values()].filter((values) => values[0] === "-").length > 1
  )
    return "stdin can be used by only one --file field.";
  if (stamped === undefined) {
    if (now) return `--now stamps a note or comment; ${kind} has neither.`;
  } else {
    const hasTimestamp = setters.values.has(stamped);
    const hasText = files.values.has(stamped) || texts.values.has(stamped);
    if (now && hasTimestamp)
      return `--now and --set ${stamped}=TIMESTAMP both give the ${stamped}'s time; use one.`;
    if (now && !hasText)
      return `--now needs the ${stamped}'s text: --text ${stamped}=TEXT or --file ${stamped}=PATH.`;
    if (hasTimestamp !== hasText && !now)
      return `${stamped} requires a time (--now or --set ${stamped}=TIMESTAMP) and text (--text ${stamped}=TEXT or --file ${stamped}=PATH|-).`;
  }
  if (
    setters.values.size === 0 &&
    files.values.size === 0 &&
    texts.values.size === 0
  )
    return "Provide at least one field to edit.";
  return undefined;
}

/** The current UTC time to the second, as notes and comments write it. */
export function utcTimestamp(date: Date): string {
  return `${date.toISOString().slice(0, 19)}Z`;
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

async function readTexts(
  files: ParsedEntries,
  texts: ParsedEntries,
): Promise<ReadonlyMap<string, string>> {
  const values = new Map<string, string>();
  for (const [field, [path]] of files.values)
    values.set(field, await readFileValue(path!));
  for (const [field, [text]] of texts.values) values.set(field, text!);
  return values;
}

function makeRequest(
  target: EditTarget,
  setters: ParsedEntries,
  texts: ReadonlyMap<string, string>,
  timestamp: string | undefined,
  root: string,
): WorkflowEditRequest {
  switch (target.kind) {
    case "plan": {
      const goalFile = texts.get("goal");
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
              : { goal: goalFile }),
          },
        },
      };
    }
    case "epic": {
      const descriptionFile = texts.get("description");
      const blockedBy = valuesFor(setters, "blocked_by");
      const derivesFrom = valuesFor(setters, "derives_from");
      const loopTexts: Partial<
        Record<"run" | "instructions" | "cadence" | "stops", string>
      > = {};
      for (const name of ["run", "instructions", "cadence", "stops"] as const) {
        const value = texts.get(name) ?? firstValue(setters, name);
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
              : { description: descriptionFile }),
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
            ...(texts.has("note")
              ? { note: { timestamp: timestamp!, text: texts.get("note")! } }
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
            ...(texts.has("description")
              ? { description: texts.get("description")! }
              : firstValue(setters, "description") === undefined
                ? {}
                : { description: firstValue(setters, "description")! }),
            ...(texts.has("comment")
              ? {
                  comment: {
                    timestamp: timestamp!,
                    text: texts.get("comment")!,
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
        !texts.has("description")
          ? {}
          : {
              description: clearableValue(
                firstValue(setters, "description") ?? texts.get("description"),
              )!,
            }),
        ...(firstValue(setters, "acceptance") === undefined &&
        !texts.has("acceptance")
          ? {}
          : {
              acceptance: clearableValue(
                firstValue(setters, "acceptance") ?? texts.get("acceptance"),
              )!,
            }),
        ...(texts.has("comment")
          ? { comment: { timestamp: timestamp!, text: texts.get("comment")! } }
          : {}),
        ...(firstValue(setters, "deleted_at") === undefined
          ? {}
          : { deleted_at: clearableValue(firstValue(setters, "deleted_at"))! }),
        ...(firstValue(setters, "deletion_reason") === undefined &&
        !texts.has("deletion_reason")
          ? {}
          : {
              deletion_reason: clearableValue(
                firstValue(setters, "deletion_reason") ??
                  texts.get("deletion_reason"),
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

interface EditFlag {
  readonly flag: string;
  readonly field: string;
  readonly value: string;
}

function editFlags(
  setters: ParsedEntries,
  files: ParsedEntries,
  texts: ReadonlyMap<string, string>,
  inline: ParsedEntries,
): EditFlag[] {
  return [
    ...[...setters.values].map(([field, values]) => ({
      flag: `--set ${field}`,
      field,
      value: values.join(" "),
    })),
    ...[...files.values.keys()].map((field) => ({
      flag: `--file ${field}`,
      field,
      value: texts.get(field) ?? "",
    })),
    ...[...inline.values.keys()].map((field) => ({
      flag: `--text ${field}`,
      field,
      value: texts.get(field) ?? "",
    })),
  ];
}

function linkTokens(message: string): string[] {
  return message
    .split(/\s+/)
    .map((word) => word.replace(/[.,;:)]+$/, ""))
    .filter((word) => /^(?:@|code:|skill:)/.test(word));
}

/**
 * The flag a refusal is about: the one whose value holds a link the message
 * names, else the one whose field the message names, else the only flag.
 */
function offendingFlag(
  message: string,
  flags: readonly EditFlag[],
): EditFlag | undefined {
  const tokens = linkTokens(message);
  const byValue = flags.find(({ value }) =>
    tokens.some((token) => value.includes(token)),
  );
  if (byValue) return byValue;
  const words = new Set(message.split(/[^A-Za-z_]+/));
  return (
    flags.find(({ field }) => words.has(field)) ??
    (flags.length === 1 ? flags[0] : undefined)
  );
}

function lineCount(root: string, path: string): number | undefined {
  try {
    return readFileSync(resolve(root, path), "utf8").split("\n").length;
  } catch {
    return undefined;
  }
}

/**
 * Point each refusal at the flag it is about, or at a real line of a file
 * that exists; a line only the proposed text has is dropped.
 */
interface PlacedEditError {
  readonly code: WorkflowEditError["code"];
  readonly message: string;
  readonly diagnostics?: readonly {
    readonly code: string;
    readonly filePath: string;
    readonly line?: number;
    readonly message: string;
    readonly field?: string;
  }[];
}

function placeDiagnostics(
  error: WorkflowEditError,
  flags: readonly EditFlag[],
  root: string,
): PlacedEditError {
  const diagnostics = (error.diagnostics ?? []).map((diagnostic) => {
    const flag = offendingFlag(diagnostic.message, flags);
    const { line, ...rest } = diagnostic;
    if (flag) return { ...rest, field: flag.flag };
    const lines = lineCount(root, diagnostic.filePath);
    return lines !== undefined && line <= lines ? diagnostic : rest;
  });
  return {
    ...error,
    ...(diagnostics.length === 0
      ? {}
      : { diagnostics: uniqueDiagnostics(diagnostics) }),
  };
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
  const setters = parseFieldFlags(input.set, "set", arrayFields[target.kind]);
  const files = parseFieldFlags(input.file, "file", new Set());
  const texts = parseFieldFlags(input.text, "text", new Set());
  const fieldError =
    validateFields(target, setters, files, texts, input.now) ??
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
      const stamped = stampedField[target.kind];
      const timestamp = input.now
        ? utcTimestamp(new Date())
        : stamped === undefined
          ? undefined
          : firstValue(setters, stamped);
      const values = await readTexts(files, texts);
      const request = makeRequest(target, setters, values, timestamp, root);
      return {
        request,
        result: await service.execute(request),
        flags: editFlags(setters, files, values, texts),
      };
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
      onSuccess: ({ request, result, flags }) => {
        if (result.op !== request.op) {
          process.stderr.write(
            "Workflow edit service returned a mismatched result.\n",
          );
          state.exitCode = 1;
          return;
        }
        if (!result.ok) {
          const error = placeDiagnostics(result.error, flags, root);
          writeWorkflowResult(
            { ok: false, command: "edit", root, target: input.target, error },
            {
              json: options.json,
              human: refusalText(error.message, error.diagnostics ?? []),
            },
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
    text: Flag.atLeast(
      Flag.string("text").pipe(
        Flag.withMetavar("FIELD=TEXT"),
        Flag.withDescription(
          "Give a text field inline; accepts the fields --file accepts.",
        ),
      ),
      0,
    ),
    now: Flag.boolean("now").pipe(
      Flag.withDescription(
        "Stamp the note or comment with the current UTC time.",
      ),
      Flag.atMost(1),
      Flag.map((values) => values.length > 0),
    ),
  };
  return Command.make("edit", fields, (input) =>
    Effect.gen(function* () {
      const options = yield* workflow;
      yield* handleEdit(input, options, state, service);
    }),
  ).pipe(
    Command.withShortDescription("Edit one addressed workflow artifact."),
    Command.withDescription(
      "Edit one addressed workflow artifact.\n" +
        "  Text fields come from --set (one line), --text (inline, any length) or\n" +
        "  --file (a path or - for stdin). List fields (labels, blocked_by,\n" +
        "  derives_from) take repeated --set f=a --set f=b, f=[a, b] or f=a,b.\n" +
        "  Epic loop: skill, run, instructions, cadence, stops. An Epic note or a\n" +
        "  phase or Task comment appends: its time from --now (current UTC) or\n" +
        "  --set note|comment=TIMESTAMP, its text from --text or --file.\n" +
        "  A refused edit names the flag at fault (--set FIELD, --text FIELD,\n" +
        "  --file FIELD) or a real line of a file that exists.",
    ),
    Command.withExamples([
      {
        command: "workflow edit @task.RebuildWorkflow.T1 --set priority=high",
        description: "Raise a task's priority.",
      },
      {
        command:
          'workflow edit @epic.V3 --now --text note="Paused for review."',
        description: "Append a note stamped with the current UTC time.",
      },
      {
        command:
          "workflow edit @epic.V3 --set note=2026-11-09T04:00:00Z --file note=-",
        description: "Append a note read from stdin, at a given time.",
      },
      {
        command: "workflow edit @task.V3.T4 --set labels=[ticket, feature]",
        description: "Replace a task's labels.",
      },
      {
        command: "workflow edit @spec.Runtime --set location=runtime",
        description: "Update a specification location.",
      },
    ]),
  );
}
