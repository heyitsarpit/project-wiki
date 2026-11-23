import { readFileSync } from "node:fs";
import { localDate } from "../../local-date.js";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { Effect, Option, Result, Schema } from "effect";
import { Argument, Command, Flag } from "effect/unstable/cli";

import {
  WorkflowEditRequestSchema,
  type WorkflowEditRequest,
  type WorkflowEditResult,
  type WorkflowEditService,
} from "../../workflow-edit-application.js";
import {
  parseDocumentReference,
  parseRecordReference,
} from "../../workflow-document-query.js";
import { tagVerbs, type TagVerb } from "../../record-tags.js";
import { TaskPrioritySchema, TaskStatusSchema } from "../../workflow-schema.js";
import {
  usageError,
  versionOrHelp,
  workflow,
  writeFailure,
  writeHelpResult,
  writeWorkflowResult,
} from "../context.js";
import type { CliExecutionState, WorkflowOptions } from "../context.js";
import { cmd, usage as usageLine } from "../program.js";
import { formatDiagnostic, refusalText } from "../diagnostics.js";
import { parseFieldFlags } from "../field-values.js";

export const writeEditUsage = `${usageLine("edit <@plan.ID|@epic.ID|@phase.EPIC.P1|@task.EPIC.T1|@spec.ID> [--set field=value] [--text field=text] [--file field=path|-] [--now] [--clear field]")}\n  ${usageLine("edit <@kind.name|@plan.ID|@task.EPIC.T1|@spec.ID> --status <value> [--by <judge>] [--into <link>]...")}\n  ${usageLine("edit <@kind.name#slug|@plan.ID[.O1]#slug|@task.EPIC.T1#slug|@spec.ID#slug> --tag <verb> [--by <judge>] [--why <text>] [--reverse <text>] [--reopen-if <text>] [--recommend <text>] [--answer <text>]")}\n`;

interface EditArguments {
  readonly target: string;
  readonly set: readonly string[];
  readonly file: readonly string[];
  readonly text: readonly string[];
  readonly clear: readonly string[];
  readonly now: boolean;
  readonly status: Option.Option<string>;
  readonly by: Option.Option<string>;
  readonly into: readonly string[];
  readonly tag: Option.Option<TagVerb>;
  readonly why: Option.Option<string>;
  readonly reverse: Option.Option<string>;
  readonly reopenIf: Option.Option<string>;
  readonly recommend: Option.Option<string>;
  readonly answer: Option.Option<string>;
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

type Kind = EditTarget["kind"];

/**
 * How a field is given: `line` one-line text from --set; `text` from --set,
 * --text or --file; `list` the one list syntax; `entry` an appended note or
 * comment (time from --set or --now, text from --text or --file); `status`,
 * `priority` and `boolean` decoded values. `clearable` fields accept --clear.
 */
interface FieldSpec {
  readonly shape:
    | "line"
    | "text"
    | "list"
    | "entry"
    | "status"
    | "priority"
    | "boolean";
  readonly clearable?: boolean;
}

const line: FieldSpec = { shape: "line" };
const text: FieldSpec = { shape: "text" };
const list: FieldSpec = { shape: "list", clearable: true };
const entry: FieldSpec = { shape: "entry" };

const fieldSpecs: Readonly<Record<Kind, Readonly<Record<string, FieldSpec>>>> =
  {
    plan: { title: line, status: line, goal: text },
    epic: {
      title: line,
      status: line,
      description: text,
      blocked_by: list,
      derives_from: list,
      skill: line,
      run: text,
      instructions: text,
      cadence: text,
      stops: text,
      note: entry,
    },
    phase: { title: line, description: text, comment: entry },
    task: {
      title: line,
      status: { shape: "status" },
      priority: { shape: "priority" },
      assignee: { shape: "line", clearable: true },
      labels: list,
      parent: list,
      blocked_by: list,
      derives_from: list,
      satisfies: list,
      defer_until: { shape: "line", clearable: true },
      description: { shape: "text", clearable: true },
      acceptance: { shape: "text", clearable: true },
      comment: entry,
      deleted_at: { shape: "line", clearable: true },
      deletion_reason: { shape: "text", clearable: true },
      cleanup_when_unreferenced: { shape: "boolean", clearable: true },
    },
    spec: {
      status: line,
      basis: line,
      location: line,
      realized_by: line,
      derives_from: list,
      provides: line,
    },
  };

const identifier = "([A-Za-z][A-Za-z0-9_-]*)";
const phaseKey = "(P\\d+(?:[A-Za-z]\\d*)*)";
const taskKey = "(T\\d+(?:[A-Za-z]\\d*)*)";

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

/** The flags of one edit, grouped by field; file contents are read later. */
interface EditFlags {
  readonly set: ReadonlyMap<string, readonly string[]>;
  readonly file: ReadonlyMap<string, string>;
  readonly text: ReadonlyMap<string, string>;
  readonly clear: ReadonlySet<string>;
  readonly now: boolean;
}

function single(
  values: ReadonlyMap<string, readonly string[]>,
): ReadonlyMap<string, string> {
  return new Map([...values].map(([field, [value]]) => [field, value ?? ""]));
}

function parseEditFlags(
  kind: Kind,
  input: EditArguments,
): Result.Result<EditFlags, string> {
  const specs = fieldSpecs[kind];
  const lists = new Set(
    Object.keys(specs).filter((field) => specs[field]!.shape === "list"),
  );
  const set = parseFieldFlags(input.set, "set", lists);
  const file = parseFieldFlags(input.file, "file", new Set());
  const inline = parseFieldFlags(input.text, "text", new Set());
  const errors = [...set.errors, ...file.errors, ...inline.errors];
  if (errors.length) return Result.fail(errors[0]!);
  return Result.succeed({
    set: set.values,
    file: single(file.values),
    text: single(inline.values),
    clear: new Set(input.clear),
    now: input.now,
  });
}

function entryProblem(
  kind: Kind,
  field: string,
  flags: EditFlags,
): string | undefined {
  const timed = flags.set.has(field);
  const written = flags.file.has(field) || flags.text.has(field);
  if (flags.now && timed)
    return `--now and --set ${field}=TIMESTAMP both give the ${field}'s time; use one.`;
  if (flags.now && !written)
    return `--now needs the ${field}'s text: --text ${field}=TEXT or --file ${field}=PATH.`;
  if (!flags.now && timed !== written)
    return `${field} requires a time (--now or --set ${field}=TIMESTAMP) and text (--text ${field}=TEXT or --file ${field}=PATH|-) for a ${kind} edit.`;
  return undefined;
}

function flagProblem(kind: Kind, flags: EditFlags): string | undefined {
  const specs = fieldSpecs[kind];
  const supported = (field: string) =>
    specs[field] === undefined
      ? `Field ${field} is not supported for ${kind} edits.`
      : undefined;
  for (const field of flags.set.keys()) {
    const problem = supported(field);
    if (problem) return problem;
  }
  for (const [flag, fields] of [
    ["--text", flags.text],
    ["--file", flags.file],
  ] as const)
    for (const field of fields.keys()) {
      const shape = specs[field]?.shape;
      if (shape !== "text" && shape !== "entry")
        return `${flag} ${field} is not supported for ${kind} edits; ${flag} gives text fields.`;
      if (flags.text.has(field) && flags.file.has(field))
        return `${field} cannot be provided with both --file and --text.`;
      if (flags.set.has(field) && shape !== "entry")
        return `${field} cannot be provided with both --set and --file or --text.`;
    }
  for (const field of flags.clear) {
    if (!specs[field]?.clearable)
      return `--clear ${field} is not supported for ${kind} edits.`;
    if (flags.set.has(field) || flags.text.has(field) || flags.file.has(field))
      return `${field} cannot be both given a value and cleared.`;
  }
  for (const [field, values] of flags.set)
    if (specs[field]?.shape !== "entry" && values.every((value) => !value))
      return `--set ${field} is empty; use --clear ${field} to remove it.`;
  for (const [field, value] of flags.text)
    if (!value.trim())
      return specs[field]?.shape === "entry"
        ? `--text ${field} is empty; a ${field} needs text.`
        : `--text ${field} is empty; use --clear ${field} to remove it.`;
  if ([...flags.file.values()].filter((path) => path === "-").length > 1)
    return "stdin can be used by only one --file field.";
  const entryField = Object.keys(specs).find(
    (field) => specs[field]!.shape === "entry",
  );
  if (entryField === undefined) {
    if (flags.now)
      return `--now stamps a note or comment; a ${kind} has neither.`;
  } else {
    const problem = entryProblem(kind, entryField, flags);
    if (problem) return problem;
  }
  if (
    flags.set.size + flags.text.size + flags.file.size + flags.clear.size ===
    0
  )
    return "Provide at least one field to edit.";
  return undefined;
}

function decoded<A>(
  schema: Schema.Codec<A, string>,
  field: string,
  value: string,
  choices: readonly string[],
): Result.Result<A, string> {
  const result = Schema.decodeUnknownResult(schema)(value);
  return Result.isSuccess(result)
    ? Result.succeed(result.success)
    : Result.fail(`${field} must be one of ${choices.join(", ")}.`);
}

/** The current UTC time to the second, as notes and comments write it. */
export function utcTimestamp(date: Date): string {
  return `${date.toISOString().slice(0, 19)}Z`;
}

function readFileValue(path: string): Promise<string> {
  return path === "-"
    ? Promise.resolve(readFileSync(0, "utf8"))
    : readFile(resolve(path), "utf8");
}

async function readTexts(
  flags: EditFlags,
): Promise<ReadonlyMap<string, string>> {
  const texts = new Map(flags.text);
  for (const [field, path] of flags.file)
    texts.set(field, await readFileValue(path));
  return texts;
}

/** One field's request value from its flags; undefined when not edited. */
function fieldValue(
  field: string,
  spec: FieldSpec,
  flags: EditFlags,
  texts: ReadonlyMap<string, string>,
  now: () => Date,
): Result.Result<unknown, string> {
  if (flags.clear.has(field))
    return Result.succeed(spec.shape === "list" ? [] : null);
  const set = flags.set.get(field);
  switch (spec.shape) {
    case "list":
      return Result.succeed(set);
    case "entry": {
      const body = texts.get(field);
      if (body === undefined) return Result.succeed(undefined);
      const timestamp = flags.now ? utcTimestamp(now()) : set?.[0];
      return Result.succeed({ timestamp, text: body });
    }
    case "text":
      return Result.succeed(texts.get(field) ?? set?.[0]);
    case "line":
      return Result.succeed(set?.[0]);
    case "status":
      return set === undefined
        ? Result.succeed(undefined)
        : decoded(TaskStatusSchema, field, set[0]!, TaskStatusSchema.literals);
    case "priority":
      return set === undefined
        ? Result.succeed(undefined)
        : decoded(
            TaskPrioritySchema,
            field,
            set[0]!,
            TaskPrioritySchema.literals,
          );
    case "boolean":
      if (set === undefined) return Result.succeed(undefined);
      return set[0] === "true" || set[0] === "false"
        ? Result.succeed(set[0] === "true")
        : Result.fail(`${field} must be true or false.`);
  }
}

function requestFields(
  kind: Kind,
  flags: EditFlags,
  texts: ReadonlyMap<string, string>,
  now: () => Date,
): Result.Result<Record<string, unknown>, string> {
  const fields: Record<string, unknown> = {};
  for (const [field, spec] of Object.entries(fieldSpecs[kind])) {
    const value = fieldValue(field, spec, flags, texts, now);
    if (Result.isFailure(value)) return Result.fail(value.failure);
    if (value.success !== undefined) fields[field] = value.success;
  }
  return Result.succeed(fields);
}

function targetInput(target: EditTarget): Record<string, string> {
  switch (target.kind) {
    case "plan":
      return { planId: target.id };
    case "epic":
      return { epicId: target.id };
    case "phase":
      return { epicId: target.epicId, phaseId: target.phaseId };
    case "task":
      return { epicId: target.epicId, taskId: target.taskId };
    case "spec":
      return { specId: target.id };
  }
}

function makeRequest(
  target: EditTarget,
  fields: Record<string, unknown>,
  root: string,
): Result.Result<WorkflowEditRequest, string> {
  const request = Schema.decodeUnknownResult(WorkflowEditRequestSchema)({
    version: 1,
    op: `write.edit.${target.kind}`,
    root,
    input: { ...targetInput(target), fields },
  });
  return Result.isSuccess(request)
    ? Result.succeed(request.success)
    : Result.fail(`The edit values are invalid: ${String(request.failure)}`);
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

type WorkflowEditError = Extract<
  WorkflowEditResult,
  { readonly ok: false }
>["error"];
type EditDiagnostic = NonNullable<WorkflowEditError["diagnostics"]>[number];

/** The flags that supplied each field, as `--set note, --text note`. */
function flagsByField(flags: EditFlags): ReadonlyMap<string, string> {
  const names = new Map<string, string[]>();
  const add = (field: string, flag: string) =>
    names.set(field, [...(names.get(field) ?? []), flag]);
  for (const field of flags.set.keys()) add(field, `--set ${field}`);
  for (const field of flags.text.keys()) add(field, `--text ${field}`);
  for (const field of flags.file.keys()) add(field, `--file ${field}`);
  for (const field of flags.clear) add(field, `--clear ${field}`);
  return new Map([...names].map(([field, list]) => [field, list.join(", ")]));
}

/**
 * Name the flags of the field a refusal comes from (the application reports
 * the field whose block holds it); a diagnostic from no edited field keeps
 * its file and line.
 */
function withFlags(
  diagnostics: readonly EditDiagnostic[],
  flags: EditFlags,
): readonly EditDiagnostic[] {
  const byField = flagsByField(flags);
  return diagnostics.map((diagnostic) =>
    diagnostic.field === undefined
      ? diagnostic
      : {
          ...diagnostic,
          field: byField.get(diagnostic.field) ?? diagnostic.field,
        },
  );
}

function humanRefusal(error: WorkflowEditError, flags: EditFlags): string {
  const diagnostics = withFlags(error.diagnostics ?? [], flags).map(
    (diagnostic) => {
      if (diagnostic.field === undefined) return diagnostic;
      const { line: _line, ...placed } = diagnostic;
      return placed;
    },
  );
  return refusalText(error.message, diagnostics);
}

function usage(state: CliExecutionState, message: string) {
  return Effect.sync(() => {
    state.exitCode = usageError(message, writeEditUsage);
  });
}

const documentFlagsGiven = (input: EditArguments): boolean =>
  [
    input.status,
    input.by,
    input.tag,
    input.why,
    input.reverse,
    input.reopenIf,
    input.recommend,
    input.answer,
  ].some(Option.isSome) || input.into.length > 0;

const recordKinds: ReadonlySet<string> = new Set([
  "plan",
  "epic",
  "phase",
  "task",
  "spec",
]);

const noFlags: EditFlags = {
  set: new Map(),
  file: new Map(),
  text: new Map(),
  clear: new Set(),
  now: false,
};

/** Edit a Markdown document: a status step (`--status`) or one item's tag (`--tag`). */
function handleDocumentEdit(
  input: EditArguments,
  document: NonNullable<ReturnType<typeof parseDocumentReference>>,
  options: WorkflowOptions,
  state: CliExecutionState,
  service: WorkflowEditService,
  now: () => Date,
): Effect.Effect<void> {
  const status = Option.getOrUndefined(input.status);
  const tag = Option.getOrUndefined(input.tag);
  const by = Option.getOrUndefined(input.by);
  const recommend = Option.getOrUndefined(input.recommend);
  const answer = Option.getOrUndefined(input.answer);
  const isRecord = recordKinds.has(document.kind);
  // `--set description=TEXT` is a document's whole edit: its frontmatter `description` line.
  const described = input.set.length === 1 ? /^description=([^]*)$/.exec(input.set[0]!)?.[1] : undefined;
  const describing =
    !isRecord &&
    described !== undefined &&
    input.file.length + input.text.length + input.clear.length === 0 &&
    !input.now;
  if (describing && (status !== undefined || tag !== undefined || document.slug !== undefined || documentFlagsGiven(input)))
    return Effect.sync(() => {
      state.exitCode = usageError(
        "--set description=TEXT is an edit by itself: drop the status and tag flags and the #slug.",
        writeEditUsage,
      );
    });
  const problem = describing
    ? undefined
    : input.set.length +
      input.file.length +
      input.text.length +
      input.clear.length >
      0 || input.now
      ? "--set, --text, --file, --clear and --now edit record fields; a status or a tag is edited alone."
      : isRecord && input.into.length > 0 && status !== "superseded"
        ? "--into belongs with --status superseded."
        : isRecord && input.into.length > 1
          ? "--into takes one record: the one that replaces this."
          : isRecord &&
              status !== undefined &&
              !["plan", "task", "spec"].includes(document.kind)
            ? "--status edits a Plan, a Task, a Spec or a Markdown document."
            : isRecord && Option.isSome(input.by) && status !== undefined
              ? "--by belongs to a Markdown document's status or a tag."
              : (status === undefined) === (tag === undefined)
                ? "Give exactly one of --status and --tag."
                : status !== undefined && document.slug !== undefined
                  ? "--status edits a whole document: drop the #slug."
                  : tag !== undefined && document.slug === undefined
                    ? "--tag edits one item: write @kind.name#slug."
                    : (input.into.length > 0 && status === undefined) ||
                        ([
                          input.why,
                          input.reverse,
                          input.reopenIf,
                          input.recommend,
                          input.answer,
                        ].some(Option.isSome) &&
                          tag === undefined)
                      ? "--into belongs with --status; --why, --reverse, --reopen-if, --recommend and --answer with --tag."
                      : recommend !== undefined && tag !== "open"
                        ? "--recommend belongs with --tag open."
                        : answer !== undefined && tag !== "answered"
                          ? "--answer belongs with --tag answered."
                          : undefined;
  if (problem)
    return Effect.sync(() => {
      state.exitCode = usageError(problem, writeEditUsage);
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
  const optional = (key: string, value: string | undefined) =>
    value === undefined ? {} : { [key]: value };
  const request = Schema.decodeUnknownSync(WorkflowEditRequestSchema)({
    version: 1,
    op: "write.edit.document",
    root,
    input: {
      kind: document.kind,
      name: document.name,
      ...optional("slug", document.slug),
      date: localDate(now()),
      ...(describing
        ? { description: described }
        : status === undefined
        ? {
            tag: {
              verb: tag,
              ...optional("judge", by),
              ...optional(
                "detail",
                recommend === undefined ? answer : `recommend ${recommend}`,
              ),
              ...optional("why", Option.getOrUndefined(input.why)),
              ...optional("reverse", Option.getOrUndefined(input.reverse)),
              ...optional("reopenIf", Option.getOrUndefined(input.reopenIf)),
            },
          }
        : {
            status: {
              value: status,
              ...optional("judge", by),
              links: input.into,
            },
          }),
    },
  });
  return Effect.tryPromise({
    try: () => service.execute(request),
    catch: (error) => error,
  }).pipe(
    Effect.match({
      onFailure: (error) => {
        process.stderr.write(
          `${error instanceof Error ? error.message : String(error)}\n`,
        );
        state.exitCode = 1;
      },
      onSuccess: (result) => {
        if (result.op !== request.op) {
          process.stderr.write(
            "Workflow edit service returned a mismatched result.\n",
          );
          state.exitCode = 1;
          return;
        }
        if (!result.ok) {
          writeFailure(
            {
              ok: false,
              command: "edit",
              root,
              target: input.target,
              error: result.error,
            },
            { json: options.json, human: humanRefusal(result.error, noFlags) },
          );
          state.exitCode = 1;
          return;
        }
        writeWorkflowResult(
          {
            ok: true,
            command: "edit",
            root,
            target: input.target,
            path: result.data.path,
            written: result.data.written,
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

function handleEdit(
  input: EditArguments,
  options: WorkflowOptions,
  state: CliExecutionState,
  service: WorkflowEditService,
  now: () => Date,
): Effect.Effect<void> {
  if (versionOrHelp(options, state, () => editHelp(options, state)))
    return Effect.void;
  const document = parseDocumentReference(input.target);
  if (document)
    return handleDocumentEdit(input, document, options, state, service, now);
  const record = parseRecordReference(input.target);
  if (record && (documentFlagsGiven(input) || record.slug !== undefined))
    return handleDocumentEdit(input, record, options, state, service, now);
  if (documentFlagsGiven(input))
    return usage(
      state,
      "--status, --by, --into, --tag, --why, --reverse, --reopen-if, --recommend and --answer edit a Markdown document: @kind.name or @kind.name#slug.",
    );
  const target = parseTarget(input.target);
  if (!target) return usage(state, `Invalid edit target "${input.target}".`);
  const parsed = parseEditFlags(target.kind, input);
  if (Result.isFailure(parsed)) return usage(state, parsed.failure);
  const flags = parsed.success;
  const problem = flagProblem(target.kind, flags);
  if (problem) return usage(state, problem);
  const rootFlag = Option.getOrUndefined(options.root);
  if (rootFlag === "") return usage(state, "--root requires a directory path.");
  const root = resolve(rootFlag ?? process.cwd());

  return Effect.tryPromise({
    try: async () => {
      const texts = await readTexts(flags);
      const fields = requestFields(target.kind, flags, texts, now);
      if (Result.isFailure(fields)) return { usage: fields.failure };
      const request = makeRequest(target, fields.success, root);
      if (Result.isFailure(request)) return { usage: request.failure };
      return {
        request: request.success,
        result: await service.execute(request.success),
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
      onSuccess: (outcome) => {
        if ("usage" in outcome) {
          state.exitCode = usageError(outcome.usage, writeEditUsage);
          return;
        }
        const { request, result } = outcome;
        if (result.op !== request.op) {
          process.stderr.write(
            "Workflow edit service returned a mismatched result.\n",
          );
          state.exitCode = 1;
          return;
        }
        if (!result.ok) {
          const error = {
            ...result.error,
            ...(result.error.diagnostics
              ? { diagnostics: withFlags(result.error.diagnostics, flags) }
              : {}),
          };
          writeFailure(
            { ok: false, command: "edit", root, target: input.target, error },
            { json: options.json, human: humanRefusal(result.error, flags) },
          );
          state.exitCode = 1;
          return;
        }
        const preexisting = result.data.warnings ?? [];
        if (!options.json) {
          for (const warning of result.data.cleanupWarnings)
            process.stderr.write(`Warning: ${warning}\n`);
          if (preexisting.length)
            process.stderr.write(
              `Warning: the repository already had ${preexisting.length} check ${preexisting.length === 1 ? "diagnostic" : "diagnostics"} this edit did not cause:\n${preexisting.map((diagnostic) => `  ${formatDiagnostic(diagnostic)}\n`).join("")}`,
            );
        }
        writeWorkflowResult(
          {
            ok: true,
            command: "edit",
            root,
            target: input.target,
            path: result.data.path,
            written: result.data.written,
            ...(result.data.cleanupWarnings.length === 0
              ? {}
              : { warnings: result.data.cleanupWarnings }),
            ...(preexisting.length === 0
              ? {}
              : { preexistingDiagnostics: preexisting }),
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

const optionalFlag = <A>(flag: Flag.Flag<A>) =>
  flag.pipe(
    Flag.atMost(1),
    Flag.map((values) => Option.fromNullishOr(values[0])),
  );

/** Create the write-edit command adapter without depending on the main application service. */
export function makeWriteEditCommand(
  state: CliExecutionState,
  service: WorkflowEditService,
  now: () => Date = () => new Date(),
) {
  const repeated = (name: string, metavar: string, description: string) =>
    Flag.atLeast(
      Flag.string(name).pipe(
        Flag.withMetavar(metavar),
        Flag.withDescription(description),
      ),
      0,
    );
  const fields = {
    target: Argument.string("target").pipe(
      Argument.withMetavar("REFERENCE"),
      Argument.withDescription("Address the workflow artifact to edit."),
    ),
    set: repeated(
      "set",
      "FIELD=VALUE",
      "Set a scalar or list field on the artifact.",
    ),
    file: repeated(
      "file",
      "FIELD=PATH|-",
      "Read a multiline field from a file or stdin.",
    ),
    text: repeated(
      "text",
      "FIELD=TEXT",
      "Give a text field inline; accepts the fields --file accepts.",
    ),
    clear: repeated(
      "clear",
      "FIELD",
      "Remove an optional field or empty a list.",
    ),
    now: Flag.boolean("now").pipe(
      Flag.withDescription(
        "Stamp the note or comment with the current UTC time.",
      ),
      Flag.atMost(1),
      Flag.map((values) => values.length > 0),
    ),
    status: optionalFlag(
      Flag.string("status").pipe(
        Flag.withMetavar("VALUE"),
        Flag.withDescription(
          "A Markdown document: write this as its new current status.",
        ),
      ),
    ),
    by: optionalFlag(
      Flag.string("by").pipe(
        Flag.withMetavar("JUDGE"),
        Flag.withDescription(
          "With --status or --tag: who decided it, user or agent <role>.",
        ),
      ),
    ),
    into: repeated(
      "into",
      "LINK",
      "With --status: a record this status moved into (repeatable).",
    ),
    tag: optionalFlag(
      Flag.choice("tag", tagVerbs).pipe(
        Flag.withDescription(
          "A Markdown item (@kind.name#slug): write this tag on it.",
        ),
      ),
    ),
    why: optionalFlag(
      Flag.string("why").pipe(
        Flag.withMetavar("TEXT"),
        Flag.withDescription("With --tag: write a Why: label."),
      ),
    ),
    reverse: optionalFlag(
      Flag.string("reverse").pipe(
        Flag.withMetavar("TEXT"),
        Flag.withDescription("With --tag: write a Reverse: label."),
      ),
    ),
    reopenIf: optionalFlag(
      Flag.string("reopen-if").pipe(
        Flag.withMetavar("TEXT"),
        Flag.withDescription("With --tag deferred: write a Reopen if: label."),
      ),
    ),
    recommend: optionalFlag(
      Flag.string("recommend").pipe(
        Flag.withMetavar("TEXT"),
        Flag.withDescription("With --tag open: the recommendation."),
      ),
    ),
    answer: optionalFlag(
      Flag.string("answer").pipe(
        Flag.withMetavar("TEXT"),
        Flag.withDescription("With --tag answered: the answer."),
      ),
    ),
  };
  return Command.make("edit", fields, (input) =>
    Effect.gen(function* () {
      const options = yield* workflow;
      yield* handleEdit(input, options, state, service, now);
    }),
  ).pipe(
    Command.withShortDescription("Edit one addressed workflow artifact."),
    Command.withDescription(
      "Edit one addressed workflow artifact.\n" +
        "  Text fields come from --set (one line), --text (inline, any length) or\n" +
        "  --file (a path or - for stdin). List fields (labels, parent,\n" +
        "  blocked_by, derives_from, satisfies) take repeated --set f=a\n" +
        "  --set f=b, f=[a, b] or f=a,b. An empty value is refused: --clear f\n" +
        "  removes an optional field or empties a list.\n" +
        "  Epic loop: skill, run, instructions, cadence, stops. An Epic note or a\n" +
        "  phase or Task comment appends: its time from --now (current UTC) or\n" +
        "  --set note|comment=TIMESTAMP (at most 5 minutes ahead), its text\n" +
        "  from --text or --file.\n" +
        "  A Markdown document: --status VALUE [--by JUDGE] [--into LINK]... writes\n" +
        "  the new current status and moves the old one into history;\n" +
        "  --set description=TEXT (alone) writes or replaces its one-line description;\n" +
        "  @kind.name#slug --tag VERB [--by JUDGE] [--why T] [--reverse T]\n" +
        "  [--reopen-if T] [--recommend T] [--answer T] writes or replaces that item's tag.\n" +
        "  A Plan, Task or Spec: --status superseded --into @REPLACEMENT writes the status and\n" +
        "  superseded_by (any record or Markdown record); another status removes the link.\n" +
        "  The same --tag edits an item in a Plan, Epic, Task or Spec prose field:\n" +
        "  @plan.ID#slug, @plan.ID.O1#slug, @task.EPIC.T1#slug, @spec.ID#slug.\n" +
        "  Only check diagnostics the edit introduces refuse it, each named by\n" +
        "  the flags of the field it comes from; ones the repository already had\n" +
        "  are warnings.",
    ),
    Command.withExamples([
      {
        command: cmd("edit @task.RebuildWorkflow.T1 --set priority=high"),
        description: "Raise a task's priority.",
      },
      {
        command: cmd('edit @epic.V3 --now --text note="Paused for review."'),
        description: "Append a note stamped with the current UTC time.",
      },
      {
        command: cmd(
          "edit @epic.V3 --set note=2026-11-09T04:00:00Z --file note=-",
        ),
        description: "Append a note read from stdin, at a given time.",
      },
      {
        command: cmd("edit @task.V3.T4 --set blocked_by=[@T2, @T3]"),
        description: "Replace a task's blockers.",
      },
      {
        command: cmd("edit @spec.Runtime --set location=runtime"),
        description: "Update a specification location.",
      },
      {
        command: cmd("edit @task.V3.T4 --clear assignee"),
        description: "Remove a task's assignee.",
      },
      {
        command: cmd("edit @proposal.rules --status accepted --by user"),
        description: "Write a Markdown document's new status.",
      },
      {
        command: cmd(
          "edit @proposal.rules#two-rule-kinds --tag decided --by user",
        ),
        description: "Tag one item of a Markdown document.",
      },
    ]),
  );
}
