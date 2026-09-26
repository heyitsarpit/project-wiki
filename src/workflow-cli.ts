import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const workflowFamilies = ["check", "write", "query", "repair", "data"] as const;
type WorkflowFamily = (typeof workflowFamilies)[number];

export interface WorkflowCommandResult {
  readonly ok: boolean;
  readonly command: string;
  readonly [key: string]: unknown;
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

function usageError(message?: string): number {
  if (message) process.stderr.write(`${message}\n`);
  process.stderr.write(helpText);
  return 2;
}

function unimplementedFamily(family: Exclude<WorkflowFamily, "check" | "repair">): number {
  process.stderr.write(`workflow ${family} is not implemented in this release stage.\n`);
  return 2;
}

async function runCheck(args: readonly string[]): Promise<number> {
  if (args.length) return usageError("Usage: workflow check [path] [--json] [--root <dir>]");
  return usageError("Usage: workflow check [path] [--json] [--root <dir>]");
}

async function runRepair(args: readonly string[]): Promise<number> {
  if (args[0] === "format") {
    return usageError(
      "Usage: workflow repair format [path] [--check|--write] [--json] [--root <dir>]",
    );
  }
  if (args[0] === "index") {
    return usageError("Usage: workflow repair index [--dry-run] [--json] [--root <dir>]");
  }
  return usageError("Usage: workflow repair <format|index> ...");
}

async function dispatch(family: WorkflowFamily, args: readonly string[]): Promise<number> {
  switch (family) {
    case "check":
      return runCheck(args);
    case "repair":
      return runRepair(args);
    case "write":
    case "query":
    case "data":
      return unimplementedFamily(family);
  }
}

export async function runWorkflowCli(args: readonly string[]): Promise<number> {
  const normalized = args[0] === "--" ? args.slice(1) : args;
  const family = normalized[0];
  if (family === "--help" || family === "-h") {
    process.stdout.write(helpText);
    return 0;
  }
  if (!family || !workflowFamilies.includes(family as WorkflowFamily)) {
    return usageError();
  }

  try {
    return await dispatch(family as WorkflowFamily, normalized.slice(1));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  runWorkflowCli(process.argv.slice(2)).then((exitCode) => {
    process.exitCode = exitCode;
  });
}
