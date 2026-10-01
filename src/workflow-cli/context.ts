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

const helpDescriptionColumn = 36;

function helpRow(
  syntax: string,
  description: string,
  indent = 2,
): string {
  return `${" ".repeat(indent)}${syntax}`.padEnd(helpDescriptionColumn) +
    description;
}

function helpNote(description: string): string {
  return `${" ".repeat(helpDescriptionColumn)}${description}`;
}

function helpExample(command: string, description: string): string {
  return `  ${command.padEnd(50)}${description}`;
}

export const helpText = [
  "Workflow CLI — Plans, Tasks, Specs",
  "Usage: workflow COMMAND [ARGS] [OPTIONS]",
  "",
  "Start",
  helpRow("init", "Prepare dirs and rebuild spec.index."),
  helpRow(
    "check [PATH]",
    "Validate artifacts and references.",
  ),
  helpNote("Also checks graph and index."),
  helpNote("PATH cannot combine with --root."),
  "",
  "Find and inspect",
  helpRow("list task", "List tasks."),
  helpRow("--text TEXT", "Search IDs, titles, and descriptions.", 4),
  helpRow("--status STATUS", "Match status exactly.", 4),
  helpRow("--epic ID", "Limit tasks to this Epic.", 4),
  helpRow("--phase ID", "Limit tasks to this phase.", 4),
  helpRow("--assignee NAME", "Match the assigned person.", 4),
  helpRow("--priority PRIORITY", "Filter by low|medium|high|max.", 4),
  helpRow("--label LABEL", "Match a task label.", 4),
  helpRow("--ready", "Show only ready tasks; excludes --blocked.", 4),
  helpRow("--blocked", "Show only blocked tasks; excludes --ready.", 4),
  helpRow("list epic", "List Epics."),
  helpRow("--text TEXT", "Search IDs, titles, and descriptions.", 4),
  helpRow("--status STATUS", "Match status exactly.", 4),
  helpRow("--epic ID", "Match this Epic ID.", 4),
  helpRow("list spec", "List Specs; filters are not accepted."),
  helpRow("next", "Find the highest-priority ready task."),
  helpRow("--epic ID", "Limit the search to one Epic.", 4),
  helpRow("show REF", "Show an artifact or task readiness."),
  helpNote("REF: @task.Epic.T1, @phase.Epic.P1,"),
  helpNote("@epic.Epic, or @spec.ID."),
  helpRow(
    "--tree",
    "Task/phase/Epic hierarchy; excludes --why.",
    4,
  ),
  helpRow(
    "--why",
    "Explain readiness for task refs only.",
    4,
  ),
  helpNote("Mutually exclusive with --tree."),
  helpRow("refs @spec.ID", "Show incoming/outgoing Spec references."),
  "",
  "Create",
  helpRow("create plan", "Create a Plan."),
  helpRow("--id ID", "Required Plan ID.", 4),
  helpRow("--set FIELD=VALUE", "Set fields; title is required.", 4),
  helpRow("--file goal=PATH|-", "Required Plan goal text.", 4),
  helpRow("create epic", "Create an Epic."),
  helpRow("--id ID", "Required Epic ID.", 4),
  helpRow("--set FIELD=VALUE", "Set fields; title and status are required.", 4),
  helpRow("--file FIELD=PATH|-", "Supply an optional description.", 4),
  helpRow("create phase", "Create a phase in an Epic."),
  helpRow("--epic EPIC_ID", "Required owning Epic.", 4),
  helpRow("--id ID", "Optional; generated if omitted.", 4),
  helpRow("--set FIELD=VALUE", "Set fields; title is required.", 4),
  helpRow("create task", "Create a task in a phase."),
  helpRow("--epic EPIC_ID", "Required owning Epic.", 4),
  helpRow("--phase PHASE_ID", "Required owning phase.", 4),
  helpRow("--id ID", "Optional; generated if omitted.", 4),
  helpRow(
    "--set FIELD=VALUE",
    "Required fields: title, status, priority.",
    4,
  ),
  helpRow("--file FIELD=PATH|-", "Optional description or acceptance text.", 4),
  helpRow("create spec", "Create a Spec."),
  helpRow("--id ID", "Required Spec ID.", 4),
  helpRow("--path PATH", "Required repository-relative .spec path.", 4),
  helpRow(
    "--set FIELD=VALUE",
    "Required fields: status, basis, location.",
    4,
  ),
  helpRow("--file body=PATH|-", "Supply an optional Spec body.", 4),
  helpNote("For --file, PATH|- means a file path or -"),
  helpNote("for standard input."),
  "",
  "Change",
  helpRow("edit REF", "Edit supported artifact fields."),
  helpRow("--set FIELD=VALUE", "Set scalar or list fields.", 4),
  helpRow("--file FIELD=PATH|-", "Read a multiline field.", 4),
  helpRow("link SOURCE TARGET", "Add a relationship."),
  helpRow(
    "--type TYPE",
    "Required.",
    4,
  ),
  helpRow("unlink SOURCE TARGET", "Remove a relationship."),
  helpRow(
    "--type TYPE",
    "Required.",
    4,
  ),
  helpNote("Relationship types: parent|blocked-by|"),
  helpNote("derives-from|satisfies|spec-trace."),
  "",
  "Maintain",
  helpRow("format [PATH]", "Check or write formatting."),
  helpRow("--check", "Report diffs; do not write.", 4),
  helpRow("--write", "Write formatted artifacts.", 4),
  helpRow("--indent-width 2|4", "Choose indentation width (default: 4).", 4),
  helpNote("Choose exactly one of --check or --write."),
  helpRow("index", "Rebuild spec.index."),
  helpRow("--dry-run", "Show planned index changes without writing.", 4),
  helpRow("cleanup", "Remove eligible tombstones."),
  helpRow("--dry-run", "Preview eligible tombstones.", 4),
  helpRow("migrate spec-refs", "Migrate legacy Spec references."),
  helpRow("--dry-run", "Preview reference changes without writing.", 4),
  "",
  "Transfer data",
  helpRow("export", "Export a portable, versioned JSON envelope."),
  helpNote("Writes to stdout by default."),
  helpRow("--output FILE", "Write the envelope to a file.", 4),
  helpRow("import < FILE", "Read a portable, versioned JSON envelope."),
  helpNote("Input comes from standard input."),
  helpRow("--dry-run", "Preview changes without writing files.", 4),
  "",
  "Global options",
  helpRow("--root DIR", "Use DIR as repository root."),
  helpNote("Defaults to the current directory."),
  helpRow("--json", "Emit structured output."),
  helpRow("--help, -h", "Show help."),
  helpRow("--version, -v", "Show version information."),
  helpRow("--completions <bash|zsh|fish|sh>", "Print shell completions."),
  "",
  "Examples",
  helpExample("workflow list task --ready", "List ready tasks."),
  helpExample(
    "workflow show @task.Demo.T1 --why",
    "Explain task blockers.",
  ),
  helpExample(
    "workflow edit @task.Demo.T1 --set priority=high",
    "Change one task field.",
  ),
  helpExample(
    "workflow format --check --root ./repo",
    "Check formatting.",
  ),
  helpExample(
    "workflow export --root ./repo",
    "Print envelope to stdout.",
  ),
  helpExample(
    "cat backup.json | workflow import --dry-run",
    "Preview import from stdin.",
  ),
  "",
  "Use workflow COMMAND --help for full command details and examples.",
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
