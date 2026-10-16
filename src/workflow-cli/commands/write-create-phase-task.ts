import { readFileSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { Effect, Option } from "effect";
import { Command, Flag } from "effect/unstable/cli";

import {
  executeRepositoryMutation,
  type RepositoryMutationObserver,
} from "../../repository-mutation.js";
import { buildRepositoryCheckResult } from "../../repository-check.js";
import { compareRepositoryText } from "../../repository-order.js";
import type {
  RepositoryDiagnostic,
  RepositoryDiscovery,
} from "../../repository.js";
import {
  analyzePhaseTasksArtifact,
  type WorkflowArtifactCodecObserver,
} from "../../workflow-artifacts.js";
import {
  usageError,
  versionOrHelp,
  workflow,
  writeHelpResult,
  writeWorkflowResult,
} from "../context.js";
import type { CliExecutionState, WorkflowOptions } from "../context.js";
import type {
  WorkflowApplicationService,
  WorkflowCreateRequest,
} from "../../workflow-application.js";
import {
  CreateRefusal,
  writeCreateRefusalToStderr,
} from "../../workflow-create-errors.js";

const phaseUsage =
  "Usage: workflow create phase --epic <id> [--id <phase-id>] --set title=<title>";
const taskUsage =
  "Usage: workflow create task --epic <id> --phase <phase-id> [--id <task-id>] --set title=<title> --set status=<status> --set priority=<priority> [--file description|acceptance=<path|->]";
const epicIdPattern = /^[A-Za-z][A-Za-z0-9_-]*$/;
const phaseIdPattern = /^P\d+(?:[A-Za-z]\d*)*$/;
const taskIdPattern = /^T\d+(?:[A-Za-z]\d*)*$/;

type Kind = "phase" | "task";
type IndexSnapshot =
  | { readonly kind: "missing" }
  | { readonly kind: "other" }
  | {
      readonly kind: "file";
      readonly device: number;
      readonly inode: number;
      readonly mode: number;
      readonly bytes: Buffer;
    };

interface CreateOptions {
  readonly epic: Option.Option<string>;
  readonly phase: Option.Option<string>;
  readonly id: Option.Option<string>;
  readonly set: readonly string[];
  readonly file: readonly string[];
}

interface ParsedFields {
  readonly values: ReadonlyMap<string, string>;
  readonly errors: readonly string[];
}

interface CreateResult {
  readonly id: string;
  readonly path: string;
  readonly cleanupWarnings: readonly string[];
}

interface SpecIndexInspection {
  readonly diagnostics: readonly RepositoryDiagnostic[];
  readonly assertUnchanged: () => Promise<void>;
}

function parseFieldEntries(
  values: readonly string[],
  argument: string,
): ParsedFields {
  const entries = new Map<string, string>();
  const errors: string[] = [];
  for (const value of values) {
    const separator = value.indexOf("=");
    if (separator <= 0) {
      errors.push(`--${argument} must use field=value.`);
      continue;
    }
    const field = value.slice(0, separator);
    if (entries.has(field)) {
      errors.push(`--${argument} ${field} may be provided only once.`);
      continue;
    }
    entries.set(field, value.slice(separator + 1));
  }
  return { values: entries, errors };
}

function usage(kind: Kind): string {
  return kind === "phase" ? phaseUsage : taskUsage;
}

function failUsage(
  state: CliExecutionState,
  message: string,
  kind: Kind,
): void {
  state.exitCode = usageError(message, `${usage(kind)}\n`);
}

function createHelp(
  kind: Kind,
  options: WorkflowOptions,
  state: CliExecutionState,
): void {
  state.exitCode = writeHelpResult(
    {
      ok: true,
      command: `create ${kind} help`,
      usage: usage(kind).slice("Usage: ".length),
    },
    options,
    `${usage(kind)}\n`,
  );
}

function isNodeError(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (isNodeError(error, "ENOENT")) return false;
    throw error;
  }
}

function artifactDiagnostics(
  discovery: RepositoryDiscovery,
  repositoryDiagnostics: readonly RepositoryDiagnostic[] = [],
): readonly RepositoryDiagnostic[] {
  return buildRepositoryCheckResult(discovery, repositoryDiagnostics)
    .diagnostics;
}

async function indexPathSnapshot(path: string): Promise<IndexSnapshot> {
  try {
    const details = await lstat(path);
    if (details.isSymbolicLink() || !details.isFile()) return { kind: "other" };
    return {
      kind: "file",
      device: details.dev,
      inode: details.ino,
      mode: details.mode & 0o777,
      bytes: await readFile(path),
    };
  } catch (error) {
    if (isNodeError(error, "ENOENT")) return { kind: "missing" };
    throw error;
  }
}

function sameIndexSnapshot(
  actual: IndexSnapshot,
  expected: IndexSnapshot,
): boolean {
  if (actual.kind !== expected.kind) return false;
  if (actual.kind !== "file" || expected.kind !== "file") return true;
  return (
    actual.device === expected.device &&
    actual.inode === expected.inode &&
    actual.mode === expected.mode &&
    actual.bytes.equals(expected.bytes)
  );
}

async function inspectSpecIndex(
  root: string,
  discovery: RepositoryDiscovery,
): Promise<SpecIndexInspection> {
  const path = `${root}/workflow/spec.index`;
  const expected = Buffer.from(
    discovery.specs.length
      ? `${discovery.specs.map(({ path }) => path).join("\n")}\n`
      : "",
    "utf8",
  );
  const snapshot = await indexPathSnapshot(path);
  let diagnostic: RepositoryDiagnostic | undefined;
  if (snapshot.kind === "missing") {
    diagnostic = {
      filePath: "workflow/spec.index",
      line: 1,
      code: "SPEC_INDEX_MISSING",
      message: "workflow/spec.index is missing; run workflow index.",
    };
  } else if (snapshot.kind === "other") {
    diagnostic = {
      filePath: "workflow/spec.index",
      line: 1,
      code: "SPEC_INDEX_NOT_REGULAR",
      message: "workflow/spec.index must be a regular file.",
    };
  } else if (!snapshot.bytes.equals(expected)) {
    diagnostic = {
      filePath: "workflow/spec.index",
      line: 1,
      code: "SPEC_INDEX_STALE",
      message:
        "workflow/spec.index does not match discovered .spec paths; run workflow index.",
    };
  }
  return {
    diagnostics: diagnostic ? [diagnostic] : [],
    assertUnchanged: async () => {
      if (!sameIndexSnapshot(await indexPathSnapshot(path), snapshot)) {
        throw new Error(
          "Repository source changed after preflight: workflow/spec.index",
        );
      }
    },
  };
}

function parsedPhaseEntry(
  path: string,
  source: string,
  observer?: WorkflowArtifactCodecObserver,
) {
  const parsed = analyzePhaseTasksArtifact(source, path, observer);
  return {
    parsed,
    entry: {
      path,
      model: parsed.model,
      diagnostics: parsed.diagnostics.map(
        ({ code, line, message, start, end }) => ({
          filePath: path,
          code,
          line,
          message,
          ...(start === undefined ? {} : { start }),
          ...(end === undefined ? {} : { end }),
        }),
      ),
    },
  };
}

function nextKey(prefix: "P" | "T", existingIds: readonly string[]): string {
  const existing = new Set(existingIds);
  let ordinal = 1;
  while (existing.has(`${prefix}${ordinal}`)) ordinal += 1;
  return `${prefix}${ordinal}`;
}

function compareIntegerSegments(left: string, right: string): number {
  const normalizedLeft = left.replace(/^0+(?=\d)/, "");
  const normalizedRight = right.replace(/^0+(?=\d)/, "");
  return (
    normalizedLeft.length - normalizedRight.length ||
    (normalizedLeft < normalizedRight
      ? -1
      : normalizedLeft > normalizedRight
        ? 1
        : 0)
  );
}

function compareTaskIds(left: string, right: string): number {
  const leftSegments = left.slice(1).match(/\d+|[A-Za-z]+/g) ?? [];
  const rightSegments = right.slice(1).match(/\d+|[A-Za-z]+/g) ?? [];
  const sharedLength = Math.min(leftSegments.length, rightSegments.length);
  for (let index = 0; index < sharedLength; index += 1) {
    const leftSegment = leftSegments[index]!;
    const rightSegment = rightSegments[index]!;
    const leftIsNumber = /^\d+$/.test(leftSegment);
    const rightIsNumber = /^\d+$/.test(rightSegment);
    const comparison =
      leftIsNumber && rightIsNumber
        ? compareIntegerSegments(leftSegment, rightSegment)
        : leftSegment < rightSegment
          ? -1
          : leftSegment > rightSegment
            ? 1
            : 0;
    if (comparison !== 0) return comparison;
  }
  return (
    leftSegments.length - rightSegments.length ||
    compareRepositoryText(left, right)
  );
}

function sourceBlock(
  name: string,
  value: string,
  taskIndentation: number,
  indentationWidth: number,
): string {
  const normalized = value.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  const lines = normalized
    .split("\n")
    .map((line) =>
      line
        ? `${" ".repeat(taskIndentation + indentationWidth * 2)}${line}`
        : "",
    );
  return `${" ".repeat(taskIndentation + indentationWidth)}${name}\n${lines.join("\n")}\n`;
}

function buildPhaseSource(id: string, title: string): string {
  return `phase ${id}\n    title ${title}\n\n    tasks\n`;
}

function buildTaskSource(
  id: string,
  fields: ReadonlyMap<string, string>,
  files: ReadonlyMap<string, string>,
  taskIndentation: number,
  indentationWidth: number,
): string {
  const fieldIndentation = " ".repeat(taskIndentation + indentationWidth);
  const lines = [`${" ".repeat(taskIndentation)}${id}`];
  for (const name of ["title", "status", "priority"]) {
    if (fields.has(name))
      lines.push(`${fieldIndentation}${name} ${fields.get(name)}`);
  }
  for (const name of [
    "labels",
    "parent",
    "blocked_by",
    "derives_from",
    "satisfies",
  ]) {
    if (fields.has(name))
      lines.push(`${fieldIndentation}${name} ${fields.get(name)}`);
  }
  for (const name of ["work_type", "assignee", "defer_until"]) {
    if (fields.has(name))
      lines.push(`${fieldIndentation}${name} ${fields.get(name)}`);
  }
  let source = `${lines.join("\n")}\n`;
  for (const name of ["description", "acceptance"]) {
    const value = files.get(name);
    if (value !== undefined)
      source += sourceBlock(name, value, taskIndentation, indentationWidth);
  }
  return source;
}

async function readFieldFile(value: string): Promise<string> {
  return value === "-"
    ? readFileSync(0, "utf8")
    : readFile(resolve(value), "utf8");
}

function refuseWithDiagnostics(
  diagnostics: readonly RepositoryDiagnostic[],
): never {
  throw new CreateRefusal(undefined, diagnostics);
}

function existingDiagnostics(
  discovery: RepositoryDiscovery,
  indexDiagnostics: readonly RepositoryDiagnostic[],
): void {
  const diagnostics = artifactDiagnostics(discovery, indexDiagnostics);
  if (diagnostics.length) refuseWithDiagnostics(diagnostics);
}

export async function createPhase(
  epicId: string,
  requestedId: string | undefined,
  title: string,
  root: string,
  observer?: WorkflowArtifactCodecObserver,
  mutationObserver?: RepositoryMutationObserver,
): Promise<CreateResult> {
  return executeRepositoryMutation(
    root,
    async (context) => {
      const discovery = context.checkedSnapshot.discovery;
      if (!context.checkedSnapshot.result.ok) {
        refuseWithDiagnostics(context.checkedSnapshot.result.diagnostics);
      }
      const index = await inspectSpecIndex(root, discovery);
      existingDiagnostics(discovery, index.diagnostics);

      if (!discovery.epics.some(({ model }) => model.id === epicId)) {
        throw new CreateRefusal(`Conflict: Epic ${epicId} does not exist.`);
      }
      const phaseIds = discovery.phases
        .filter(({ model }) => model.epicId === epicId)
        .map(({ model }) => model.id);
      const id = requestedId ?? nextKey("P", phaseIds);
      const existing = discovery.phases.find(
        ({ model }) => model.epicId === epicId && model.id === id,
      );
      if (existing) {
        throw new CreateRefusal(
          `Conflict: phase ID ${id} already exists at ${existing.path}.`,
        );
      }

      const path = `workflow/tasks/${epicId}/${id}.task`;
      const target = resolve(root, ...path.split("/"));
      const parent = dirname(target);
      const parentDetails = await lstat(parent);
      if (parentDetails.isSymbolicLink() || !parentDetails.isDirectory()) {
        throw new Error(
          `Mutation parent must be a real directory: workflow/tasks/${epicId}`,
        );
      }
      if (await pathExists(target)) {
        throw new CreateRefusal(
          `Conflict: phase path already exists at ${path}.`,
        );
      }

      const source = buildPhaseSource(id, title);
      const { parsed, entry } = parsedPhaseEntry(path, source, observer);
      const content = parsed.formatted ?? source;
      const proposed = { ...discovery, phases: [...discovery.phases, entry] };
      const diagnostics = artifactDiagnostics(proposed, index.diagnostics);

      return {
        changes: [{ path, expected: null, content }],
        assertReadSnapshot: index.assertUnchanged,
        validate: async () => {
          if (parsed.diagnostics.length) {
            refuseWithDiagnostics(entry.diagnostics);
          }
          if (diagnostics.length) refuseWithDiagnostics(diagnostics);
        },
        postcondition: async (_mutationContext, transaction) => {
          if (
            !transaction.preview.some(
              (change) => change.path === path && change.action === "create",
            )
          ) {
            throw new Error(`Create postcondition failed for ${path}.`);
          }
          return { id, path, cleanupWarnings: transaction.cleanupWarnings };
        },
      };
    },
    mutationObserver ? { observer: mutationObserver } : undefined,
  );
}

export async function createTask(
  epicId: string,
  phaseId: string,
  requestedId: string | undefined,
  fields: ReadonlyMap<string, string>,
  files: ReadonlyMap<string, string>,
  root: string,
  observer?: WorkflowArtifactCodecObserver,
  mutationObserver?: RepositoryMutationObserver,
): Promise<CreateResult> {
  return executeRepositoryMutation(
    root,
    async (context) => {
      const discovery = context.checkedSnapshot.discovery;
      if (!context.checkedSnapshot.result.ok) {
        refuseWithDiagnostics(context.checkedSnapshot.result.diagnostics);
      }
      const index = await inspectSpecIndex(root, discovery);
      existingDiagnostics(discovery, index.diagnostics);

      if (!discovery.epics.some(({ model }) => model.id === epicId)) {
        throw new CreateRefusal(`Conflict: Epic ${epicId} does not exist.`);
      }
      const phase = discovery.phases.find(
        ({ model }) => model.epicId === epicId && model.id === phaseId,
      );
      if (!phase) {
        throw new CreateRefusal(
          `Conflict: Phase ${phaseId} does not exist in Epic ${epicId}.`,
        );
      }
      const taskIds = discovery.phases
        .filter(({ model }) => model.epicId === epicId)
        .flatMap(({ model }) => model.tasks.map(({ id }) => id));
      const id = requestedId ?? nextKey("T", taskIds);
      const existingTask = discovery.phases
        .filter(({ model }) => model.epicId === epicId)
        .flatMap(({ path, model }) =>
          model.tasks.map((task) => ({ path, task })),
        )
        .find(({ task }) => task.id === id);
      if (existingTask) {
        throw new CreateRefusal(
          `Conflict: Task ID ${id} already exists in Epic ${epicId} at ${existingTask.path}.`,
        );
      }

      const path = phase.path;
      const originalContent = context.sourceSnapshot.contents.get(path);
      if (originalContent === undefined)
        throw new Error(`Phase source is missing from snapshot: ${path}`);
      const target = resolve(root, ...path.split("/"));
      const details = await lstat(target);
      if (details.isSymbolicLink() || !details.isFile()) {
        throw new Error(`Mutation target must be a regular file: ${path}`);
      }

      const sourceLines = originalContent.split("\n");
      const firstTask = phase.model.tasks[0];
      const sectionLines = sourceLines.slice(0, firstTask?.line);
      const tasksLine = sectionLines
        .reverse()
        .find((line) => /^ *tasks\s*$/.test(line));
      const tasksIndentation = tasksLine?.match(/^ */)?.[0].length ?? 0;
      const taskIndentation = firstTask
        ? sourceLines[firstTask.line - 1]!.match(/^ */)![0].length
        : tasksIndentation + 4;
      const indentationWidth = taskIndentation - tasksIndentation;
      const taskSource = buildTaskSource(
        id,
        fields,
        files,
        taskIndentation,
        indentationWidth,
      ).trimEnd();
      const nextTask = phase.model.tasks.find(
        (task) => compareTaskIds(id, task.id) < 0,
      );
      let rawContent: string;
      if (nextTask) {
        const lines = originalContent.split("\n");
        const insertionLine = nextTask.line - 1;
        const before = lines.slice(0, insertionLine).join("\n").trimEnd();
        const afterLines = lines.slice(insertionLine);
        while (afterLines[0]?.trim() === "") afterLines.shift();
        const after = afterLines.join("\n");
        const separator = phase.model.tasks.some(
          (task) => task.line < nextTask.line,
        )
          ? "\n\n"
          : "\n";
        rawContent = `${before}${separator}${taskSource}\n\n${after}`;
      } else {
        const separator = phase.model.tasks.length === 0 ? "\n" : "\n\n";
        rawContent = `${originalContent.trimEnd()}${separator}${taskSource}\n`;
      }
      const { parsed, entry } = parsedPhaseEntry(path, rawContent, observer);
      const content = parsed.formatted ?? rawContent;
      const proposed = {
        ...discovery,
        phases: discovery.phases.map((candidate) =>
          candidate.path === path ? entry : candidate,
        ),
      };
      const diagnostics = artifactDiagnostics(proposed, index.diagnostics);

      return {
        changes: [{ path, expected: originalContent, content }],
        assertReadSnapshot: index.assertUnchanged,
        validate: async () => {
          if (parsed.diagnostics.length) {
            refuseWithDiagnostics(entry.diagnostics);
          }
          if (diagnostics.length) refuseWithDiagnostics(diagnostics);
        },
        postcondition: async (_mutationContext, transaction) => {
          if (
            !transaction.preview.some(
              (change) => change.path === path && change.action === "update",
            )
          ) {
            throw new Error(`Create postcondition failed for ${path}.`);
          }
          return { id, path, cleanupWarnings: transaction.cleanupWarnings };
        },
      };
    },
    mutationObserver ? { observer: mutationObserver } : undefined,
  );
}

function stringFlag(
  name: string,
  metavar: string,
  description: string,
  required: boolean,
): Flag.Flag<Option.Option<string>> {
  const base = Flag.string(name).pipe(
    Flag.withMetavar(metavar),
    Flag.withDescription(description),
  );
  if (required) {
    return Flag.between<string>(
      1,
      1,
    )(base).pipe(
      Flag.map((items): Option.Option<string> => Option.some(items[0]!)),
    );
  }
  return Flag.between<string>(
    0,
    1,
  )(base).pipe(
    Flag.map((items): Option.Option<string> => Option.fromNullishOr(items[0])),
  );
}

function createFlags(kind: Kind, jsonHelp: boolean) {
  const phase = stringFlag(
    "phase",
    "PHASE_ID",
    "Required existing phase that owns the new task.",
    kind === "task" && !jsonHelp,
  );
  const file = Flag.atLeast(
    Flag.string("file").pipe(
      Flag.withMetavar("FIELD=PATH|-"),
      Flag.withDescription(
        "Read optional task description or acceptance text from a file or stdin.",
      ),
    ),
    0,
  );
  return {
    epic: stringFlag(
      "epic",
      "EPIC_ID",
      `Required Epic that owns the new ${kind}.`,
      !jsonHelp,
    ),
    phase: kind === "phase" ? Flag.withHidden(phase) : phase,
    id: Flag.string("id").pipe(
      Flag.withMetavar("ID"),
      Flag.withDescription(
        `Optional requested ${kind} identifier; generated automatically if omitted.`,
      ),
      Flag.atMost(1),
      Flag.map((values) => Option.fromNullishOr(values[0])),
    ),
    set: Flag.atLeast(
      Flag.string("set").pipe(
        Flag.withMetavar("FIELD=VALUE"),
        Flag.withDescription(
          kind === "phase"
            ? "Set phase fields; title is required."
            : "Set task fields; title, status, and priority are required.",
        ),
      ),
      jsonHelp ? 0 : 1,
    ),
    file: kind === "phase" ? Flag.withHidden(file) : file,
  };
}

function handleCreate(
  kind: Kind,
  input: CreateOptions,
  options: WorkflowOptions,
  state: CliExecutionState,
  applicationService: WorkflowApplicationService,
): Effect.Effect<void> {
  if (versionOrHelp(options, state, () => createHelp(kind, options, state)))
    return Effect.void;
  const epicId = Option.getOrUndefined(input.epic);
  const phaseId = Option.getOrUndefined(input.phase);
  const requestedId = Option.getOrUndefined(input.id);
  if (epicId === undefined)
    return Effect.sync(() => failUsage(state, "--epic is required.", kind));
  if (!epicIdPattern.test(epicId)) {
    return Effect.sync(() =>
      failUsage(state, `Invalid Epic ID "${epicId}".`, kind),
    );
  }
  if (kind === "task" && phaseId === undefined) {
    return Effect.sync(() => failUsage(state, "--phase is required.", kind));
  }
  if (phaseId !== undefined && !phaseIdPattern.test(phaseId)) {
    return Effect.sync(() =>
      failUsage(state, `Invalid phase ID "${phaseId}".`, kind),
    );
  }
  if (kind === "phase" && phaseId !== undefined) {
    return Effect.sync(() =>
      failUsage(state, "--phase is only valid for task creation.", kind),
    );
  }
  const idPattern = kind === "phase" ? phaseIdPattern : taskIdPattern;
  if (requestedId !== undefined && !idPattern.test(requestedId)) {
    return Effect.sync(() =>
      failUsage(state, `Invalid ${kind} ID "${requestedId}".`, kind),
    );
  }

  const setters = parseFieldEntries(input.set, "set");
  const fileFlags = parseFieldEntries(input.file, "file");
  const fields = setters.values;
  const files = fileFlags.values;
  if (setters.errors.length || fileFlags.errors.length) {
    return Effect.sync(() =>
      failUsage(state, [...setters.errors, ...fileFlags.errors][0]!, kind),
    );
  }
  const allowedSet =
    kind === "phase"
      ? new Set(["title"])
      : new Set([
          "title",
          "status",
          "priority",
          "labels",
          "work_type",
          "assignee",
          "defer_until",
          "parent",
          "blocked_by",
          "derives_from",
          "satisfies",
        ]);
  const invalidSet = [...fields.keys()].find((field) => !allowedSet.has(field));
  if (invalidSet) {
    return Effect.sync(() =>
      failUsage(
        state,
        `Field ${invalidSet} is not valid for ${kind} creation.`,
        kind,
      ),
    );
  }
  const allowedFile =
    kind === "task"
      ? new Set(["description", "acceptance"])
      : new Set<string>();
  const invalidFile = [...files.keys()].find(
    (field) => !allowedFile.has(field),
  );
  if (invalidFile) {
    return Effect.sync(() =>
      failUsage(
        state,
        `File field ${invalidFile} is not valid for ${kind} creation.`,
        kind,
      ),
    );
  }
  if (
    files.size > 1 &&
    [...files.values()].filter((value) => value === "-").length > 1
  ) {
    return Effect.sync(() =>
      failUsage(state, "stdin can be used by only one --file field.", kind),
    );
  }
  const missing =
    kind === "phase"
      ? [...(!fields.has("title") ? ["title"] : [])]
      : [
          ...(!fields.has("title") ? ["title"] : []),
          ...(!fields.has("status") ? ["status"] : []),
          ...(!fields.has("priority") ? ["priority"] : []),
        ];
  if (missing.length) {
    const message =
      missing.length === 1
        ? `${missing[0]} is required.`
        : `${missing.join(", ")} are required.`;
    return Effect.sync(() => failUsage(state, message, kind));
  }

  const rootFlag = Option.getOrUndefined(options.root);
  if (rootFlag === "")
    return Effect.sync(() =>
      failUsage(state, "--root requires a directory path.", kind),
    );
  const root = resolve(rootFlag ?? process.cwd());
  return Effect.tryPromise({
    try: async () => {
      const fileContents = new Map<string, string>();
      for (const [field, value] of files)
        fileContents.set(field, await readFieldFile(value));
      const request: WorkflowCreateRequest =
        kind === "phase"
          ? {
              version: 1,
              op: "write.create.phase",
              root,
              input: {
                epicId,
                ...(requestedId === undefined ? {} : { id: requestedId }),
                title: fields.get("title")!,
              },
            }
          : {
              version: 1,
              op: "write.create.task",
              root,
              input: {
                epicId,
                phaseId: phaseId!,
                ...(requestedId === undefined ? {} : { id: requestedId }),
                fields: Object.assign(
                  {
                    title: fields.get("title")!,
                    status: fields.get("status")!,
                    priority: fields.get("priority")!,
                  },
                  Object.fromEntries(fields),
                ),
                files: Object.fromEntries(fileContents),
              },
            };
      return applicationService.execute(request);
    },
    catch: (error) => error,
  }).pipe(
    Effect.match({
      onFailure: (error) => {
        if (error instanceof CreateRefusal) {
          writeCreateRefusalToStderr(error);
          state.exitCode = 1;
          return;
        }
        process.stderr.write(
          `${error instanceof Error ? error.message : String(error)}\n`,
        );
        state.exitCode = 1;
      },
      onSuccess: (result) => {
        if (!result.ok) {
          if (result.error.code === "WRITE_REFUSED") {
            writeCreateRefusalToStderr(result.error);
          } else {
            process.stderr.write(`${result.error.message}\n`);
          }
          state.exitCode = 1;
          return;
        }
        const { id, path, cleanupWarnings } = result.data;
        const warningFields =
          cleanupWarnings.length === 0
            ? {}
            : options.json
              ? { warnings: cleanupWarnings }
              : {};
        if (!options.json) {
          for (const warning of cleanupWarnings)
            process.stderr.write(`Warning: ${warning}\n`);
        }
        const resultId = id;
        writeWorkflowResult(
          {
            ok: true,
            command: `create ${kind}`,
            id: resultId,
            path,
            ...warningFields,
          },
          {
            json: options.json,
            human: `Created ${kind} ${resultId} at ${path}.\n`,
          },
        );
        state.exitCode = 0;
      },
    }),
  );
}

function makeCreateCommand(
  kind: Kind,
  state: CliExecutionState,
  applicationService: WorkflowApplicationService,
  jsonHelp: boolean,
) {
  return Command.make(kind, createFlags(kind, jsonHelp), (input) =>
    Effect.gen(function* () {
      const options = yield* workflow;
      yield* handleCreate(kind, input, options, state, applicationService);
    }),
  ).pipe(
    Command.withDescription(
      kind === "phase"
        ? "Create a phase inside an existing epic."
        : "Create a task inside an existing phase.",
    ),
    Command.withExamples(
      kind === "phase"
        ? [
            {
              command:
                "workflow create phase --epic Rebuild --id P2 --set title=Implementation",
              description: "Add a phase to an existing epic.",
            },
          ]
        : [
            {
              command:
                "workflow create task --epic Rebuild --phase P1 --set title=Implement --set status=open --set priority=high",
              description: "Add a task to an existing phase.",
            },
          ],
    ),
  );
}

export function makeCreatePhaseCommand(
  state: CliExecutionState,
  applicationService: WorkflowApplicationService,
  jsonHelp = false,
) {
  return makeCreateCommand("phase", state, applicationService, jsonHelp);
}

export function makeCreateTaskCommand(
  state: CliExecutionState,
  applicationService: WorkflowApplicationService,
  jsonHelp = false,
) {
  return makeCreateCommand("task", state, applicationService, jsonHelp);
}
