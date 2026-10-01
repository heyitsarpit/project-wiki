import { readFileSync } from "node:fs";

import { Option } from "effect";
import { Command, Flag, GlobalFlag } from "effect/unstable/cli";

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
  "format",
  "list",
  "next",
  "show",
  "edit",
  "create",
  "refs",
  "link",
  "unlink",
  "index",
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

export const helpText = [
  "Workflow CLI — Plans, Tasks, Specs",
  "Usage: workflow COMMAND [ARGS] [OPTIONS]",
  "",
  "Start",
  "  init [--root DIR] — Prepare a repository and rebuild spec.index.",
  "  check [PATH] — Validate artifacts, references, graph, and index.",
  "",
  "Find and inspect",
  "  list task — List tasks.",
  "  list epic — List Epics.",
  "  list spec — List Specs.",
  "  next [--epic ID] — Find the highest-priority ready task.",
  "  show REF — Show an artifact, hierarchy, or task readiness.",
  "  refs @spec.ID — Show incoming and outgoing Spec references.",
  "",
  "Create",
  "  create plan --id ID — Create a Plan.",
  "  create epic --id ID — Create an Epic.",
  "  create phase --epic ID [--id Pn] — Create a phase.",
  "  create task --epic ID --phase Pn [--id Tn] — Create a task.",
  "  create spec --id ID --path PATH — Create a Spec.",
  "",
  "Change",
  "  edit REF — Edit supported artifact fields.",
  "  link SOURCE TARGET --type TYPE — Add a relationship.",
  "  unlink SOURCE TARGET --type TYPE — Remove a relationship.",
  "",
  "Maintain",
  "  format [PATH] — Check or write artifact formatting.",
  "  index [--dry-run] — Rebuild spec.index.",
  "  cleanup [--dry-run] — Remove eligible tombstones.",
  "  migrate spec-refs [--dry-run] — Migrate legacy Spec references.",
  "",
  "Transfer data",
  "  export [--output FILE] — Export workflow data.",
  "  import [--dry-run] — Import workflow data.",
  "",
  "Global options",
  "  --root DIR — Select a repository root.",
  "  --json — Emit structured output.",
  "  --help, -h — Show help.",
  "  --version, -v — Show version information.",
  "  --completions <bash|zsh|fish|sh> — Print shell completions.",
  "",
  "Use workflow COMMAND --help for command-specific flags and details.",
  "",
].join("\n");

export const checkUsage =
  "Usage: workflow check [path] [--json] [--root <dir>]";
export const formatRepairUsage =
  "Usage: workflow format [path] [--check|--write] [--indent-width <2|4>] [--json] [--root <dir>]";
export const indexRepairUsage =
  "Usage: workflow index [--dry-run] [--json] [--root <dir>]";
export const cleanupRepairUsage =
  "Usage: workflow cleanup [--dry-run] [--json] [--root <dir>]";
export const migrateRepairUsage =
  "Usage: workflow migrate spec-refs [--dry-run] [--json] [--root <dir>]";
export const dataExportUsage =
  "Usage: workflow export [--output <file>] [--json] [--root <dir>]";
export const dataImportUsage =
  "Usage: workflow import [--dry-run] [--json] [--root <dir>]";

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

const workflowBase = Command.make("workflow");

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
