import { resolve } from "node:path";

import { Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/unstable/cli";

import type { FileTransactionOptions } from "../../file-transaction.js";
import type {
  WorkflowApplicationService,
  WorkflowRequest,
} from "../../workflow-application.js";
import { formatWorkflowError } from "../repair-format.js";
import {
  cleanupRepairUsage,
  formatRepairUsage,
  indexRepairUsage,
  migrateRepairUsage,
  repairUsage,
  usageError,
  versionOrHelp,
  workflow,
  writeHelpResult,
  writeWorkflowResult,
} from "../context.js";
import type { CliExecutionState, WorkflowOptions } from "../context.js";

const repairDescription = "Repair derived workflow repository files.";
const formatDescription =
  "Format workflow artifacts using the repository's formatting rules.";
const formatPathDescription =
  "Limit formatting to one artifact path relative to the repository root.";
const formatIndentWidthDescription =
  "Set indentation to 2 or 4 spaces (default: 4).";
const formatExamples = [
  {
    command: "workflow repair format --check --root ./repo",
    description: "Check formatting without writing files.",
  },
  {
    command: "workflow repair format --write --indent-width 2 --root ./repo",
    description: "Write formatted artifacts with two-space indentation.",
  },
] as const;
const indexDescription = "Rebuild spec.index from repository artifacts.";
const indexExamples = [
  {
    command: "workflow repair index --dry-run --root ./repo",
    description: "Preview the index changes.",
  },
  {
    command: "workflow repair index --root ./repo",
    description: "Write the rebuilt index.",
  },
] as const;
const cleanupDescription = "Remove eligible tombstone task artifacts.";
const cleanupExamples = [
  {
    command: "workflow repair cleanup --dry-run --root ./repo",
    description: "Preview tombstones eligible for removal.",
  },
] as const;
const migrateDescription = "Migrate legacy workflow references.";
const migrateSpecRefsDescription =
  "Replace legacy spec references with canonical references.";
const migrateSpecRefsExamples = [
  {
    command: "workflow repair migrate spec-refs --dry-run --root ./repo",
    description: "Preview canonical reference updates.",
  },
] as const;

function commandHelp(
  usage: string,
  description: string,
  parameters: readonly string[],
  examples: ReadonlyArray<{
    readonly command: string;
    readonly description: string;
  }>,
): string {
  return [
    usage,
    "",
    `Description: ${description}`,
    ...parameters,
    "",
    "Examples:",
    ...examples.map(
      ({ command, description: exampleDescription }) =>
        `  ${command} — ${exampleDescription}`,
    ),
    "",
  ].join("\n");
}

export interface RepairCommandServices {
  readonly transactionOptions?: Pick<FileTransactionOptions, "removeBackup">;
  readonly assertIndexReadSnapshot?: () => Promise<void>;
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

function repairHelp(
  options: { readonly json: boolean },
  state: CliExecutionState,
): void {
  state.exitCode = writeHelpResult(
    {
      ok: true,
      command: "repair help",
      subcommands: ["format", "index", "cleanup", "migrate"],
    },
    options,
    commandHelp(repairUsage, repairDescription, [], formatExamples.slice(0, 1)),
  );
}

function repairHandler(options: WorkflowOptions, state: CliExecutionState) {
  return Effect.sync(() => {
    if (versionOrHelp(options, state, () => repairHelp(options, state))) return;
    state.exitCode = usageError(repairUsage);
  });
}

function formatHelp(options: WorkflowOptions, state: CliExecutionState): void {
  const usage = formatRepairUsage.slice("Usage: ".length);
  state.exitCode = writeHelpResult(
    { ok: true, command: "repair format help", usage },
    options,
    commandHelp(
      formatRepairUsage,
      formatDescription,
      [
        `Argument: path — ${formatPathDescription}`,
        `Option: --check — Report formatting differences without writing files.`,
        `Option: --write — Write formatted artifacts to the repository.`,
        `Option: --indent-width <2|4> — ${formatIndentWidthDescription}`,
      ],
      formatExamples,
    ),
  );
}

function indexHelp(options: WorkflowOptions, state: CliExecutionState): void {
  const usage = indexRepairUsage.slice("Usage: ".length);
  state.exitCode = writeHelpResult(
    { ok: true, command: "repair index help", usage },
    options,
    commandHelp(
      indexRepairUsage,
      indexDescription,
      ["Option: --dry-run — Show planned index changes without writing."],
      indexExamples,
    ),
  );
}

function cleanupHelp(options: WorkflowOptions, state: CliExecutionState): void {
  const usage = cleanupRepairUsage.slice("Usage: ".length);
  state.exitCode = writeHelpResult(
    { ok: true, command: "repair cleanup help", usage },
    options,
    commandHelp(
      cleanupRepairUsage,
      cleanupDescription,
      [
        "Option: --dry-run — Preview eligible tombstones without removing them.",
      ],
      cleanupExamples,
    ),
  );
}

function migrateHelp(options: WorkflowOptions, state: CliExecutionState): void {
  state.exitCode = writeHelpResult(
    {
      ok: true,
      command: "repair migrate help",
      subcommands: ["spec-refs"],
    },
    options,
    commandHelp(
      "Usage: workflow repair migrate <spec-refs> ...",
      migrateDescription,
      [],
      migrateSpecRefsExamples,
    ),
  );
}

function migrateSpecRefsHelp(
  options: WorkflowOptions,
  state: CliExecutionState,
): void {
  const usage = migrateRepairUsage.slice("Usage: ".length);
  state.exitCode = writeHelpResult(
    { ok: true, command: "repair migrate spec-refs help", usage },
    options,
    commandHelp(
      migrateRepairUsage,
      migrateSpecRefsDescription,
      ["Option: --dry-run — Preview reference changes without writing."],
      migrateSpecRefsExamples,
    ),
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
            command: "repair cleanup",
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
            command: "repair migrate spec-refs",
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
            command: "repair format",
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

function indexRepairHandler(
  input: { readonly dryRun: boolean },
  options: WorkflowOptions,
  state: CliExecutionState,
  applicationService: WorkflowApplicationService,
): Effect.Effect<void> {
  if (versionOrHelp(options, state, () => indexHelp(options, state)))
    return Effect.void;
  const rootFlag = Option.getOrUndefined(options.root);
  if (rootFlag === "") {
    return Effect.sync(() => {
      state.exitCode = usageError("--root requires a directory path.");
    });
  }

  const rootDirectory = resolve(rootFlag ?? process.cwd());
  const request: Extract<WorkflowRequest, { readonly op: "repair.index" }> = {
    version: 1,
    op: "repair.index",
    root: rootDirectory,
    input: { dryRun: input.dryRun },
  };
  return Effect.tryPromise({
    try: async () => {
      const result = await applicationService.execute(request);
      if (result.op !== "repair.index") {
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
        const ok = result.diagnostics.length === 0;
        const warningFields = cleanupWarningFields(
          result.cleanupWarnings,
          options,
        );
        const human = ok
          ? result.written
            ? `Updated spec.index with ${result.paths.length} ${result.paths.length === 1 ? "path" : "paths"}.\n`
            : input.dryRun && result.preview.length > 0
              ? `Would ${result.preview[0]!.action === "create" ? "create" : "update"} spec.index with ${result.paths.length} ${result.paths.length === 1 ? "path" : "paths"}.\n`
              : "spec.index is up to date.\n"
          : `Index repair found ${result.diagnostics.length} ${result.diagnostics.length === 1 ? "diagnostic" : "diagnostics"}:\n${result.diagnostics
              .map(
                ({ filePath, line, code, message }) =>
                  `${filePath}:${line}: ${code}: ${message}`,
              )
              .join("\n")}\n`;
        writeWorkflowResult(
          {
            ok,
            command: "repair index",
            paths: result.paths,
            written: result.written,
            ...(input.dryRun ? { preview: result.preview } : {}),
            ...(result.diagnostics.length > 0
              ? { diagnostics: result.diagnostics }
              : {}),
            ...warningFields,
          },
          { json: options.json, human },
        );
        state.exitCode = ok ? 0 : 1;
      },
    }),
  );
}

export function makeRepairCommand(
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

  const repairIndex = Command.make(
    "index",
    {
      dryRun: Flag.boolean("dry-run").pipe(
        Flag.withDescription("Show planned index changes without writing."),
        Flag.withDefault(false),
      ),
    },
    (input) =>
      Effect.gen(function* () {
        const options = yield* workflow;
        yield* indexRepairHandler(input, options, state, applicationService);
      }),
  ).pipe(
    Command.withDescription(indexDescription),
    Command.withExamples(indexExamples),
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

  const repairMigrate = Command.make("migrate", {}, () =>
    Effect.gen(function* () {
      const options = yield* workflow;
      if (versionOrHelp(options, state, () => migrateHelp(options, state)))
        return;
      state.exitCode = usageError(
        "Usage: workflow repair migrate <spec-refs> ...",
      );
    }),
  ).pipe(
    Command.withDescription(migrateDescription),
    Command.withExamples(migrateSpecRefsExamples),
    Command.withSubcommands([repairMigrateSpecRefs]),
  );

  return Command.make("repair", {}, () =>
    Effect.gen(function* () {
      const options = yield* workflow;
      yield* repairHandler(options, state);
    }),
  ).pipe(
    Command.withDescription(repairDescription),
    Command.withExamples(formatExamples.slice(0, 1)),
    Command.withSubcommands([
      repairFormat,
      repairIndex,
      repairCleanup,
      repairMigrate,
    ]),
  );
}
