import { resolve } from "node:path";

import { Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/unstable/cli";

import type { FileTransactionOptions } from "../../file-transaction.js";
import { repairSpecIndex } from "../../repository.js";
import { formatWorkflowError, formatWorkflowRepository } from "../repair-format.js";
import {
  formatRepairUsage,
  indexRepairUsage,
  repairUsage,
  usageError,
  versionOrHelp,
  workflow,
  writeHelpResult,
  writeWorkflowResult,
} from "../context.js";
import type { CliExecutionState, WorkflowOptions } from "../context.js";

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

function repairHelp(options: { readonly json: boolean }, state: CliExecutionState): void {
  state.exitCode = writeHelpResult(
    { ok: true, command: "repair help", subcommands: ["format", "index"] },
    options,
    `${repairUsage}\n`,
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
    `${formatRepairUsage}\n`,
  );
}

function indexHelp(options: WorkflowOptions, state: CliExecutionState): void {
  const usage = indexRepairUsage.slice("Usage: ".length);
  state.exitCode = writeHelpResult(
    { ok: true, command: "repair index help", usage },
    options,
    `${indexRepairUsage}\n`,
  );
}

function formatRepairHandler(
  input: {
    readonly path: Option.Option<string>;
    readonly check: boolean;
    readonly write: boolean;
  },
  options: WorkflowOptions,
  state: CliExecutionState,
  services: RepairCommandServices,
): Effect.Effect<void> {
  if (versionOrHelp(options, state, () => formatHelp(options, state))) return Effect.void;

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
  return Effect.tryPromise({
    try: () =>
      formatWorkflowRepository(rootDirectory, {
        path,
        write: input.write,
        ...("transactionOptions" in services
          ? { transactionOptions: services.transactionOptions }
          : {}),
      }),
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
        const warningFields = cleanupWarningFields(result.cleanupWarnings, options);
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
  services: RepairCommandServices,
): Effect.Effect<void> {
  if (versionOrHelp(options, state, () => indexHelp(options, state))) return Effect.void;
  const rootFlag = Option.getOrUndefined(options.root);
  if (rootFlag === "") {
    return Effect.sync(() => {
      state.exitCode = usageError("--root requires a directory path.");
    });
  }

  const rootDirectory = resolve(rootFlag ?? process.cwd());
  return Effect.tryPromise({
    try: () =>
      repairSpecIndex(rootDirectory, {
        dryRun: input.dryRun,
        ...("transactionOptions" in services
          ? { transactionOptions: services.transactionOptions }
          : {}),
        ...(services.assertIndexReadSnapshot === undefined
          ? {}
          : { assertReadSnapshot: services.assertIndexReadSnapshot }),
      }),
    catch: (error) => error,
  }).pipe(
    Effect.match({
      onFailure: (error) => {
        process.stderr.write(`${formatWorkflowError(error)}\n`);
        state.exitCode = 1;
      },
      onSuccess: (result) => {
        const ok = result.diagnostics.length === 0;
        const warningFields = cleanupWarningFields(result.cleanupWarnings, options);
        const human = ok
          ? result.written
            ? `Updated spec.index with ${result.paths.length} ${result.paths.length === 1 ? "path" : "paths"}.\n`
            : input.dryRun && result.preview.length > 0
              ? `Would ${result.preview[0]!.action === "create" ? "create" : "update"} spec.index with ${result.paths.length} ${result.paths.length === 1 ? "path" : "paths"}.\n`
              : "spec.index is up to date.\n"
          : `Index repair found ${result.diagnostics.length} ${result.diagnostics.length === 1 ? "diagnostic" : "diagnostics"}:\n${result.diagnostics
              .map(
                ({ filePath, line, code, message }) => `${filePath}:${line}: ${code}: ${message}`,
              )
              .join("\n")}\n`;
        writeWorkflowResult(
          {
            ok,
            command: "repair index",
            paths: result.paths,
            written: result.written,
            ...(input.dryRun ? { preview: result.preview } : {}),
            ...(result.diagnostics.length > 0 ? { diagnostics: result.diagnostics } : {}),
            ...warningFields,
          },
          { json: options.json, human },
        );
        state.exitCode = ok ? 0 : 1;
      },
    }),
  );
}

export function makeRepairCommand(state: CliExecutionState, services: RepairCommandServices = {}) {
  const repairFormat = Command.make(
    "format",
    {
      path: Argument.optional(Argument.string("path")),
      check: Flag.boolean("check").pipe(Flag.withDefault(false)),
      write: Flag.boolean("write").pipe(Flag.withDefault(false)),
    },
    (input) =>
      Effect.gen(function* () {
        const options = yield* workflow;
        yield* formatRepairHandler(input, options, state, services);
      }),
  );

  const repairIndex = Command.make(
    "index",
    { dryRun: Flag.boolean("dry-run").pipe(Flag.withDefault(false)) },
    (input) =>
      Effect.gen(function* () {
        const options = yield* workflow;
        yield* indexRepairHandler(input, options, state, services);
      }),
  );

  return Command.make("repair", {}, () =>
    Effect.gen(function* () {
      const options = yield* workflow;
      yield* repairHandler(options, state);
    }),
  ).pipe(
    Command.withDescription("Repair derived repository files."),
    Command.withSubcommands([repairFormat, repairIndex]),
  );
}
