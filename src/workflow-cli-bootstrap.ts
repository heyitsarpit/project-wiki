#!/usr/bin/env node

import { readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootHelp =
  "DESCRIPTION\n" +
  "  Inspect and manage workflow repositories.\n" +
  "\n" +
  "USAGE\n" +
  "  workflow <subcommand> [flags]\n" +
  "\n" +
  "FLAGS\n" +
  "  --json        Emit command results as JSON.\n" +
  "  --root DIR    Use this repository root instead of the current directory.\n" +
  "\n" +
  "GLOBAL FLAGS\n" +
  "  --help, -h                          Show help information\n" +
  "  --version, -v                       Show version information\n" +
  "  --completions <bash|zsh|fish|sh>    Print shell completion script (choices: bash, zsh, fish, sh)\n" +
  "\n" +
  "SUBCOMMANDS\n" +
  "  check     Validate repository artifacts and graph consistency.\n" +
  "  write     Create, edit, and link workflow artifacts.\n" +
  "  query     Query workflow artifacts and relationships.\n" +
  "  repair    Repair derived workflow repository files.\n" +
  "  data      Import and export portable workflow data.\n";

interface PackageMetadata {
  readonly name?: unknown;
  readonly version?: unknown;
}

function workflowVersion(): string {
  let directory = dirname(fileURLToPath(import.meta.url));
  while (true) {
    try {
      const metadata = JSON.parse(
        readFileSync(join(directory, "package.json"), "utf8"),
      ) as PackageMetadata;
      if (typeof metadata.version === "string") {
        return metadata.version;
      }
    } catch (error) {
      if (
        typeof error !== "object" ||
        error === null ||
        !("code" in error) ||
        error.code !== "ENOENT"
      ) {
        throw error;
      }
    }

    const parent = dirname(directory);
    if (parent === directory) {
      throw new Error("Unable to locate workflow package metadata.");
    }
    directory = parent;
  }
}

async function readStandardInput(): Promise<string> {
  process.stdin.setEncoding("utf8");
  const chunks: string[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
  }
  return chunks.join("");
}

type WorkflowCliOptions = Parameters<
  typeof import("./workflow-cli.js").runWorkflowCli
>[1];

/** Internal in-process profiling seam; the supported package surface is the CLI binary. */
export async function runWorkflowCli(
  args: readonly string[],
  options?: WorkflowCliOptions,
): Promise<number> {
  const { runWorkflowCli: run } = await import("./workflow-cli.js");
  return run(args, options);
}

async function runEffectCli(args: readonly string[]): Promise<void> {
  const normalized = args[0] === "--" ? args.slice(1) : args;
  const stdinHasData =
    normalized.length === 0 && !process.stdin.isTTY
      ? readStandardInput().then((stdin) => stdin.length > 0)
      : Promise.resolve(false);

  try {
    const exitCode = await runWorkflowCli(args, {
      stdinHasData: await stdinHasData,
    });
    process.exitCode = exitCode;
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    process.stdout.write(rootHelp);
  } else if (
    args.length === 1 &&
    (args[0] === "--version" || args[0] === "-v")
  ) {
    process.stdout.write(`workflow v${workflowVersion()}\n`);
  } else {
    await runEffectCli(args);
  }
}

function isWorkflowMain(): boolean {
  const invokedPath = process.argv[1];
  if (!invokedPath) return false;
  try {
    return (
      realpathSync(resolve(invokedPath)) === fileURLToPath(import.meta.url)
    );
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return false;
    }
    throw error;
  }
}

if (isWorkflowMain()) {
  main().catch((error: unknown) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}
