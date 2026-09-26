import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Console, Effect, Option } from "effect";
import { Argument, CliConfig, CliError, Command, Flag } from "effect/unstable/cli";

import { checkRepository } from "./repository-check.js";

const packageJson = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { readonly version: string };

export const workflowFamilies = ["check", "write", "query", "repair", "data"] as const;
type WorkflowFamily = (typeof workflowFamilies)[number];

export interface WorkflowCommandResult {
  readonly ok: boolean;
  readonly command: string;
  readonly [key: string]: unknown;
}

interface WorkflowOptions {
  readonly json: boolean;
  readonly root: Option.Option<string>;
  readonly help: boolean;
  readonly version: boolean;
}

interface CliExecutionState {
  exitCode: number;
}

export class WorkflowUsageError extends Error {
  override readonly name = "WorkflowUsageError";
}

const helpText =
  "Usage: workflow <check|write|query|repair|data> [arguments] [--json] [--root <dir>]\n" +
  "Families: check, write, query, repair, data\n";

const checkUsage = "Usage: workflow check [path] [--json] [--root <dir>]";
const repairUsage = "Usage: workflow repair <format|index> ...";
const formatRepairUsage =
  "Usage: workflow repair format [path] [--check|--write] [--json] [--root <dir>]";
const indexRepairUsage = "Usage: workflow repair index [--dry-run] [--json] [--root <dir>]";

/** Write one command result according to the shared human or JSON stdout contract. */
export function writeWorkflowResult(
  result: WorkflowCommandResult,
  options: { readonly json: boolean; readonly human: string },
): void {
  process.stdout.write(options.json ? `${JSON.stringify(result)}\n` : options.human);
}

function usageError(message?: string, usage = helpText): number {
  if (message) process.stderr.write(`${message}\n`);
  process.stderr.write(usage);
  return 2;
}

function writeVersion(): void {
  process.stdout.write(`workflow v${packageJson.version}\n`);
}

function writeHelpResult(
  result: WorkflowCommandResult,
  options: Pick<WorkflowOptions, "json">,
  human: string,
): number {
  writeWorkflowResult(result, { json: options.json, human });
  return 0;
}

function rootHelp(options: WorkflowOptions, state: CliExecutionState): void {
  state.exitCode = writeHelpResult(
    { ok: true, command: "help", families: workflowFamilies },
    options,
    helpText,
  );
}

function checkHelp(options: WorkflowOptions, state: CliExecutionState): void {
  const usage = checkUsage.slice("Usage: ".length);
  state.exitCode = writeHelpResult(
    { ok: true, command: "check help", usage },
    options,
    `${checkUsage}\n`,
  );
}

function repairHelp(options: WorkflowOptions, state: CliExecutionState): void {
  state.exitCode = writeHelpResult(
    { ok: true, command: "repair help", subcommands: ["format", "index"] },
    options,
    `${repairUsage}\n`,
  );
}

function versionOrHelp(
  options: WorkflowOptions,
  state: CliExecutionState,
  help: (() => void) | undefined,
): boolean {
  if (options.help && help) {
    help();
    return true;
  }
  if (options.version) {
    writeVersion();
    state.exitCode = 0;
    return true;
  }
  return false;
}

function uniqueSwitch(name: string, alias?: string): Flag.Flag<boolean> {
  const flag = Flag.boolean(name);
  const aliased = alias ? flag.pipe(Flag.withAlias(alias)) : flag;
  return aliased.pipe(
    Flag.atMost(1),
    Flag.map((values) => values.length > 0),
  );
}

const sharedFlags = {
  json: uniqueSwitch("json"),
  root: Flag.string("root").pipe(
    Flag.atMost(1),
    Flag.map((values) => Option.fromNullishOr(values[0])),
  ),
  help: uniqueSwitch("help", "h"),
  version: uniqueSwitch("version", "v"),
};

const workflow = Command.make("workflow").pipe(Command.withSharedFlags(sharedFlags));

function rootHandler(options: WorkflowOptions, state: CliExecutionState): Effect.Effect<void> {
  return Effect.sync(() => {
    if (versionOrHelp(options, state, () => rootHelp(options, state))) return;
    state.exitCode = usageError();
  });
}

function checkHandler(
  input: { readonly path: Option.Option<string> },
  options: WorkflowOptions,
  state: CliExecutionState,
): Effect.Effect<void, never> {
  if (versionOrHelp(options, state, () => checkHelp(options, state))) return Effect.void;

  const rootFlag = Option.getOrUndefined(options.root);
  const positionalPath = Option.getOrUndefined(input.path);
  if (rootFlag === "") {
    return Effect.sync(() => {
      state.exitCode = usageError("--root requires a directory path.");
    });
  }
  if (rootFlag !== undefined && positionalPath !== undefined) {
    return Effect.sync(() => {
      state.exitCode = usageError(checkUsage, helpText);
    });
  }

  const rootDirectory = resolve(rootFlag ?? positionalPath ?? process.cwd());
  return Effect.tryPromise({
    try: () => checkRepository(rootDirectory),
    catch: (error) => error,
  }).pipe(
    Effect.match({
      onFailure: (error) => {
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
        state.exitCode = 1;
      },
      onSuccess: (check) => {
        const result = {
          ok: check.ok,
          command: "check",
          root: rootDirectory,
          diagnostics: check.diagnostics,
        };
        const human = check.diagnostics.length
          ? `Repository check found ${check.diagnostics.length} ${check.diagnostics.length === 1 ? "diagnostic" : "diagnostics"}:\n${check.diagnostics
              .map(
                ({ filePath, line, code, message }) => `${filePath}:${line}: ${code}: ${message}`,
              )
              .join("\n")}\n`
          : "Repository is valid.\n";
        writeWorkflowResult(result, { json: options.json, human });
        state.exitCode = check.ok ? 0 : 1;
      },
    }),
  );
}

function repairHandler(options: WorkflowOptions, state: CliExecutionState): Effect.Effect<void> {
  return Effect.sync(() => {
    if (versionOrHelp(options, state, () => repairHelp(options, state))) return;
    state.exitCode = usageError(repairUsage, helpText);
  });
}

function repairFormatHandler(state: CliExecutionState): Effect.Effect<void> {
  return Effect.sync(() => {
    state.exitCode = usageError(formatRepairUsage, helpText);
  });
}

function repairIndexHandler(state: CliExecutionState): Effect.Effect<void> {
  return Effect.sync(() => {
    state.exitCode = usageError(indexRepairUsage, helpText);
  });
}

function unimplementedHandler(
  family: Exclude<WorkflowFamily, "check" | "repair">,
  options: WorkflowOptions,
  state: CliExecutionState,
): Effect.Effect<void> {
  return Effect.sync(() => {
    if (versionOrHelp(options, state, undefined)) return;
    process.stderr.write(`workflow ${family} is not implemented in this release stage.\n`);
    state.exitCode = 2;
  });
}

function workflowCommand(state: CliExecutionState) {
  const check = Command.make(
    "check",
    { path: Argument.optional(Argument.string("path")) },
    (input) =>
      Effect.gen(function* () {
        const options = yield* workflow;
        yield* checkHandler(input, options, state);
      }),
  ).pipe(Command.withDescription("Check repository artifacts and graph consistency."));

  const write = Command.make("write", {}, () =>
    Effect.gen(function* () {
      const options = yield* workflow;
      yield* unimplementedHandler("write", options, state);
    }),
  ).pipe(Command.withDescription("Create or edit workflow artifacts."));

  const query = Command.make("query", {}, () =>
    Effect.gen(function* () {
      const options = yield* workflow;
      yield* unimplementedHandler("query", options, state);
    }),
  ).pipe(Command.withDescription("Query workflow artifacts and relationships."));

  const repairFormat = Command.make(
    "format",
    {
      path: Argument.optional(Argument.string("path")),
      check: Flag.boolean("check").pipe(Flag.withDefault(false)),
      write: Flag.boolean("write").pipe(Flag.withDefault(false)),
    },
    () => repairFormatHandler(state),
  );

  const repairIndex = Command.make(
    "index",
    { dryRun: Flag.boolean("dry-run").pipe(Flag.withDefault(false)) },
    () => repairIndexHandler(state),
  );

  const repair = Command.make("repair", {}, () =>
    Effect.gen(function* () {
      const options = yield* workflow;
      yield* repairHandler(options, state);
    }),
  ).pipe(
    Command.withDescription("Repair derived repository files."),
    Command.withSubcommands([repairFormat, repairIndex]),
  );

  const data = Command.make("data", {}, () =>
    Effect.gen(function* () {
      const options = yield* workflow;
      yield* unimplementedHandler("data", options, state);
    }),
  ).pipe(Command.withDescription("Import and export workflow data."));

  return workflow.pipe(
    Command.withDescription("Inspect and manage workflow repositories."),
    Command.withHandler((options) => rootHandler(options, state)),
    Command.withSubcommands([check, write, query, repair, data]),
  );
}

function isShowHelp(error: unknown): error is CliError.ShowHelp {
  return CliError.isCliError(error) && error._tag === "ShowHelp";
}

function errorDetails(error: unknown): readonly CliError.NonShowHelpErrors[] {
  if (isShowHelp(error)) return error.errors;
  if (CliError.isCliError(error) && error._tag !== "ShowHelp") return [error];
  return [];
}

function commandPath(error: unknown): readonly string[] {
  return isShowHelp(error) ? error.commandPath : [];
}

function parseErrorMessage(error: CliError.NonShowHelpErrors | undefined): string | undefined {
  if (!error || error._tag !== "InvalidValue") return undefined;
  if (error.option === "root") {
    if (error.value === "") return "--root requires a directory path.";
    if (error.value.endsWith(" occurrences")) return "--root may be specified once.";
  }
  if (error.option === "json" && error.value.endsWith(" occurrences")) {
    return "--json may be specified once.";
  }
  if (error.option === "help" && error.value.endsWith(" occurrences")) {
    return "--help may be specified once.";
  }
  if (error.option === "version" && error.value.endsWith(" occurrences")) {
    return "--version may be specified once.";
  }
  return undefined;
}

function usageForPath(path: readonly string[], error: unknown): string {
  const family = path[1];
  if (family === "check") return `${checkUsage}\n${helpText}`;
  if (family === "repair") {
    if (path[2] === "format") return `${formatRepairUsage}\n${helpText}`;
    if (path[2] === "index") return `${indexRepairUsage}\n${helpText}`;
    const detail = errorDetails(error)[0];
    if (detail?._tag === "UnknownSubcommand") return `${repairUsage}\n${helpText}`;
  }
  return helpText;
}

function renderParseFailure(error: unknown, args: readonly string[]): number {
  const path = commandPath(error);
  const details = errorDetails(error);
  const first = details[0];
  const family = path[1] as WorkflowFamily | undefined;
  const message = parseErrorMessage(first);
  if (family === "write" || family === "query" || family === "data") {
    process.stderr.write(`workflow ${family} is not implemented in this release stage.\n`);
    return 2;
  }
  if (details.length === 0 && args[0] === "repair") {
    return usageError(repairUsage, helpText);
  }
  return usageError(message, message ? helpText : usageForPath(path, error));
}

const silentCliConsole: Console.Console = Object.assign(Object.create(console), {
  log: () => undefined,
  error: () => undefined,
});

/** Parse and dispatch the workflow CLI through the Effect v4 CLI command tree. */
export async function runWorkflowCli(args: readonly string[]): Promise<number> {
  const normalized = args[0] === "--" ? args.slice(1) : [...args];
  const state: CliExecutionState = { exitCode: 0 };
  const command = workflowCommand(state);
  const program = Command.runWith(command, {
    version: packageJson.version,
    renderErrors: false,
  })(normalized).pipe(
    Effect.match({
      onFailure: (error) => {
        state.exitCode = renderParseFailure(error, normalized);
      },
      onSuccess: () => undefined,
    }),
    Effect.provide(CliConfig.layer({ builtIns: [] })),
    Effect.provideService(Console.Console, silentCliConsole),
  );

  try {
    // rc.112 types reserve Node services for the optional wizard/completions actions.
    // This command tree disables built-ins and uses direct streams plus checkRepository.
    await Effect.runPromise(program as Effect.Effect<void, never>);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    state.exitCode = 1;
  }
  return state.exitCode;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  runWorkflowCli(process.argv.slice(2))
    .then((exitCode) => {
      process.exitCode = exitCode;
    })
    .catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
}
