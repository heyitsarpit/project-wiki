import { resolve } from "node:path";

import { Effect, Option } from "effect";
import { Argument, Command } from "effect/unstable/cli";

import {
  validateWorkflowResult,
  type WorkflowApplicationService,
} from "../../workflow-application.js";
import {
  checkUsage,
  helpText,
  usageError,
  versionOrHelp,
  workflow,
  writeHelpResult,
  writeWorkflowResult,
} from "../context.js";
import {
  diagnosticLines,
  formatDiagnostic,
  uniqueDiagnostics,
} from "../diagnostics.js";
import type { CliExecutionState, WorkflowOptions } from "../context.js";
import { cmd } from "../program.js";
import { RECORDS_DIR } from "../../records-dir.js";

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
  applicationService: WorkflowApplicationService,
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
    try: () =>
      applicationService.execute({
        version: 1,
        op: "check",
        root: rootDirectory,
      }),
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
        const response = validateWorkflowResult(check);
        if (response.op !== "check") {
          process.stderr.write(
            "Workflow check service returned a mismatched result.\n",
          );
          state.exitCode = 1;
          return;
        }
        if ("error" in response) {
          process.stderr.write(`${response.error.message}\n`);
          state.exitCode = 1;
          return;
        }
        const diagnostics = uniqueDiagnostics(response.data.diagnostics);
        const warnings = response.data.warnings ?? [];
        if (!options.json)
          for (const warning of warnings)
            process.stderr.write(`Warning: ${formatDiagnostic(warning)}\n`);
        const human = diagnostics.length
          ? `Repository check found ${diagnostics.length} ${diagnostics.length === 1 ? "diagnostic" : "diagnostics"}:\n${diagnosticLines(diagnostics)}`
          : "Repository is valid.\n";
        writeWorkflowResult(
          {
            ok: response.ok,
            command: "check",
            root: response.root,
            diagnostics,
            ...(warnings.length === 0 ? {} : { warnings }),
          },
          { json: options.json, human },
        );
        state.exitCode = response.ok ? 0 : 1;
      },
    }),
  );
}

export function makeCheckCommand(
  state: CliExecutionState,
  applicationService: WorkflowApplicationService,
) {
  return Command.make(
    "check",
    {
      path: Argument.optional(
        Argument.string("path").pipe(
          Argument.withMetavar("DIRECTORY"),
          Argument.withDescription("Repository directory to check."),
        ),
      ),
    },
    (input) =>
      Effect.gen(function* () {
        const options = yield* workflow;
        yield* checkHandler(input, options, state, applicationService);
      }),
  ).pipe(
    Command.withShortDescription(
      "Validate repository artifacts, graph and links.",
    ),
    Command.withDescription(
      "Validate repository artifacts, graph and links.\n" +
        "  Resolves @ links in prose, code:PATH[#TEXT] and skill:NAME[#heading]\n" +
        `  (the skills array in ${RECORDS_DIR}/config.json); fails on dangling links.\n` +
        "  Also checks Epic loop fields, note order and phase field order, and\n" +
        "  that an Epic's skill LIBRARY@REVISION names a skills root and one of\n" +
        "  its commits (a library outside git is a warning on stderr).",
    ),
    Command.withExamples([
      {
        command: cmd("check"),
        description: "Check the current repository.",
      },
      {
        command: cmd("check ./other-repository"),
        description: "Check another repository.",
      },
    ]),
  );
}
