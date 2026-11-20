import { resolve } from "node:path";

import { Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/unstable/cli";

import type { FileTransactionOptions } from "../../file-transaction.js";
import type {
  WorkflowApplicationService,
  WorkflowRequest,
} from "../../workflow-application.js";
import { migrateDocs, type MigrateDocsResult } from "../../migrate-docs.js";
import { formatWorkflowError } from "../repair-format.js";
import {
  cleanupRepairUsage,
  formatRepairUsage,
  migrateDocsUsage,
  migrateRepairUsage,
  usageError,
  versionOrHelp,
  workflow,
  writeHelpResult,
  writeWorkflowResult,
} from "../context.js";
import type { CliExecutionState, WorkflowOptions } from "../context.js";
import { cmd, usage as usageLine } from "../program.js";

const formatDescription =
  "Format workflow artifacts using the repository's formatting rules.";
const formatPathDescription =
  "Limit formatting to one artifact path relative to the repository root.";
const formatIndentWidthDescription =
  "Set indentation to 2 or 4 spaces (default: 4).";
const formatExamples = [
  {
    command: cmd("format --check --root ./repo"),
    description: "Check formatting without writing files.",
  },
  {
    command: cmd("format --write --indent-width 2 --root ./repo"),
    description: "Write formatted artifacts with two-space indentation.",
  },
] as const;
const cleanupDescription = "Remove eligible tombstone task artifacts.";
const cleanupExamples = [
  {
    command: cmd("cleanup --dry-run --root ./repo"),
    description: "Preview tombstones eligible for removal.",
  },
] as const;
const migrateDescription = "Migrate legacy workflow references and documents.";
const migrateDocsDescription =
  "Give old Markdown files a kind, a name and a status, and rewrite their markers and links.";
const migrateDocsExamples = [
  {
    command: cmd("migrate docs --kind proposal --dry-run wiki/proposals"),
    description: "Preview converting the files of a folder into proposals.",
  },
] as const;
const migrateSpecRefsDescription =
  "Replace legacy spec references with canonical references.";
const migrateSpecRefsExamples = [
  {
    command: cmd("migrate spec-refs --dry-run --root ./repo"),
    description: "Preview canonical reference updates.",
  },
] as const;

export interface RepairCommandServices {
  readonly transactionOptions?: Pick<FileTransactionOptions, "removeBackup">;
}

function cleanupWarningFields(
  warnings: readonly string[],
  options: Pick<WorkflowOptions, "json">,
): { readonly warnings?: readonly string[] } {
  if (warnings.length === 0) return {};
  if (options.json) return { warnings };
  for (const warning of warnings) process.stderr.write(`Warning: ${warning}\n`);
  return {};
}

function stableDiagnosticFields(
  diagnostics: readonly {
    readonly code: string;
    readonly filePath: string;
    readonly line: number;
    readonly message: string;
  }[],
) {
  return diagnostics.map(({ code, filePath, line, message }) => ({
    code,
    filePath,
    line,
    message,
  }));
}

function formatHelp(options: WorkflowOptions, state: CliExecutionState): void {
  const usage = formatRepairUsage.slice("Usage: ".length);
  state.exitCode = writeHelpResult(
    { ok: true, command: "format help", usage },
    options,
    `${formatRepairUsage}\n`,
  );
}

function cleanupHelp(options: WorkflowOptions, state: CliExecutionState): void {
  const usage = cleanupRepairUsage.slice("Usage: ".length);
  state.exitCode = writeHelpResult(
    { ok: true, command: "cleanup help", usage },
    options,
    `${cleanupRepairUsage}\n`,
  );
}

function migrateHelp(options: WorkflowOptions, state: CliExecutionState): void {
  state.exitCode = writeHelpResult(
    {
      ok: true,
      command: "migrate help",
      subcommands: ["spec-refs", "docs"],
    },
    options,
    `${usageLine("migrate <spec-refs|docs> ...")}\n`,
  );
}

function migrateSpecRefsHelp(
  options: WorkflowOptions,
  state: CliExecutionState,
): void {
  const usage = migrateRepairUsage.slice("Usage: ".length);
  state.exitCode = writeHelpResult(
    { ok: true, command: "migrate spec-refs help", usage },
    options,
    `${migrateRepairUsage}\n`,
  );
}

function diagnosticHuman(
  label: string,
  diagnostics: readonly {
    readonly filePath: string;
    readonly line: number;
    readonly code: string;
    readonly message: string;
  }[],
): string {
  return `${label} found ${diagnostics.length} ${diagnostics.length === 1 ? "diagnostic" : "diagnostics"}:\n${diagnostics
    .map(
      ({ filePath, line, code, message }) =>
        `${filePath}:${line}: ${code}: ${message}`,
    )
    .join("\n")}\n`;
}

function cleanupRepairHandler(
  input: { readonly dryRun: boolean },
  options: WorkflowOptions,
  state: CliExecutionState,
  applicationService: WorkflowApplicationService,
): Effect.Effect<void> {
  if (versionOrHelp(options, state, () => cleanupHelp(options, state)))
    return Effect.void;
  const rootFlag = Option.getOrUndefined(options.root);
  if (rootFlag === "") {
    return Effect.sync(() => {
      state.exitCode = usageError("--root requires a directory path.");
    });
  }

  const rootDirectory = resolve(rootFlag ?? process.cwd());
  const request: Extract<WorkflowRequest, { readonly op: "repair.cleanup" }> = {
    version: 1,
    op: "repair.cleanup",
    root: rootDirectory,
    input: { dryRun: input.dryRun },
  };
  return Effect.tryPromise({
    try: async () => {
      const result = await applicationService.execute(request);
      if (result.op !== "repair.cleanup") {
        throw new Error(
          "Workflow repair service returned a mismatched result.",
        );
      }
      if ("error" in result) throw new Error(result.error.message);
      return { ...result.data, ok: result.ok };
    },
    catch: (error) => error,
  }).pipe(
    Effect.match({
      onFailure: (error) => {
        process.stderr.write(`${formatWorkflowError(error)}\n`);
        state.exitCode = 1;
      },
      onSuccess: (result) => {
        const ok = result.ok;
        const cleanupWarnings = result.cleanupWarnings ?? [];
        const warningFields = cleanupWarningFields(cleanupWarnings, options);
        const count = result.removedTaskCount ?? 0;
        const resultFields =
          result.cleanupWarnings === undefined
            ? {
                preview: result.preview,
                diagnostics: stableDiagnosticFields(result.diagnostics),
                written: result.written,
              }
            : {
                preview: result.preview,
                written: result.written,
                cleanupWarnings: result.cleanupWarnings,
                diagnostics: stableDiagnosticFields(result.diagnostics),
              };
        const human = ok
          ? result.written
            ? `Cleanup removed ${count} tombstone${count === 1 ? "" : "s"}.\n`
            : input.dryRun && count > 0
              ? `Would remove ${count} tombstone${count === 1 ? "" : "s"}.\n`
              : "No eligible tombstones to remove.\n"
          : diagnosticHuman("Cleanup", result.diagnostics);
        writeWorkflowResult(
          {
            ok,
            command: "cleanup",
            root: rootDirectory,
            ...resultFields,
            ...warningFields,
          },
          { json: options.json, human },
        );
        state.exitCode = ok ? 0 : 1;
      },
    }),
  );
}

function migrateSpecRefsHandler(
  input: { readonly dryRun: boolean },
  options: WorkflowOptions,
  state: CliExecutionState,
  applicationService: WorkflowApplicationService,
): Effect.Effect<void> {
  if (versionOrHelp(options, state, () => migrateSpecRefsHelp(options, state)))
    return Effect.void;
  const rootFlag = Option.getOrUndefined(options.root);
  if (rootFlag === "") {
    return Effect.sync(() => {
      state.exitCode = usageError("--root requires a directory path.");
    });
  }

  const rootDirectory = resolve(rootFlag ?? process.cwd());
  const request: Extract<
    WorkflowRequest,
    { readonly op: "repair.migrate.spec-refs" }
  > = {
    version: 1,
    op: "repair.migrate.spec-refs",
    root: rootDirectory,
    input: { dryRun: input.dryRun },
  };
  return Effect.tryPromise({
    try: async () => {
      const result = await applicationService.execute(request);
      if (result.op !== "repair.migrate.spec-refs") {
        throw new Error(
          "Workflow repair service returned a mismatched result.",
        );
      }
      if ("error" in result) throw new Error(result.error.message);
      return { ...result.data, ok: result.ok };
    },
    catch: (error) => error,
  }).pipe(
    Effect.match({
      onFailure: (error) => {
        process.stderr.write(`${formatWorkflowError(error)}\n`);
        state.exitCode = 1;
      },
      onSuccess: (result) => {
        const ok = result.ok;
        const { ok: _ok, ...resultOutput } = result;
        const warningFields = cleanupWarningFields(
          resultOutput.cleanupWarnings,
          options,
        );
        const changedFiles = resultOutput.preview.length;
        const human = ok
          ? result.written
            ? `Migrated spec references in ${changedFiles} ${changedFiles === 1 ? "file" : "files"}.\n`
            : input.dryRun && changedFiles > 0
              ? `Would migrate spec references in ${changedFiles} ${changedFiles === 1 ? "file" : "files"}.\n`
              : "Spec references are already migrated.\n"
          : diagnosticHuman("Spec-reference migration", result.diagnostics);
        writeWorkflowResult(
          {
            ok,
            command: "migrate spec-refs",
            root: rootDirectory,
            ...resultOutput,
            diagnostics: stableDiagnosticFields(resultOutput.diagnostics),
            ...warningFields,
          },
          { json: options.json, human },
        );
        state.exitCode = ok ? 0 : 1;
      },
    }),
  );
}

function migrateDocsHelp(options: WorkflowOptions, state: CliExecutionState): void {
  const usage = migrateDocsUsage.slice("Usage: ".length);
  state.exitCode = writeHelpResult(
    { ok: true, command: "migrate docs help", usage },
    options,
    `${migrateDocsUsage}\n`,
  );
}

function migrateDocsHuman(result: MigrateDocsResult, dryRun: boolean): string {
  const count = result.changes.length;
  const lines = [
    count === 0
      ? "Nothing to migrate."
      : `${dryRun ? "Would change" : "Changed"} ${count} ${count === 1 ? "file" : "files"}:`,
    ...result.changes.flatMap(({ path, from, edits }) => [
      `${from === undefined ? "" : `${from} -> `}${path}`,
      ...edits
        .filter(({ kind }) => kind !== "rename")
        .map(
          ({ kind, line, text }) =>
            `  ${kind}${line === undefined ? "" : ` line ${line}`}: ${text}`,
        ),
    ]),
    ...(result.reports.length === 0
      ? []
      : [
          `Left unchanged, or needs a hand (${result.reports.length}):`,
          ...result.reports.map(
            ({ filePath, line, message }) => `  ${filePath}:${line}: ${message}`,
          ),
        ]),
  ];
  return `${lines.join("\n")}\n`;
}

function migrateDocsHandler(
  input: {
    readonly kind: string;
    readonly paths: readonly string[];
    readonly dryRun: boolean;
  },
  options: WorkflowOptions,
  state: CliExecutionState,
): Effect.Effect<void> {
  if (versionOrHelp(options, state, () => migrateDocsHelp(options, state)))
    return Effect.void;
  const rootFlag = Option.getOrUndefined(options.root);
  if (rootFlag === "") {
    return Effect.sync(() => {
      state.exitCode = usageError("--root requires a directory path.");
    });
  }
  const rootDirectory = resolve(rootFlag ?? process.cwd());
  return Effect.tryPromise({
    try: () =>
      migrateDocs(rootDirectory, {
        kind: input.kind,
        paths: input.paths,
        dryRun: input.dryRun,
      }),
    catch: (error) => error,
  }).pipe(
    Effect.match({
      onFailure: (error) => {
        process.stderr.write(`${formatWorkflowError(error)}\n`);
        state.exitCode = 1;
      },
      onSuccess: (result) => {
        writeWorkflowResult(
          {
            ok: true,
            command: "migrate docs",
            root: rootDirectory,
            dryRun: input.dryRun,
            ...result,
          },
          { json: options.json, human: migrateDocsHuman(result, input.dryRun) },
        );
        state.exitCode = 0;
      },
    }),
  );
}

function formatRepairHandler(
  input: {
    readonly path: Option.Option<string>;
    readonly indentationWidth: readonly (2 | 4)[];
    readonly check: boolean;
    readonly write: boolean;
  },
  options: WorkflowOptions,
  state: CliExecutionState,
  applicationService: WorkflowApplicationService,
): Effect.Effect<void> {
  if (versionOrHelp(options, state, () => formatHelp(options, state)))
    return Effect.void;

  if (input.check === input.write) {
    return Effect.sync(() => {
      state.exitCode = usageError(formatRepairUsage);
    });
  }
  const rootFlag = Option.getOrUndefined(options.root);
  if (rootFlag === "") {
    return Effect.sync(() => {
      state.exitCode = usageError("--root requires a directory path.");
    });
  }

  const rootDirectory = resolve(rootFlag ?? process.cwd());
  const path = Option.getOrUndefined(input.path);
  const indentationWidth = input.indentationWidth[0];
  const request: Extract<WorkflowRequest, { readonly op: "repair.format" }> = {
    version: 1,
    op: "repair.format",
    root: rootDirectory,
    input: {
      mode: input.write ? "write" : "check",
      ...(path === undefined ? {} : { path }),
      ...(indentationWidth === undefined ? {} : { indentationWidth }),
    },
  };
  return Effect.tryPromise({
    try: async () => {
      const result = await applicationService.execute(request);
      if (result.op !== "repair.format") {
        throw new Error(
          "Workflow repair service returned a mismatched result.",
        );
      }
      if ("error" in result) throw new Error(result.error.message);
      return result.data;
    },
    catch: (error) => error,
  }).pipe(
    Effect.match({
      onFailure: (error) => {
        process.stderr.write(`${formatWorkflowError(error)}\n`);
        state.exitCode = 1;
      },
      onSuccess: (result) => {
        const clean = result.files.length === 0;
        const ok = input.write || clean;
        const warningFields = cleanupWarningFields(
          result.cleanupWarnings,
          options,
        );
        const human = input.check
          ? clean
            ? "Selected workflow artifacts are formatted.\n"
            : `Formatting needed in ${result.files.length} ${result.files.length === 1 ? "file" : "files"}:\n${result.files.join("\n")}\n`
          : result.written
            ? `Formatted ${result.files.length} ${result.files.length === 1 ? "file" : "files"}.\n`
            : "No formatting changes needed.\n";
        writeWorkflowResult(
          {
            ok,
            command: "format",
            files: result.files,
            written: result.written,
            ...warningFields,
          },
          { json: options.json, human },
        );
        state.exitCode = ok ? 0 : 1;
      },
    }),
  );
}

export function makeRepairCommands(
  state: CliExecutionState,
  applicationService: WorkflowApplicationService,
) {
  const repairFormat = Command.make(
    "format",
    {
      path: Argument.optional(
        Argument.string("path").pipe(
          Argument.withDescription(formatPathDescription),
        ),
      ),
      indentationWidth: Flag.choiceWithValue("indent-width", [
        ["2", 2],
        ["4", 4],
      ] as const).pipe(
        Flag.atMost(1),
        Flag.map((values) => values),
        Flag.withDescription(formatIndentWidthDescription),
      ),
      check: Flag.boolean("check").pipe(
        Flag.withDescription(
          "Report formatting differences without writing files.",
        ),
        Flag.withDefault(false),
      ),
      write: Flag.boolean("write").pipe(
        Flag.withDescription("Write formatted artifacts to the repository."),
        Flag.withDefault(false),
      ),
    },
    (input) =>
      Effect.gen(function* () {
        const options = yield* workflow;
        yield* formatRepairHandler(input, options, state, applicationService);
      }),
  ).pipe(
    Command.withDescription(formatDescription),
    Command.withExamples(formatExamples),
  );

  const repairCleanup = Command.make(
    "cleanup",
    {
      dryRun: Flag.boolean("dry-run").pipe(
        Flag.withDescription(
          "Preview eligible tombstones without removing them.",
        ),
        Flag.withDefault(false),
      ),
    },
    (input) =>
      Effect.gen(function* () {
        const options = yield* workflow;
        yield* cleanupRepairHandler(input, options, state, applicationService);
      }),
  ).pipe(
    Command.withDescription(cleanupDescription),
    Command.withExamples(cleanupExamples),
  );

  const repairMigrateSpecRefs = Command.make(
    "spec-refs",
    {
      dryRun: Flag.boolean("dry-run").pipe(
        Flag.withDescription("Preview reference changes without writing."),
        Flag.withDefault(false),
      ),
    },
    (input) =>
      Effect.gen(function* () {
        const options = yield* workflow;
        yield* migrateSpecRefsHandler(
          input,
          options,
          state,
          applicationService,
        );
      }),
  ).pipe(
    Command.withDescription(migrateSpecRefsDescription),
    Command.withExamples(migrateSpecRefsExamples),
  );

  const repairMigrateDocs = Command.make(
    "docs",
    {
      kind: Flag.string("kind").pipe(
        Flag.withMetavar("KIND"),
        Flag.withDescription("The document kind to give the files."),
      ),
      dryRun: Flag.boolean("dry-run").pipe(
        Flag.withDescription("Preview changes without writing."),
        Flag.withDefault(false),
      ),
      paths: Argument.string("path").pipe(
        Argument.withMetavar("PATH"),
        Argument.withDescription(
          "A Markdown file or a folder under the records folder (repeatable).",
        ),
        Argument.atLeast(1),
      ),
    },
    (input) =>
      Effect.gen(function* () {
        const options = yield* workflow;
        yield* migrateDocsHandler(input, options, state);
      }),
  ).pipe(
    Command.withDescription(migrateDocsDescription),
    Command.withExamples(migrateDocsExamples),
  );

  const repairMigrate = Command.make("migrate", {}, () =>
    Effect.gen(function* () {
      const options = yield* workflow;
      if (versionOrHelp(options, state, () => migrateHelp(options, state)))
        return;
      state.exitCode = usageError(usageLine("migrate <spec-refs|docs> ..."));
    }),
  ).pipe(
    Command.withDescription(migrateDescription),
    Command.withExamples(migrateSpecRefsExamples),
    Command.withSubcommands([repairMigrateSpecRefs, repairMigrateDocs]),
  );

  return [repairFormat, repairCleanup, repairMigrate] as const;
}
