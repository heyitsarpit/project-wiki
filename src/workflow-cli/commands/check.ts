import { resolve } from "node:path";

import { Effect, Option } from "effect";
import { Argument, Command } from "effect/unstable/cli";

import { checkRepository } from "../../repository-check.js";
import {
  checkUsage,
  helpText,
  usageError,
  versionOrHelp,
  workflow,
  writeHelpResult,
  writeWorkflowResult,
} from "../context.js";
import type { CliExecutionState, WorkflowOptions } from "../context.js";

function checkHelp(
  options: { readonly json: boolean },
  state: CliExecutionState,
): void {
  const usage = checkUsage.slice("Usage: ".length);
  state.exitCode = writeHelpResult(
    { ok: true, command: "check help", usage },
    options,
    `${checkUsage}\n`,
  );
}

function checkHandler(
  input: { readonly path: Option.Option<string> },
  options: WorkflowOptions,
  state: CliExecutionState,
): Effect.Effect<void, never> {
  if (versionOrHelp(options, state, () => checkHelp(options, state)))
    return Effect.void;

  const rootFlag = Option.getOrUndefined(options.root);
  const positionalPath = Option.getOrUndefined(input.path);
  if (rootFlag === "") {
    return Effect.sync(() => {
      state.exitCode = usageError("--root requires a directory path.");
    });
  }
  if (rootFlag !== undefined && positionalPath !== undefined) {
    return Effect.sync(() => {
      state.exitCode = usageError(checkUsage, helpText);
    });
  }

  const rootDirectory = resolve(rootFlag ?? positionalPath ?? process.cwd());
  return Effect.tryPromise({
    try: () => checkRepository(rootDirectory),
    catch: (error) => error,
  }).pipe(
    Effect.match({
      onFailure: (error) => {
        process.stderr.write(
          `${error instanceof Error ? error.message : String(error)}\n`,
        );
        state.exitCode = 1;
      },
      onSuccess: (check) => {
        const result = {
          ok: check.ok,
          command: "check",
          root: rootDirectory,
          diagnostics: check.diagnostics,
        };
        const human = check.diagnostics.length
          ? `Repository check found ${check.diagnostics.length} ${check.diagnostics.length === 1 ? "diagnostic" : "diagnostics"}:\n${check.diagnostics
              .map(
                ({ filePath, line, code, message }) =>
                  `${filePath}:${line}: ${code}: ${message}`,
              )
              .join("\n")}\n`
          : "Repository is valid.\n";
        writeWorkflowResult(result, { json: options.json, human });
        state.exitCode = check.ok ? 0 : 1;
      },
    }),
  );
}

export function makeCheckCommand(state: CliExecutionState) {
  return Command.make(
    "check",
    { path: Argument.optional(Argument.string("path")) },
    (input) =>
      Effect.gen(function* () {
        const options = yield* workflow;
        yield* checkHandler(input, options, state);
      }),
  ).pipe(
    Command.withDescription(
      "Check repository artifacts and graph consistency.",
    ),
  );
}
