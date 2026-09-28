#!/usr/bin/env node

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Console, Effect } from "effect";
import { CliConfig, CliError, Command } from "effect/unstable/cli";

import {
  createWorkflowApplicationService,
  encodeWorkflowResult,
  runWorkflowJsonProtocol,
} from "./workflow-application.js";
import type { WorkflowApplicationService } from "./workflow-application.js";
import { makeCheckCommand } from "./workflow-cli/commands/check.js";
import { makeDataCommand } from "./workflow-cli/commands/data.js";
import {
  makeQueryCommand,
  queryListUsage,
  queryNextUsage,
  queryShowUsage,
  queryUsage,
} from "./workflow-cli/commands/query.js";
import { makeRepairCommand } from "./workflow-cli/commands/repair.js";
import type { RepairCommandServices } from "./workflow-cli/commands/repair.js";
import { makeWriteCommand, writeUsage } from "./workflow-cli/commands/write.js";
import { writeEditUsage } from "./workflow-cli/commands/write-edit.js";
import { writeLinkUsage } from "./workflow-cli/commands/write-link.js";
import type { WorkflowArtifactCodecObserver } from "./workflow-artifacts.js";
import {
  checkUsage,
  cleanupRepairUsage,
  dataExportUsage,
  dataImportUsage,
  dataUsage,
  formatRepairUsage,
  helpText,
  indexRepairUsage,
  migrateRepairUsage,
  repairUsage,
  usageError,
  versionOrHelp,
  workflow,
  workflowFamilies,
  workflowVersion,
  writeHelpResult,
} from "./workflow-cli/context.js";
import type {
  CliExecutionState,
  WorkflowOptions,
} from "./workflow-cli/context.js";

export { workflowFamilies } from "./workflow-cli/context.js";
export { writeWorkflowResult } from "./workflow-cli/context.js";
export type { WorkflowCommandResult } from "./workflow-cli/context.js";

export class WorkflowUsageError extends Error {
  override readonly name = "WorkflowUsageError";
}

function rootHelp(options: WorkflowOptions, state: CliExecutionState): void {
  state.exitCode = writeHelpResult(
    { ok: true, command: "help", families: workflowFamilies },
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
) {
  return workflow.pipe(
    Command.withDescription("Inspect and manage workflow repositories."),
    Command.withHandler((options) => rootHandler(options, state)),
    Command.withSubcommands([
      makeCheckCommand(state),
      makeWriteCommand(state, applicationService),
      makeQueryCommand(state, applicationService),
      makeRepairCommand(state, applicationService),
      makeDataCommand(state, applicationService),
    ]),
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

function usageForPath(path: readonly string[], error: unknown): string {
  const family = path[1];
  if (family === "check") return `${checkUsage}\n${helpText}`;
  if (family === "query") {
    if (path[2] === "list") return `${queryListUsage}${helpText}`;
    if (path[2] === "show") return `${queryShowUsage}${helpText}`;
    if (path[2] === "next") return `${queryNextUsage}${helpText}`;
    return `${queryUsage}\n${helpText}`;
  }
  if (family === "repair") {
    if (path[2] === "format") return `${formatRepairUsage}\n${helpText}`;
    if (path[2] === "index") return `${indexRepairUsage}\n${helpText}`;
    if (path[2] === "cleanup") return `${cleanupRepairUsage}\n${helpText}`;
    if (path[2] === "migrate" && path[3] === "spec-refs") {
      return `${migrateRepairUsage}\n${helpText}`;
    }
    const detail = errorDetails(error)[0];
    if (detail?._tag === "UnknownSubcommand")
      return `${repairUsage}\n${helpText}`;
  }
  if (family === "data") {
    if (path[2] === "export") return `${dataExportUsage}\n${helpText}`;
    if (path[2] === "import") return `${dataImportUsage}\n${helpText}`;
    return `${dataUsage}\n${helpText}`;
  }
  if (family === "write") {
    if (path[2] === "edit") return `${writeEditUsage}${helpText}`;
    if (path[2] === "link") return `${writeLinkUsage}${helpText}`;
    return `${writeUsage}${helpText}`;
  }
  return helpText;
}

function renderParseFailure(error: unknown, args: readonly string[]): number {
  const path = commandPath(error);
  const details = errorDetails(error);
  const first = details[0];
  const message = parseErrorMessage(first);
  if (details.length === 0 && args[0] === "repair") {
    return usageError(repairUsage, helpText);
  }
  return usageError(message, message ? helpText : usageForPath(path, error));
}

async function readStandardInput(): Promise<string> {
  process.stdin.setEncoding("utf8");
  const chunks: string[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
  }
  return chunks.join("");
}

const silentCliConsole: Console.Console = Object.assign(
  Object.create(console),
  {
    log: () => undefined,
    error: () => undefined,
  },
);

/** Parse and dispatch the workflow CLI through the Effect v4 CLI command tree. */
export async function runWorkflowCli(
  args: readonly string[],
  options: {
    readonly repairTransactionOptions?: RepairCommandServices["transactionOptions"];
    readonly repairIndexSnapshot?: RepairCommandServices["assertIndexReadSnapshot"];
    readonly workflowArtifactCodecObserver?: WorkflowArtifactCodecObserver;
    readonly applicationService?: WorkflowApplicationService;
  } = {},
): Promise<number> {
  const applicationService =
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
  const normalized = args[0] === "--" ? args.slice(1) : [...args];
  if (normalized.length === 1 && normalized[0] === "--json") {
    const outcome = await runWorkflowJsonProtocol(
      await readStandardInput(),
      applicationService,
    );
    process.stdout.write(`${encodeWorkflowResult(outcome.response)}\n`);
    return outcome.exitCode;
  }
  const state: CliExecutionState = { exitCode: 0 };
  const command = workflowCommand(state, applicationService);
  const program = Command.runWith(command, {
    version: workflowVersion,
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
  runWorkflowCli(process.argv.slice(2))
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
