import { readFileSync } from "node:fs";

import { Option } from "effect";
import { Command, Flag, GlobalFlag } from "effect/unstable/cli";

import { helpText } from "./help-text.js";
import { CLI_NAME, usage } from "./program.js";

export function workflowVersionFromModuleUrl(moduleUrl: string): string {
  for (const packageUrl of [
    new URL("../package.json", moduleUrl),
    new URL("../../package.json", moduleUrl),
  ]) {
    try {
      const packageJson = JSON.parse(readFileSync(packageUrl, "utf8")) as {
        readonly version?: unknown;
      };
      if (typeof packageJson.version === "string") return packageJson.version;
    } catch (error) {
      if (
        !error ||
        typeof error !== "object" ||
        !("code" in error) ||
        error.code !== "ENOENT"
      )
        throw error;
    }
  }
  throw new Error("Unable to locate workflow package metadata.");
}

export const workflowVersion = workflowVersionFromModuleUrl(import.meta.url);

export const workflowCommands = [
  "init",
  "check",
  "lint",
  "status",
  "agenda",
  "brief",
  "log",
  "format",
  "list",
  "next",
  "show",
  "edit",
  "open",
  "create",
  "refs",
  "link",
  "unlink",
  "cleanup",
  "migrate",
  "export",
  "import",
] as const;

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

export { helpText };

export const checkUsage = usage("check [path] [--fix] [--limit <N>|--all] [--json] [--root <dir>]");
export const statusUsage = usage(
  "status [--decisions [--by <user|agent|all>] [--since <date>] [--about <ref>] [--limit <N>|--all]] [--json] [--root <dir>]",
);

export const agendaUsage = usage(
  "agenda [<@id|path>] [--open] [--proposed] [--decisions] [--since <date>] [--full] [--limit <N>|--all] [--json] [--root <dir>]",
);

export const briefUsage = usage(
  "brief <@task.EPIC.T1> [--check] [--json] [--root <dir>]",
);

export const lintUsage = usage(
  "lint [path] [--json] [--root <dir>] [--strict] [--limit <N>|--all]",
);
export const formatRepairUsage = usage(
  "format [path] [--check|--write] [--indent-width <2|4>] [--json] [--root <dir>]",
);
export const cleanupRepairUsage = usage(
  "cleanup [--dry-run] [--json] [--root <dir>]",
);
export const migrateRepairUsage = usage(
  "migrate spec-refs [--dry-run] [--json] [--root <dir>]",
);
export const migrateDocsUsage = usage(
  "migrate docs --kind <kind> <path>... [--dry-run] [--json] [--root <dir>]",
);
export const dataExportUsage = usage(
  "export [--output <file>] [--json] [--root <dir>]",
);
export const dataImportUsage = usage(
  "import [--dry-run] [--json] [--root <dir>]",
);

/** Write one command result according to the shared human or JSON stdout contract. */
export function writeWorkflowResult(
  result: WorkflowCommandResult,
  options: { readonly json: boolean; readonly human: string },
): void {
  process.stdout.write(
    options.json ? `${JSON.stringify(result)}\n` : options.human,
  );
}

let jsonOutput = false;

/** Set once per run from the argv: whether `--json` asked for structured output, usage errors included. */
export function setJsonOutput(json: boolean): void {
  jsonOutput = json;
}

/**
 * Report a usage error and return exit code 2.
 *
 * Details: with `--json`, one `{ ok: false, error: { code: "USAGE" } }`
 * object goes to stdout; otherwise the message and usage go to stderr.
 */
export function usageError(message?: string, usage = helpText): number {
  if (jsonOutput) {
    process.stdout.write(
      `${JSON.stringify({
        ok: false,
        command: "usage",
        error: {
          code: "USAGE",
          message: message ?? "Invalid usage.",
          usage: usage.trimEnd(),
        },
      })}\n`,
    );
    return 2;
  }
  if (message) process.stderr.write(`${message}\n`);
  process.stderr.write(usage);
  return 2;
}

/**
 * Write a refused or failed command: its JSON result to stdout with
 * `--json`, else its human text to stderr.
 */
export function writeFailure(
  result: WorkflowCommandResult,
  options: { readonly json: boolean; readonly human: string },
): void {
  if (options.json) process.stdout.write(`${JSON.stringify(result)}\n`);
  else process.stderr.write(options.human);
}

export function writeVersion(): void {
  process.stdout.write(`${CLI_NAME} v${workflowVersion}\n`);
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

function uniqueSwitch(
  name: string,
  alias?: string,
  description?: string,
): Flag.Flag<boolean> {
  const base = Flag.boolean(name);
  const flag = description
    ? base.pipe(Flag.withDescription(description))
    : base;
  const aliased = alias ? flag.pipe(Flag.withAlias(alias)) : flag;
  return aliased.pipe(
    Flag.atMost(1),
    Flag.map((values) => values.length > 0),
  );
}

function uniqueBuiltInAction(
  builtIn: GlobalFlag.Action<boolean>,
  name: "help" | "version",
  alias: "h" | "v",
  description: string,
): GlobalFlag.Action<boolean> {
  return GlobalFlag.action({
    flag: Flag.boolean(name).pipe(
      Flag.withAlias(alias),
      Flag.withDescription(description),
      Flag.atMost(1),
      Flag.map((values) => values.length > 0),
    ),
    run: (enabled, context) => builtIn.run(enabled, context),
  });
}

const helpAction = uniqueBuiltInAction(
  GlobalFlag.Help,
  "help",
  "h",
  "Show help information",
);
const versionAction = uniqueBuiltInAction(
  GlobalFlag.Version,
  "version",
  "v",
  "Show version information",
);

const sharedFlags = {
  json: uniqueSwitch("json", undefined, "Emit command results as JSON."),
  root: Flag.string("root").pipe(
    Flag.withDescription(
      "Use this repository root instead of the current directory.",
    ),
    Flag.withMetavar("DIR"),
    Flag.atMost(1),
    Flag.map((values) => Option.fromNullishOr(values[0])),
  ),
  // These remain parsed for the legacy JSON help contract. Effect's built-in
  // actions take precedence for human help and version output.
  help: uniqueSwitch("help", "h").pipe(Flag.withHidden),
  version: uniqueSwitch("version", "v").pipe(Flag.withHidden),
};

const workflowBase = Command.make(CLI_NAME);

/** Root command used by handlers and JSON help dispatch. */
export const workflow = workflowBase.pipe(Command.withSharedFlags(sharedFlags));

/** Human mode reserves --help and --version for Effect's built-in actions. */
export const workflowHuman = workflowBase.pipe(
  Command.withSharedFlags({
    ...sharedFlags,
    help: uniqueSwitch("workflow-json-help").pipe(Flag.withHidden),
    version: uniqueSwitch("workflow-json-version").pipe(Flag.withHidden),
  }),
);

/** Built-in actions used by the human CLI; JSON help remains application-owned. */
export function workflowBuiltIns(includeHelp: boolean) {
  return includeHelp
    ? [helpAction, versionAction, GlobalFlag.Completions]
    : [versionAction, GlobalFlag.Completions];
}
