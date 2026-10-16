import { isPrunedDirectory } from "../../repository-path-policy.js";
import { readFileSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { Effect, Option } from "effect";
import { Command, Flag } from "effect/unstable/cli";
import type { Command as CliCommand } from "effect/unstable/cli/Command";

import {
  executeRepositoryMutation,
  type RepositoryMutationObserver,
} from "../../repository-mutation.js";
import { buildRepositoryCheckResult } from "../../repository-check.js";
import type {
  RepositoryDiagnostic,
  RepositoryDiscovery,
} from "../../repository.js";
import {
  analyzeEpicArtifact,
  analyzePlanArtifact,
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
  createIdentityMismatchDiagnostic,
  writeCreateRefusalToStderr,
} from "../../workflow-create-errors.js";

import { validRepositoryPlanPath } from "../../workflow-create-validation.js";

const planUsage =
  "Usage: workflow create plan --id <id> --set title=<title> --file goal=<path|-> [--set status=<status>] [--path workflow/plans/.../ID.plan]";
const epicUsage =
  "Usage: workflow create epic --id <id> --set title=<title> --set status=<status> [--file description=<path|->]";
const identifierPattern = /^[A-Za-z][A-Za-z0-9_-]*$/;

type Kind = "plan" | "epic";

interface CreateOptions {
  readonly id: Option.Option<string>;
  readonly path?: Option.Option<string>;
  readonly set: readonly string[];
  readonly file: readonly string[];
}

interface ParsedFields {
  readonly values: ReadonlyMap<string, string>;
  readonly errors: readonly string[];
}

type SpecIndexPathSnapshot =
  | { readonly kind: "missing" }
  | { readonly kind: "other" }
  | {
      readonly kind: "file";
      readonly device: number;
      readonly inode: number;
      readonly mode: number;
      readonly bytes: Buffer;
    };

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

function usage(kind: Kind): string {
  return kind === "plan" ? planUsage : epicUsage;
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

function createSourceBlock(label: string, text: string): string {
  const normalized = text.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  const lines = normalized
    .split("\n")
    .map((line) => (line ? `        ${line}` : ""));
  return `    ${label}\n${lines.join("\n")}\n`;
}

function buildPlanSource(
  id: string,
  fields: ReadonlyMap<string, string>,
  goal: string,
): string {
  return (
    `plan ${id}\n` +
    `    title ${fields.get("title")}\n` +
    (fields.has("status") ? `    status ${fields.get("status")}\n` : "") +
    createSourceBlock("goal", goal)
  );
}

function buildEpicSource(
  id: string,
  fields: ReadonlyMap<string, string>,
  descriptionFile: string | undefined,
): string {
  const references = ["blocked_by", "derives_from"]
    .filter((field) => fields.has(field))
    .map((field) => `    ${field} ${fields.get(field)}\n`)
    .join("");
  const description =
    descriptionFile !== undefined
      ? createSourceBlock("description", descriptionFile)
      : fields.has("description")
        ? `    description ${fields.get("description")}\n`
        : "";
  return (
    `epic ${id}\n` +
    `    title ${fields.get("title")}\n` +
    `    status ${fields.get("status")}\n` +
    description +
    references
  );
}

function readStdin(): Promise<string> {
  return Promise.resolve(readFileSync(0, "utf8"));
}

function readFieldFile(value: string): Promise<string> {
  return value === "-" ? readStdin() : readFile(resolve(value), "utf8");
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

async function specIndexPathSnapshot(
  path: string,
): Promise<SpecIndexPathSnapshot> {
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

function sameSpecIndexSnapshot(
  actual: SpecIndexPathSnapshot,
  expected: SpecIndexPathSnapshot,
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
  const paths = discovery.specs.map(({ path: specPath }) => specPath);
  const expected = Buffer.from(
    paths.length ? `${paths.join("\n")}\n` : "",
    "utf8",
  );
  const snapshot = await specIndexPathSnapshot(path);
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
      if (!sameSpecIndexSnapshot(await specIndexPathSnapshot(path), snapshot)) {
        throw new Error(
          "Repository source changed after preflight: workflow/spec.index",
        );
      }
    },
  };
}

async function transactionDirectory(
  root: string,
  targetPath: string,
): Promise<readonly string[]> {
  const parent = dirname(targetPath).replaceAll("\\", "/");
  const parentAbsolute = resolve(root, ...parent.split("/"));
  try {
    const details = await lstat(parentAbsolute);
    if (details.isSymbolicLink() || !details.isDirectory()) {
      throw new Error(`Mutation parent must be a real directory: ${parent}`);
    }
    return [];
  } catch (error) {
    if (!isNodeError(error, "ENOENT")) throw error;
  }

  const grandparent = dirname(parent).replaceAll("\\", "/");
  const grandparentAbsolute = resolve(root, ...grandparent.split("/"));
  try {
    const details = await lstat(grandparentAbsolute);
    if (details.isSymbolicLink() || !details.isDirectory()) {
      throw new Error(
        `Mutation parent must be a real directory: ${grandparent}`,
      );
    }
  } catch (error) {
    if (isNodeError(error, "ENOENT")) {
      throw new Error(
        `Cannot create ${targetPath}: parent directory ${grandparent} must exist before the transaction.`,
      );
    }
    throw error;
  }
  return [parent];
}

async function planTransactionDirectories(
  root: string,
  targetPath: string,
): Promise<readonly string[]> {
  const segments = dirname(targetPath).split("/");
  const missing: string[] = [];
  for (let index = 1; index <= segments.length; index++) {
    const path = segments.slice(0, index).join("/");
    try {
      const details = await lstat(resolve(root, path));
      if (details.isSymbolicLink() || !details.isDirectory()) {
        throw new Error(`Mutation parent must be a real directory: ${path}`);
      }
    } catch (error) {
      if (!isNodeError(error, "ENOENT")) throw error;
      missing.push(path);
    }
  }
  return missing;
}

export async function createArtifact(
  kind: Kind,
  id: string,
  source: string,
  root: string,
  observer?: RepositoryMutationObserver,
  planPath?: string,
): Promise<{
  readonly path: string;
  readonly cleanupWarnings: readonly string[];
}> {
  if (
    kind === "plan" &&
    planPath !== undefined &&
    !validRepositoryPlanPath(planPath, id)
  ) {
    throw new Error(
      `Invalid plan path "${planPath}"; expected workflow/plans/.../${id}.plan.`,
    );
  }
  const path =
    kind === "plan"
      ? (planPath ?? `workflow/plans/${id}.plan`)
      : `workflow/tasks/${id}/epic.task`;
  if (isPrunedDirectory(path)) {
    throw new Error(`Artifact path is inside an ignored directory: ${path}`);
  }

  return executeRepositoryMutation(
    root,
    async (context) => {
      const discovery = context.checkedSnapshot.discovery;
      if (!context.checkedSnapshot.result.ok) {
        throw new CreateRefusal(
          undefined,
          context.checkedSnapshot.result.diagnostics,
        );
      }
      const index = await inspectSpecIndex(root, discovery);
      const existingDiagnostics = artifactDiagnostics(
        discovery,
        index.diagnostics,
      );
      if (existingDiagnostics.length) {
        throw new CreateRefusal(undefined, existingDiagnostics);
      }

      const existing =
        kind === "plan"
          ? discovery.plans.find(({ model }) => model.id === id)
          : discovery.epics.find(({ model }) => model.id === id);
      if (existing) {
        throw new CreateRefusal(
          `Conflict: ${kind === "plan" ? "plan" : "Epic"} ID ${id} already exists at ${existing.path}.`,
        );
      }

      const target = resolve(root, ...path.split("/"));
      if (kind === "epic" && (await pathExists(dirname(target)))) {
        throw new CreateRefusal(
          `Conflict: Epic path already exists at workflow/tasks/${id}.`,
        );
      }
      if (await pathExists(target)) {
        throw new CreateRefusal(
          `Conflict: ${kind} path already exists at ${path}.`,
        );
      }

      let proposed: RepositoryDiscovery;
      let content: string;
      if (kind === "plan") {
        const parsed = analyzePlanArtifact(source, path);
        if (parsed.model.id && parsed.model.id !== id) {
          throw new CreateRefusal(undefined, [
            createIdentityMismatchDiagnostic(
              "plan",
              path,
              id,
              parsed.model.id,
              parsed.model.line,
              parsed.layout.lines.find(
                ({ number }) => number === parsed.model.line,
              )?.span,
            ),
          ]);
        }
        content = parsed.diagnostics.length === 0 ? parsed.formatted! : source;
        proposed = {
          ...discovery,
          plans: [
            ...discovery.plans,
            {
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
          ],
        };
      } else {
        const parsed = analyzeEpicArtifact(source, path);
        const identityMismatch = parsed.diagnostics.find(
          ({ code }) => code === "EPIC_ID_PATH_MISMATCH",
        );
        if (identityMismatch) {
          throw new CreateRefusal(undefined, [
            {
              code: identityMismatch.code,
              filePath: path,
              line: identityMismatch.line,
              message: identityMismatch.message,
              ...(identityMismatch.start === undefined
                ? {}
                : { start: identityMismatch.start }),
              ...(identityMismatch.end === undefined
                ? {}
                : { end: identityMismatch.end }),
            },
          ]);
        }
        content = parsed.diagnostics.length === 0 ? parsed.formatted! : source;
        proposed = {
          ...discovery,
          epics: [
            ...discovery.epics,
            {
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
          ],
        };
      }

      const proposedDiagnostics = artifactDiagnostics(
        proposed,
        index.diagnostics,
      );
      const createDirectories = await (kind === "plan"
        ? planTransactionDirectories(root, path)
        : transactionDirectory(root, path));
      return {
        changes: [{ path, expected: null, content }],
        transactionOptions: { createDirectories },
        assertReadSnapshot: index.assertUnchanged,
        validate: async () => {
          if (proposedDiagnostics.length) {
            throw new CreateRefusal(undefined, proposedDiagnostics);
          }
        },
        postcondition: async (_mutationContext, transaction) => {
          if (
            !transaction.preview.some(
              (entry) => entry.path === path && entry.action === "create",
            )
          ) {
            throw new Error(`Create postcondition failed for ${path}.`);
          }
          return { path, cleanupWarnings: transaction.cleanupWarnings };
        },
      };
    },
    observer ? { observer } : undefined,
  );
}

function writeOptions(
  kind: Kind,
  state: CliExecutionState,
  applicationService: WorkflowApplicationService,
  jsonHelp = false,
) {
  const fields = {
    ...(kind === "plan"
      ? {
          path: stringFlag(
            "path",
            "PATH",
            "Optional repository-relative Plan path under workflow/plans.",
            false,
          ),
        }
      : {}),
    id: stringFlag(
      "id",
      "ID",
      `Required stable identifier for the new ${kind}.`,
      !jsonHelp,
    ),
    set: Flag.atLeast(
      Flag.string("set").pipe(
        Flag.withMetavar("FIELD=VALUE"),
        Flag.withDescription(
          kind === "plan"
            ? "Set plan fields; title is required."
            : "Set Epic fields; title and status are required.",
        ),
      ),
      jsonHelp ? 0 : 1,
    ),
    file: Flag.atLeast(
      Flag.string("file").pipe(
        Flag.withMetavar("FIELD=PATH|-"),
        Flag.withDescription(
          kind === "plan"
            ? "Read the required plan goal from a file or stdin."
            : "Read an optional Epic description from a file or stdin.",
        ),
      ),
      !jsonHelp && kind === "plan" ? 1 : 0,
    ),
  };
  return Command.make(kind, fields, (input) =>
    Effect.gen(function* () {
      const options = yield* workflow;
      yield* handleCreate(kind, input, options, state, applicationService);
    }),
  ).pipe(
    Command.withDescription(
      kind === "plan"
        ? "Create a plan artifact."
        : "Create an epic and its task directory.",
    ),
    Command.withExamples(
      kind === "plan"
        ? [
            {
              command:
                "workflow create plan --id Rebuild --set title=Rebuild --file goal=goal.md",
              description: "Create a plan from a goal file.",
            },
          ]
        : [
            {
              command:
                "workflow create epic --id Rebuild --set title=Rebuild --set status=in_progress",
              description: "Create an epic with its required fields.",
            },
          ],
    ),
  );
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
  const id = Option.getOrUndefined(input.id);
  const planPath =
    input.path === undefined ? undefined : Option.getOrUndefined(input.path);
  const setters = parseFieldEntries(input.set, "set");
  const files = parseFieldEntries(input.file, "file");
  const fields = setters.values;
  if (id === undefined)
    return Effect.sync(() => failUsage(state, "--id is required.", kind));
  if (!identifierPattern.test(id)) {
    return Effect.sync(() =>
      failUsage(
        state,
        `Invalid ${kind === "plan" ? "plan" : "Epic"} ID "${id}".`,
        kind,
      ),
    );
  }

  if (planPath !== undefined && !validRepositoryPlanPath(planPath, id)) {
    return Effect.sync(() =>
      failUsage(
        state,
        `Invalid plan path "${planPath}"; expected workflow/plans/.../${id}.plan.`,
        kind,
      ),
    );
  }

  const allowedSetFields =
    kind === "plan"
      ? new Set(["title", "status"])
      : new Set([
          "title",
          "status",
          "description",
          "blocked_by",
          "derives_from",
        ]);
  const invalidSet = [...fields.keys()].find(
    (field) => !allowedSetFields.has(field),
  );
  const allowedFileFields =
    kind === "plan" ? new Set(["goal"]) : new Set(["description"]);
  const invalidFile = [...files.values.keys()].find(
    (field) => !allowedFileFields.has(field),
  );
  if (setters.errors.length || files.errors.length) {
    return Effect.sync(() =>
      failUsage(state, [...setters.errors, ...files.errors][0]!, kind),
    );
  }
  if (invalidSet) {
    return Effect.sync(() =>
      failUsage(
        state,
        `Field ${invalidSet} is not valid for ${kind} creation.`,
        kind,
      ),
    );
  }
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
    kind === "epic" &&
    fields.has("description") &&
    files.values.has("description")
  ) {
    return Effect.sync(() =>
      failUsage(
        state,
        "description cannot be provided with both --set and --file.",
        kind,
      ),
    );
  }

  const missing = [
    ...(!fields.has("title") ? ["title"] : []),
    ...(kind === "epic" && !fields.has("status") ? ["status"] : []),
    ...(kind === "plan" && !files.values.has("goal") ? ["goal"] : []),
  ];
  if (missing.length) {
    const message =
      missing.length === 1
        ? `${missing[0]} is required.`
        : `${missing.join(" and ")} are required.`;
    return Effect.sync(() => failUsage(state, message, kind));
  }

  const rootFlag = Option.getOrUndefined(options.root);
  if (rootFlag === "") {
    return Effect.sync(() =>
      failUsage(state, "--root requires a directory path.", kind),
    );
  }
  const root = resolve(rootFlag ?? process.cwd());

  return Effect.tryPromise({
    try: async () => {
      const goal =
        kind === "plan"
          ? await readFieldFile(files.values.get("goal")!)
          : undefined;
      const description =
        kind === "epic" && files.values.has("description")
          ? await readFieldFile(files.values.get("description")!)
          : undefined;
      const source =
        kind === "plan"
          ? buildPlanSource(id, fields, goal!)
          : buildEpicSource(id, fields, description);
      const request: WorkflowCreateRequest =
        kind === "plan"
          ? {
              version: 1,
              op: "write.create.plan",
              root,
              input: {
                id,
                source,
                ...(planPath === undefined ? {} : { path: planPath }),
              },
            }
          : {
              version: 1,
              op: "write.create.epic",
              root,
              input: { id, source },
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
        const { id: resultId, path, cleanupWarnings } = result.data;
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

export function makeCreatePlanCommand(
  state: CliExecutionState,
  applicationService: WorkflowApplicationService,
  jsonHelp = false,
) {
  return writeOptions("plan", state, applicationService, jsonHelp);
}

export function makeCreateEpicCommand(
  state: CliExecutionState,
  applicationService: WorkflowApplicationService,
  jsonHelp = false,
) {
  return writeOptions("epic", state, applicationService, jsonHelp);
}

export function makeCreatePlanEpicCommand(
  state: CliExecutionState,
  applicationService: WorkflowApplicationService,
  additionalSubcommands: readonly CliCommand.Any[] = [],
  jsonHelp = false,
) {
  return Command.make("create", {}, () =>
    Effect.gen(function* () {
      const options = yield* workflow;
      if (
        versionOrHelp(options, state, () => {
          state.exitCode = writeHelpResult(
            {
              ok: true,
              command: "create help",
              usage: "workflow create <plan|epic|phase|task|spec> ...",
            },
            options,
            "Usage: workflow create <plan|epic|phase|task|spec> ...\n",
          );
        })
      ) {
        return;
      }
      state.exitCode = usageError(
        "Usage: workflow create <plan|epic|phase|task|spec> ...",
        "",
      );
    }),
  ).pipe(
    Command.withDescription(
      "Create a plan, epic, phase, task, or specification.",
    ),
    Command.withExamples([
      {
        command:
          "workflow create plan --id Rebuild --set title=Rebuild --file goal=goal.md",
        description: "Create a plan from a goal file.",
      },
      {
        command:
          "workflow create task --epic Rebuild --phase P1 --set title=Implement --set status=open --set priority=high",
        description: "Create a task in an existing phase.",
      },
    ]),
    Command.withSubcommands([
      makeCreatePlanCommand(state, applicationService, jsonHelp),
      makeCreateEpicCommand(state, applicationService, jsonHelp),
      ...additionalSubcommands,
    ]),
  );
}
