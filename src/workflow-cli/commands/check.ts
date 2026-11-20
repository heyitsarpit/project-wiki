import { resolve } from "node:path";

import { Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/unstable/cli";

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
  formatDiagnostic,
  uniqueDiagnostics,
} from "../diagnostics.js";
import type { CliExecutionState, WorkflowOptions } from "../context.js";
import {
  budgetFlags,
  budgetProblem,
  cutJson,
  cutRows,
  type RowBudget,
} from "../../workflow-output-budget.js";
import { cmd } from "../program.js";
import { RECORDS_DIR } from "../../records-dir.js";
import { checkCommitMessage } from "../../commit-check.js";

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

/** The diagnostics as text lines within the budget, each once, then the line for the rows left out. */
function cutDiagnosticLines(
  diagnostics: readonly Parameters<typeof formatDiagnostic>[0][],
  budget: RowBudget,
): string {
  return cutRows(
    uniqueDiagnostics(diagnostics).map(formatDiagnostic),
    budget,
  )
    .map((line) => `${line}\n`)
    .join("");
}

/** `wk check --commit FILE`: the area and `Refs:` links of a commit message, not the repository. */
function commitCheckHandler(
  file: string,
  root: string,
  options: WorkflowOptions,
  state: CliExecutionState,
  budget: RowBudget,
): Effect.Effect<void, never> {
  return Effect.tryPromise({
    try: () => checkCommitMessage(root, file),
    catch: (error) => error,
  }).pipe(
    Effect.match({
      onFailure: (error) => {
        process.stderr.write(
          `${error instanceof Error ? error.message : String(error)}\n`,
        );
        state.exitCode = 1;
      },
      onSuccess: (diagnostics) => {
        const ok = diagnostics.length === 0;
        const cut = cutJson(diagnostics, budget);
        writeWorkflowResult(
          {
            ok,
            command: "check",
            root,
            diagnostics: cut.rows,
            ...(cut.total === undefined ? {} : { total: cut.total }),
          },
          {
            json: options.json,
            human: ok
              ? "Commit message is valid.\n"
              : `Commit message check found ${diagnostics.length} ${diagnostics.length === 1 ? "diagnostic" : "diagnostics"}:\n${cutDiagnosticLines(diagnostics, budget)}`,
          },
        );
        state.exitCode = ok ? 0 : 1;
      },
    }),
  );
}

function checkHandler(
  input: {
    readonly path: Option.Option<string>;
    readonly commit: Option.Option<string>;
    readonly limit: Option.Option<number>;
    readonly all: boolean;
  },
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

  const problem = budgetProblem(input);
  if (problem !== undefined)
    return Effect.sync(() => {
      state.exitCode = usageError(problem, checkUsage);
    });

  const rootDirectory = resolve(rootFlag ?? positionalPath ?? process.cwd());
  const commitFile = Option.getOrUndefined(input.commit);
  if (commitFile !== undefined)
    return commitCheckHandler(commitFile, rootDirectory, options, state, input);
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
          ? `Repository check found ${diagnostics.length} ${diagnostics.length === 1 ? "diagnostic" : "diagnostics"}:\n${cutDiagnosticLines(diagnostics, input)}`
          : "Repository is valid.\n";
        const cut = cutJson(diagnostics, input);
        writeWorkflowResult(
          {
            ok: response.ok,
            command: "check",
            root: response.root,
            diagnostics: cut.rows,
            ...(cut.total === undefined ? {} : { total: cut.total }),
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
      commit: Flag.string("commit").pipe(
        Flag.withMetavar("FILE"),
        Flag.withDescription(
          "Check a commit message file (a commit-msg hook): area and Refs: links.",
        ),
        Flag.atMost(1),
        Flag.map((values) => Option.fromNullishOr(values[0])),
      ),
      ...budgetFlags,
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
        "  its commits (a library outside git is a warning on stderr).\n" +
        "  --commit FILE checks a commit message instead: its subject starts\n" +
        "  with an area listed in config.json (when it lists any) and every\n" +
        "  Refs: trailer link resolves.",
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
      {
        command: cmd("check --commit .git/COMMIT_EDITMSG"),
        description: "Check a commit message in a commit-msg hook.",
      },
    ]),
  );
}
