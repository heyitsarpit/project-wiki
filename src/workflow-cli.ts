#!/usr/bin/env node

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  Console,
  Effect,
  FileSystem,
  Layer,
  Path,
  Stdio,
  Terminal,
} from "effect";
import { CliConfig, CliError, CliOutput, Command } from "effect/unstable/cli";
import { ChildProcessSpawner } from "effect/unstable/process";

import { createSpecdWorkflowApplicationService } from "./specd-workflow-application.js";
import {
  createWorkflowApplicationService,
  encodeWorkflowResult,
  runWorkflowJsonProtocol,
} from "./workflow-application.js";
import type { WorkflowApplicationService } from "./workflow-application.js";
import { makeCheckCommand } from "./workflow-cli/commands/check.js";
import { makeDataCommands } from "./workflow-cli/commands/data.js";
import { makeInitCommand } from "./workflow-cli/commands/init.js";
import { makeLintCommand } from "./workflow-cli/commands/lint.js";
import { makeStatusCommand } from "./workflow-cli/commands/status.js";
import { makeBriefCommand } from "./workflow-cli/commands/brief.js";
import { makeQueryCommands } from "./workflow-cli/commands/query.js";
import { makeRepairCommands } from "./workflow-cli/commands/repair.js";
import { makeRunWriteCommands } from "./workflow-cli/commands/run-writes.js";
import type { RepairCommandServices } from "./workflow-cli/commands/repair.js";
import { makeWriteCommands } from "./workflow-cli/commands/write.js";
import type { WorkflowArtifactCodecObserver } from "./workflow-artifacts.js";
import {
  helpText,
  setJsonOutput,
  usageError,
  versionOrHelp,
  workflow,
  workflowHuman,
  workflowBuiltIns,
  workflowCommands,
  workflowVersion,
  writeHelpResult,
} from "./workflow-cli/context.js";
import type {
  CliExecutionState,
  WorkflowOptions,
} from "./workflow-cli/context.js";

export { workflowCommands } from "./workflow-cli/context.js";
export { writeWorkflowResult } from "./workflow-cli/context.js";
export type { WorkflowCommandResult } from "./workflow-cli/context.js";

export class WorkflowUsageError extends Error {
  override readonly name = "WorkflowUsageError";
}

function rootHelp(options: WorkflowOptions, state: CliExecutionState): void {
  state.exitCode = writeHelpResult(
    { ok: true, command: "help", commands: workflowCommands },
    options,
    helpText,
  );
}

function rootHandler(
  options: WorkflowOptions,
  state: CliExecutionState,
): Effect.Effect<void> {
  return Effect.sync(() => {
    if (versionOrHelp(options, state, () => rootHelp(options, state))) return;
    state.exitCode = usageError();
  });
}

function workflowCommand(
  state: CliExecutionState,
  applicationService: WorkflowApplicationService,
  jsonHelp: boolean,
  now?: () => Date,
) {
  return (jsonHelp ? workflow : workflowHuman).pipe(
    Command.withDescription("Inspect and manage workflow repositories."),
    Command.withHandler((options) => rootHandler(options, state)),
    Command.withSubcommands([
      makeInitCommand(state, applicationService),
      makeCheckCommand(state, applicationService),
      makeLintCommand(state),
      makeStatusCommand(state, applicationService),
      makeBriefCommand(state, applicationService, jsonHelp),
      ...makeQueryCommands(state, applicationService, jsonHelp),
      ...makeWriteCommands(state, applicationService, jsonHelp, now),
      ...makeRunWriteCommands(state),
      ...makeRepairCommands(state, applicationService),
      ...makeDataCommands(state, applicationService),
    ]),
  );
}

/**
 * In rc.112, the public `Command.Any` type erases subcommand requirements, so
 * `runWith` returns an Effect requiring `unknown`. The workflow handlers use
 * the runner services below plus their captured application service; they do
 * not request any other Effect services. Narrow only that erased requirement
 * to `Command.Environment` (FileSystem, Path, Terminal, ChildProcessSpawner,
 * and Stdio), all provided by `cliRuntimeServices`; CliConfig, CliOutput, and
 * Console are provided separately.
 */
function runWorkflowCommand(
  command: Command.Command.Any,
  args: readonly string[],
): Effect.Effect<void, unknown, Command.Environment> {
  return Command.runWith(command, {
    version: workflowVersion,
    renderErrors: false,
  })(args) as Effect.Effect<void, unknown, Command.Environment>;
}

function isShowHelp(error: unknown): error is CliError.ShowHelp {
  return CliError.isCliError(error) && error._tag === "ShowHelp";
}

function parseErrorMessage(
  error: CliError.NonShowHelpErrors | undefined,
): string | undefined {
  if (!error || error._tag !== "InvalidValue") return undefined;
  if (error.option === "root") {
    if (error.value === "") return "--root requires a directory path.";
    if (error.value.endsWith(" occurrences"))
      return "--root may be specified once.";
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

const defaultCliFormatter = CliOutput.defaultFormatter({ colors: false });

function formatWorkflowHelp(
  doc: Parameters<CliOutput.Formatter["formatHelpDoc"]>[0],
): string {
  return defaultCliFormatter.formatHelpDoc(doc);
}

function makeWorkflowCliFormatter(
  captureHelpDoc: (
    doc: Parameters<CliOutput.Formatter["formatHelpDoc"]>[0],
  ) => void,
): CliOutput.Formatter {
  return {
    formatCliError: (error) => defaultCliFormatter.formatCliError(error),
    formatError: (error) => defaultCliFormatter.formatError(error),
    formatVersion: (name, version) =>
      defaultCliFormatter.formatVersion(name, version),
    formatHelpDoc: (doc) => {
      captureHelpDoc(doc);
      return formatWorkflowHelp(doc);
    },
    formatErrors: (errors) => {
      let output = defaultCliFormatter.formatErrors(errors);
      for (const error of errors) {
        const message =
          error._tag === "ShowHelp" ? undefined : parseErrorMessage(error);
        if (message) {
          output = output.replace(
            defaultCliFormatter.formatCliError(error),
            message,
          );
        }
      }
      return output;
    },
  };
}

function renderCliFailure(
  error: unknown,
  formatter: CliOutput.Formatter,
  helpDoc: Parameters<CliOutput.Formatter["formatHelpDoc"]>[0] | undefined,
): number {
  if (!CliError.isCliError(error)) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 1;
  }

  const details = isShowHelp(error) ? error.errors : [error];
  const message = formatter.formatErrors(details);
  if (message.length > 0) process.stderr.write(`${message}\n`);

  if (helpDoc) {
    process.stderr.write(`${formatter.formatHelpDoc(helpDoc).trimEnd()}\n`);
  }
  return 2;
}

const cliRuntimeServices = Layer.mergeAll(
  FileSystem.layerNoop({}),
  Path.layer,
  Stdio.layerTest({}),
  Layer.succeed(
    Terminal.Terminal,
    Terminal.make({
      columns: Effect.succeed(80),
      rows: Effect.succeed(24),
      readInput: Effect.die("Interactive CLI input is not used."),
      readLine: Effect.die("Interactive CLI input is not used."),
      display: () => Effect.void,
    }),
  ),
  Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make(() =>
      Effect.die("CLI child processes are not used."),
    ),
  ),
);

function cliConsole(args: readonly string[]): Console.Console {
  const usesBuiltInAction = args.some((arg) =>
    ["--help", "-h", "--version", "-v", "--completions"].includes(arg),
  );
  const write = (stream: NodeJS.WriteStream, values: readonly unknown[]) => {
    const message = values.map(String).join(" ");
    if (message.length > 0) stream.write(`${message}\n`);
  };
  return Object.assign(Object.create(console), {
    log: (...values: readonly unknown[]) =>
      usesBuiltInAction ? write(process.stdout, values) : undefined,
    error: (...values: readonly unknown[]) => write(process.stderr, values),
  });
}

async function readStandardInput(): Promise<string> {
  process.stdin.setEncoding("utf8");
  const chunks: string[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
  }
  return chunks.join("");
}

/** Parse and dispatch the workflow CLI through the Effect v4 CLI command tree. */
export async function runWorkflowCli(
  args: readonly string[],
  options: {
    readonly repairTransactionOptions?: RepairCommandServices["transactionOptions"];
    readonly repairIndexSnapshot?: RepairCommandServices["assertIndexReadSnapshot"];
    readonly workflowArtifactCodecObserver?: WorkflowArtifactCodecObserver;
    readonly applicationService?: WorkflowApplicationService;
    readonly stdinHasData?: boolean;
    /** The clock `edit --now` reads; the system clock by default. */
    readonly now?: () => Date;
  } = {},
): Promise<number> {
  const baseApplicationService =
    options.applicationService ??
    createWorkflowApplicationService({
      ...(options.repairTransactionOptions === undefined
        ? {}
        : { repairTransactionOptions: options.repairTransactionOptions }),
      ...(options.repairIndexSnapshot === undefined
        ? {}
        : { repairIndexSnapshot: options.repairIndexSnapshot }),
      ...(options.workflowArtifactCodecObserver === undefined
        ? {}
        : {
            workflowArtifactCodecObserver:
              options.workflowArtifactCodecObserver,
          }),
    });
  const applicationService = options.applicationService
    ? baseApplicationService
    : createSpecdWorkflowApplicationService(baseApplicationService);
  const normalized = args[0] === "--" ? args.slice(1) : [...args];
  setJsonOutput(normalized.includes("--json"));
  if (normalized.length === 1 && normalized[0] === "--json") {
    const outcome = await runWorkflowJsonProtocol(
      await readStandardInput(),
      applicationService,
    );
    process.stdout.write(`${encodeWorkflowResult(outcome.response)}\n`);
    return outcome.exitCode;
  }
  let commandArgs = normalized;
  if (normalized.length === 0) {
    // Keep the native no-argument help for interactive invocation, while
    // preserving the CLI contract that piped input alone does not choose a
    // command or implicitly enable the JSON protocol.
    if (options.stdinHasData) return usageError();
    commandArgs = ["--help"];
  }
  if (
    commandArgs.length === 1 &&
    (commandArgs[0] === "--help" || commandArgs[0] === "-h")
  ) {
    process.stdout.write(helpText);
    return 0;
  }
  const state: CliExecutionState = { exitCode: 0 };
  const jsonHelp =
    commandArgs.includes("--json") &&
    commandArgs.some((arg) => arg === "--help" || arg === "-h");
  const command = workflowCommand(
    state,
    applicationService,
    jsonHelp,
    options.now,
  );
  let helpDoc: Parameters<CliOutput.Formatter["formatHelpDoc"]>[0] | undefined;
  const formatter = makeWorkflowCliFormatter((doc) => {
    helpDoc = doc;
  });
  const program = runWorkflowCommand(command, commandArgs).pipe(
    Effect.match({
      onFailure: (error) => {
        state.exitCode = renderCliFailure(error, formatter, helpDoc);
      },
      onSuccess: () => undefined,
    }),
    Effect.provide(CliConfig.layer({ builtIns: workflowBuiltIns(!jsonHelp) })),
    Effect.provide(CliOutput.layer(formatter)),
    Effect.provide(cliRuntimeServices),
    Effect.provideService(Console.Console, cliConsole(commandArgs)),
  );

  try {
    await Effect.runPromise(program);
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    state.exitCode = 1;
  }
  return state.exitCode;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
) {
  const args = process.argv.slice(2);
  const normalized = args[0] === "--" ? args.slice(1) : args;
  const stdinHasData =
    normalized.length === 0 && !process.stdin.isTTY
      ? readStandardInput().then((stdin) => stdin.length > 0)
      : Promise.resolve(false);
  stdinHasData
    .then((hasData) => runWorkflowCli(args, { stdinHasData: hasData }))
    .then((exitCode) => {
      process.exitCode = exitCode;
    })
    .catch((error: unknown) => {
      process.stderr.write(
        `${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exitCode = 1;
    });
}
