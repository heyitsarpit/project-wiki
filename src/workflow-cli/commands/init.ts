import { lstat, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";

import { Effect, Option } from "effect";
import { Command } from "effect/unstable/cli";

import type {
  WorkflowApplicationService,
  WorkflowRequest,
} from "../../workflow-application.js";
import {
  usageError,
  versionOrHelp,
  workflow,
  writeHelpResult,
  writeWorkflowResult,
} from "../context.js";
import type { CliExecutionState, WorkflowOptions } from "../context.js";
import { cmd, usage as usageLine } from "../program.js";

const initUsage = usageLine("init [--root DIR] [--json]");
const directories = ["workflow", "workflow/plans", "workflow/tasks"] as const;

function isNodeError(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

async function ensureDirectory(
  absolutePath: string,
  relativePath: string,
): Promise<boolean> {
  try {
    const details = await lstat(absolutePath);
    if (details.isSymbolicLink() || !details.isDirectory()) {
      throw new Error(
        `Refusing to initialize through a non-directory path: ${relativePath}`,
      );
    }
    return false;
  } catch (error) {
    if (!isNodeError(error, "ENOENT")) throw error;
  }

  let created = true;
  try {
    await mkdir(absolutePath);
  } catch (error) {
    if (!isNodeError(error, "EEXIST")) throw error;
    created = false;
  }

  const details = await lstat(absolutePath);
  if (details.isSymbolicLink() || !details.isDirectory()) {
    throw new Error(
      `Refusing to initialize through a non-directory path: ${relativePath}`,
    );
  }
  return created;
}

async function ensureWorkflowDirectories(root: string): Promise<string[]> {
  const rootDetails = await lstat(root);
  if (rootDetails.isSymbolicLink() || !rootDetails.isDirectory()) {
    throw new Error(`Repository root must be a real directory: ${root}`);
  }

  const created: string[] = [];
  for (const relativePath of directories) {
    if (await ensureDirectory(join(root, relativePath), relativePath)) {
      created.push(relativePath);
    }
  }
  return created;
}

function initHelp(
  options: Pick<WorkflowOptions, "json">,
  state: CliExecutionState,
): void {
  state.exitCode = writeHelpResult(
    { ok: true, command: "init help", usage: initUsage },
    options,
    `${initUsage}\n`,
  );
}

function initHandler(
  options: WorkflowOptions,
  state: CliExecutionState,
  applicationService: WorkflowApplicationService,
): Effect.Effect<void> {
  if (versionOrHelp(options, state, () => initHelp(options, state)))
    return Effect.void;

  const rootFlag = Option.getOrUndefined(options.root);
  if (rootFlag === "") {
    return Effect.sync(() => {
      state.exitCode = usageError("--root requires a directory path.", initUsage);
    });
  }
  const root = resolve(rootFlag ?? process.cwd());

  return Effect.tryPromise({
    try: async () => {
      const createdDirectories = await ensureWorkflowDirectories(root);
      const request: Extract<
        WorkflowRequest,
        { readonly op: "repair.index" }
      > = {
        version: 1,
        op: "repair.index",
        root,
        input: {},
      };
      const result = await applicationService.execute(request);
      if (result.op !== request.op) {
        throw new Error("Workflow index service returned a mismatched result.");
      }
      if ("error" in result) throw new Error(result.error.message);
      return { createdDirectories, result };
    },
    catch: (error) => error,
  }).pipe(
    Effect.match({
      onFailure: (error) => {
        process.stderr.write(
          `${error instanceof Error ? error.message : String(error)}\n`,
        );
        state.exitCode = 1;
      },
      onSuccess: ({ createdDirectories, result }) => {
        const warnings = result.data.cleanupWarnings;
        if (!options.json) {
          for (const warning of warnings) {
            process.stderr.write(`Warning: ${warning}\n`);
          }
        }
        const diagnostics = result.data.diagnostics.map(
          ({ filePath, line, code, message }) =>
            `${filePath}:${line}: ${code}: ${message}`,
        );
        const ok = result.ok && diagnostics.length === 0;
        const directoryStatus =
          createdDirectories.length > 0
            ? `Created: ${createdDirectories.join(", ")}.`
            : "Workflow directories already existed.";
        const indexStatus = result.data.written
          ? `Indexed ${result.data.paths.length} Spec${result.data.paths.length === 1 ? "" : "s"} in workflow/spec.index.`
          : diagnostics.length > 0
            ? `workflow/spec.index was not updated; ${result.data.paths.length} Spec${result.data.paths.length === 1 ? " was" : "s were"} discovered.`
            : `workflow/spec.index is current (${result.data.paths.length} Spec${result.data.paths.length === 1 ? "" : "s"}).`;
        const human = [
          ok
            ? `Workflow repository ready at ${root}.`
            : `Workflow initialization found ${diagnostics.length} ${diagnostics.length === 1 ? "diagnostic" : "diagnostics"}:`,
          directoryStatus,
          indexStatus,
          ...(diagnostics.length > 0 ? diagnostics : []),
          "",
        ].join("\n");
        writeWorkflowResult(
          {
            ok,
            command: "init",
            root,
            createdDirectories,
            indexedSpecs: result.data.paths,
            indexWritten: result.data.written,
            ...(diagnostics.length > 0 ? { diagnostics } : {}),
            ...(warnings.length > 0 ? { warnings } : {}),
          },
          { json: options.json, human },
        );
        state.exitCode = ok ? 0 : 1;
      },
    }),
  );
}

export function makeInitCommand(
  state: CliExecutionState,
  applicationService: WorkflowApplicationService,
) {
  return Command.make("init", {}, () =>
    Effect.gen(function* () {
      const options = yield* workflow;
      yield* initHandler(options, state, applicationService);
    }),
  ).pipe(
    Command.withDescription(
      "Prepare an existing repository by creating workflow directories and rebuilding workflow/spec.index without creating artifacts.",
    ),
    Command.withExamples([
      {
        command: cmd("init"),
        description: "Initialize workflow files in the current repository.",
      },
      {
        command: cmd("init --root ./another-repository"),
        description: "Initialize another existing repository.",
      },
    ]),
  );
}
