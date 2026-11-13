import { lstat, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { Effect, Option } from "effect";
import { Command, Flag } from "effect/unstable/cli";

import {
  usageError,
  versionOrHelp,
  workflow,
  writeHelpResult,
  writeWorkflowResult,
} from "../context.js";
import type { CliExecutionState, WorkflowOptions } from "../context.js";
import { cmd, usage as usageLine } from "../program.js";
import {
  DEFAULT_RECORDS_DIR,
  PROJECT_CONFIG_FILE,
  RECORDS_DIR,
  configureRecordsDir,
  readRecordsDir,
  recordsDirProblem,
} from "../../records-dir.js";

const initUsage = usageLine("init [--dir NAME] [--root DIR] [--json]");
const directories = (): string[] => [RECORDS_DIR, `${RECORDS_DIR}/plans`, `${RECORDS_DIR}/tasks`];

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
  for (const relativePath of directories()) {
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

/**
 * Decide the records folder for init: an existing wk.config.json wins and must agree with --dir;
 * otherwise --dir (default "wiki") is used, and written to wk.config.json only when non-default.
 */
async function resolveInitDir(
  root: string,
  requested: string | undefined,
): Promise<{ readonly dir: string; readonly wroteConfig: boolean }> {
  if (requested !== undefined) {
    const problem = recordsDirProblem(requested);
    if (problem) throw new Error(`--dir: ${problem}`);
  }
  const rootDetails = await lstat(root);
  if (rootDetails.isSymbolicLink() || !rootDetails.isDirectory()) {
    throw new Error(`Repository root must be a real directory: ${root}`);
  }
  const configured = readRecordsDir(root);
  let hasConfig = true;
  try {
    await lstat(join(root, PROJECT_CONFIG_FILE));
  } catch (error) {
    if (!isNodeError(error, "ENOENT")) throw error;
    hasConfig = false;
  }
  if (hasConfig) {
    if (requested !== undefined && requested !== configured) {
      throw new Error(
        `${PROJECT_CONFIG_FILE} resolves dir to "${configured}"; refusing --dir ${requested}. Edit the file to change it.`,
      );
    }
    configureRecordsDir(root);
    return { dir: configured, wroteConfig: false };
  }
  const dir = requested ?? DEFAULT_RECORDS_DIR;
  if (dir === DEFAULT_RECORDS_DIR) {
    configureRecordsDir(root);
    return { dir, wroteConfig: false };
  }
  await writeFile(
    join(root, PROJECT_CONFIG_FILE),
    `${JSON.stringify({ dir }, null, 2)}\n`,
    { flag: "wx" },
  );
  configureRecordsDir(root);
  return { dir, wroteConfig: true };
}

function initHandler(
  input: { readonly dir: Option.Option<string> },
  options: WorkflowOptions,
  state: CliExecutionState,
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
      const { dir, wroteConfig } = await resolveInitDir(
        root,
        Option.getOrUndefined(input.dir),
      );
      const createdDirectories = await ensureWorkflowDirectories(root);
      return { dir, wroteConfig, createdDirectories };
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
      onSuccess: ({ dir, wroteConfig, createdDirectories }) => {
        const directoryStatus =
          createdDirectories.length > 0
            ? `Created: ${createdDirectories.join(", ")}.`
            : "Workflow directories already existed.";
        const human = [
          `Workflow repository ready at ${root}.`,
          directoryStatus,
          ...(wroteConfig ? [`Saved ${PROJECT_CONFIG_FILE} (dir: ${dir}).`] : []),
          "",
        ].join("\n");
        writeWorkflowResult(
          {
            ok: true,
            command: "init",
            root,
            dir,
            createdDirectories,
            configWritten: wroteConfig,
          },
          { json: options.json, human },
        );
        state.exitCode = 0;
      },
    }),
  );
}

export function makeInitCommand(state: CliExecutionState) {
  return Command.make(
    "init",
    {
      dir: Flag.string("dir").pipe(
        Flag.withDescription(
          `Records folder name for a new repository (default ${DEFAULT_RECORDS_DIR}); saved in ${PROJECT_CONFIG_FILE}.`,
        ),
        Flag.withMetavar("NAME"),
        Flag.atMost(1),
        Flag.map((values) => Option.fromNullishOr(values[0])),
      ),
    },
    (input) =>
    Effect.gen(function* () {
      const options = yield* workflow;
      yield* initHandler(input, options, state);
    }),
  ).pipe(
    Command.withDescription(
      `Prepare an existing repository by creating the records folder and its plans/ and tasks/ directories, without creating artifacts.`,
    ),
    Command.withExamples([
      {
        command: cmd("init"),
        description: "Initialize workflow files in the current repository.",
      },
      {
        command: cmd("init --dir docs-wiki"),
        description: "Initialize with a custom records folder name.",
      },
      {
        command: cmd("init --root ./another-repository"),
        description: "Initialize another existing repository.",
      },
    ]),
  );
}
