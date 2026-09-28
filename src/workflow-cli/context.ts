import { readFileSync } from "node:fs";

import { Effect, Option } from "effect";
import { Command, Flag } from "effect/unstable/cli";

const packageJson = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
) as { readonly version: string };

export const workflowVersion = packageJson.version;

export const workflowFamilies = [
  "check",
  "write",
  "query",
  "repair",
  "data",
] as const;
export type WorkflowFamily = (typeof workflowFamilies)[number];

export interface WorkflowCommandResult {
  readonly ok: boolean;
  readonly command: string;
  readonly [key: string]: unknown;
}

export interface WorkflowOptions {
  readonly json: boolean;
  readonly root: Option.Option<string>;
  readonly help: boolean;
  readonly version: boolean;
}

export interface CliExecutionState {
  exitCode: number;
}

export const helpText =
  "Usage: workflow <check|write|query|repair|data> [arguments] [--json] [--root <dir>]\n" +
  "Families: check, write, query, repair, data\n";

export const checkUsage =
  "Usage: workflow check [path] [--json] [--root <dir>]";
export const repairUsage =
  "Usage: workflow repair <format|index|cleanup|migrate> ...";
export const formatRepairUsage =
  "Usage: workflow repair format [path] [--check|--write] [--indent-width <2|4>] [--json] [--root <dir>]";
export const indexRepairUsage =
  "Usage: workflow repair index [--dry-run] [--json] [--root <dir>]";
export const cleanupRepairUsage =
  "Usage: workflow repair cleanup [--dry-run] [--json] [--root <dir>]";
export const migrateRepairUsage =
  "Usage: workflow repair migrate spec-refs [--dry-run] [--json] [--root <dir>]";
export const dataUsage = "Usage: workflow data <import|export> ...";
export const dataExportUsage =
  "Usage: workflow data export [--output <file>] [--json] [--root <dir>]";
export const dataImportUsage =
  "Usage: workflow data import [--dry-run] [--json] [--root <dir>]";

/** Write one command result according to the shared human or JSON stdout contract. */
export function writeWorkflowResult(
  result: WorkflowCommandResult,
  options: { readonly json: boolean; readonly human: string },
): void {
  process.stdout.write(
    options.json ? `${JSON.stringify(result)}\n` : options.human,
  );
}

export function usageError(message?: string, usage = helpText): number {
  if (message) process.stderr.write(`${message}\n`);
  process.stderr.write(usage);
  return 2;
}

export function writeVersion(): void {
  process.stdout.write(`workflow v${workflowVersion}\n`);
}

export function writeHelpResult(
  result: WorkflowCommandResult,
  options: Pick<WorkflowOptions, "json">,
  human: string,
): number {
  writeWorkflowResult(result, { json: options.json, human });
  return 0;
}

export function versionOrHelp(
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

/** Root command reused to read its shared flags from each family handler. */
export const workflow = Command.make("workflow").pipe(
  Command.withSharedFlags(sharedFlags),
);

export function unimplementedHandler(
  family: Exclude<WorkflowFamily, "check" | "repair">,
  options: WorkflowOptions,
  state: CliExecutionState,
): Effect.Effect<void> {
  return Effect.sync(() => {
    if (versionOrHelp(options, state, undefined)) return;
    process.stderr.write(
      `workflow ${family} is not implemented in this release stage.\n`,
    );
    state.exitCode = 2;
  });
}
