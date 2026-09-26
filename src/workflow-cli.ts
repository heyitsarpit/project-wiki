import { lstat, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { validateRepository } from "./repository-graph.js";
import { discoverRepository, type RepositoryDiagnostic } from "./repository.js";
import { compareRepositoryText } from "./repository-order.js";

export const workflowFamilies = ["check", "write", "query", "repair", "data"] as const;
type WorkflowFamily = (typeof workflowFamilies)[number];

export interface WorkflowCommandResult {
  readonly ok: boolean;
  readonly command: string;
  readonly [key: string]: unknown;
}

interface CommandOptions {
  readonly json: boolean;
  readonly root?: string;
}

export class WorkflowUsageError extends Error {
  override readonly name = "WorkflowUsageError";
}

const helpText =
  "Usage: workflow <check|write|query|repair|data> [arguments] [--json] [--root <dir>]\n" +
  "Families: check, write, query, repair, data\n";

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

function unimplementedFamily(family: Exclude<WorkflowFamily, "check" | "repair">): number {
  process.stderr.write(`workflow ${family} is not implemented in this release stage.\n`);
  return 2;
}

function parseOptions(args: readonly string[]): {
  readonly args: readonly string[];
  readonly options: CommandOptions;
} {
  const remaining: string[] = [];
  let json = false;
  let root: string | undefined;
  let parseFlags = true;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    if (parseFlags && argument === "--") {
      parseFlags = false;
      continue;
    }
    if (!parseFlags) {
      remaining.push(argument);
    } else if (argument === "--json") {
      if (json) throw new WorkflowUsageError("--json may be specified once.");
      json = true;
    } else if (argument === "--root") {
      const value = args[index + 1];
      if (!value || value.startsWith("--")) {
        throw new WorkflowUsageError("--root requires a directory path.");
      }
      if (root !== undefined) throw new WorkflowUsageError("--root may be specified once.");
      root = value;
      index += 1;
    } else {
      remaining.push(argument);
    }
  }

  return { args: remaining, options: { json, ...(root !== undefined ? { root } : {}) } };
}

function writeHelpResult(
  result: WorkflowCommandResult,
  options: CommandOptions,
  human: string,
): number {
  writeWorkflowResult(result, { json: options.json, human });
  return 0;
}

function isNodeError(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

async function assertRootDirectory(root: string | undefined): Promise<void> {
  if (root === undefined) return;
  const absoluteRoot = resolve(root);
  let details;
  try {
    details = await lstat(absoluteRoot);
  } catch (error) {
    if (isNodeError(error, "ENOENT")) {
      throw new Error(`Repository root does not exist: ${absoluteRoot}`);
    }
    throw error;
  }
  if (details.isSymbolicLink() || !details.isDirectory()) {
    throw new Error(`Repository root must be a real directory: ${absoluteRoot}`);
  }
}

function compareDiagnostics(left: RepositoryDiagnostic, right: RepositoryDiagnostic): number {
  return (
    compareRepositoryText(left.filePath, right.filePath) ||
    left.line - right.line ||
    compareRepositoryText(left.code, right.code)
  );
}

async function specIndexDiagnostic(
  root: string,
  discoveredPaths: readonly string[],
): Promise<RepositoryDiagnostic | undefined> {
  const indexPath = join(root, "spec.index");
  let details;
  try {
    details = await lstat(indexPath);
  } catch (error) {
    if (isNodeError(error, "ENOENT")) {
      return {
        filePath: "spec.index",
        line: 1,
        code: "SPEC_INDEX_MISSING",
        message: "spec.index is missing; run workflow repair index.",
      };
    }
    throw error;
  }
  if (details.isSymbolicLink() || !details.isFile()) {
    return {
      filePath: "spec.index",
      line: 1,
      code: "SPEC_INDEX_NOT_REGULAR",
      message: "spec.index must be a regular file.",
    };
  }

  const currentContents = await readFile(indexPath, "utf8");
  const expectedContents = discoveredPaths.length ? `${discoveredPaths.join("\n")}\n` : "";
  if (currentContents !== expectedContents) {
    return {
      filePath: "spec.index",
      line: 1,
      code: "SPEC_INDEX_STALE",
      message: "spec.index does not match discovered .spec paths; run workflow repair index.",
    };
  }
  return undefined;
}

async function runCheck(args: readonly string[], options: CommandOptions): Promise<number> {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    const usage = "workflow check [path] [--json] [--root <dir>]";
    return writeHelpResult(
      { ok: true, command: "check help", usage },
      options,
      `Usage: ${usage}\n`,
    );
  }
  if (args.length > 1 || (args.length === 1 && options.root !== undefined)) {
    return usageError("Usage: workflow check [path] [--json] [--root <dir>]", helpText);
  }

  const root = resolve(options.root ?? args[0] ?? process.cwd());
  await assertRootDirectory(root);
  const discovery = await discoverRepository(root);
  const diagnostics = validateRepository(discovery);
  const indexDiagnostic = await specIndexDiagnostic(
    root,
    discovery.specs.map(({ path }) => path),
  );
  if (indexDiagnostic) diagnostics.push(indexDiagnostic);
  diagnostics.sort(compareDiagnostics);

  const result = {
    ok: diagnostics.length === 0,
    command: "check",
    root,
    diagnostics,
  };
  const human = diagnostics.length
    ? `Repository check found ${diagnostics.length} ${diagnostics.length === 1 ? "diagnostic" : "diagnostics"}:\n${diagnostics
        .map(({ filePath, line, code, message }) => `${filePath}:${line}: ${code}: ${message}`)
        .join("\n")}\n`
    : "Repository is valid.\n";
  writeWorkflowResult(result, { json: options.json, human });
  return result.ok ? 0 : 1;
}

async function runRepair(args: readonly string[], options: CommandOptions): Promise<number> {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    return writeHelpResult(
      { ok: true, command: "repair help", subcommands: ["format", "index"] },
      options,
      "Usage: workflow repair <format|index> ...\n",
    );
  }
  if (args[0] === "format") {
    return usageError(
      "Usage: workflow repair format [path] [--check|--write] [--json] [--root <dir>]",
      helpText,
    );
  }
  if (args[0] === "index") {
    return usageError("Usage: workflow repair index [--dry-run] [--json] [--root <dir>]", helpText);
  }
  return usageError("Usage: workflow repair <format|index> ...", helpText);
}

async function dispatch(
  family: WorkflowFamily,
  args: readonly string[],
  options: CommandOptions,
): Promise<number> {
  switch (family) {
    case "check":
      return runCheck(args, options);
    case "repair":
      return runRepair(args, options);
    case "write":
    case "query":
    case "data":
      return unimplementedFamily(family);
  }
}

export async function runWorkflowCli(args: readonly string[]): Promise<number> {
  const normalized = args[0] === "--" ? args.slice(1) : args;
  let parsed: ReturnType<typeof parseOptions>;
  try {
    parsed = parseOptions(normalized);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return usageError(message);
  }

  const family = parsed.args[0];
  if (family === "--help" || family === "-h") {
    return writeHelpResult(
      { ok: true, command: "help", families: workflowFamilies },
      parsed.options,
      helpText,
    );
  }
  if (!family || !workflowFamilies.includes(family as WorkflowFamily)) {
    return usageError();
  }

  try {
    return await dispatch(family as WorkflowFamily, parsed.args.slice(1), parsed.options);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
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
