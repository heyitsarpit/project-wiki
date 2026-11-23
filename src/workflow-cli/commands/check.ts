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
  cutJsonGroups,
  groupBy,
  groupRows,
  type RowBudget,
} from "../../workflow-output-budget.js";
import { cmd } from "../program.js";
import { RECORDS_DIR } from "../../records-dir.js";
import { checkCommitMessage } from "../../commit-check.js";
import { fixCodeSpanLinks } from "../../code-span-link-fix.js";
import { fixableWarningCodes } from "../../workflow-links.js";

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

/**
 * The diagnostics grouped by code: a `CODE (count)` line, up to `--limit` rows of the group (5 by default), and
 * `… and N more` when the group was cut; one last line names the flags when any group was.
 */
function groupedDiagnosticLines(
  diagnostics: readonly Parameters<typeof formatDiagnostic>[0][],
  budget: RowBudget,
): string {
  const cap = groupRows(budget);
  let cut = false;
  const lines = groupBy(uniqueDiagnostics(diagnostics), ({ code }) => code).flatMap(
    (group) => {
      const left = group.rows.length - cap;
      cut ||= left > 0;
      return [
        `${group.key} (${group.rows.length})`,
        ...group.rows.slice(0, cap).map(formatDiagnostic),
        ...(left > 0 ? [`… and ${left} more (--limit N or --all)`] : []),
      ];
    },
  );
  if (cut)
    lines.push("--limit N shows N rows per code; --all shows every row.");
  return lines.map((line) => `${line}\n`).join("");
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
        const cut = cutJsonGroups(diagnostics, ({ code }) => code, budget);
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
              : `Commit message check found ${diagnostics.length} ${diagnostics.length === 1 ? "diagnostic" : "diagnostics"}:\n${groupedDiagnosticLines(diagnostics, budget)}`,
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
    readonly fix: boolean;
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
  if (commitFile !== undefined && input.fix)
    return Effect.sync(() => {
      state.exitCode = usageError("--fix does not combine with --commit.", checkUsage);
    });
  if (commitFile !== undefined)
    return commitCheckHandler(commitFile, rootDirectory, options, state, input);
  return Effect.tryPromise({
    try: async () => {
      if (input.fix) {
        const fixed = await fixCodeSpanLinks(rootDirectory);
        if (!options.json)
          process.stderr.write(
            fixed.fixed === 0
              ? "Nothing to fix.\n"
              : `Fixed ${fixed.fixed} ${fixed.fixed === 1 ? "link" : "links"} in ${fixed.files.length} ${fixed.files.length === 1 ? "file" : "files"}: wrote code-span links without their backticks.\n`,
          );
      }
      return applicationService.execute({
        version: 1,
        op: "check",
        root: rootDirectory,
      });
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
        if (!options.json) {
          for (const warning of warnings)
            process.stderr.write(`Warning: ${formatDiagnostic(warning)}\n`);
          const fixable = warnings.filter(({ code }) =>
            fixableWarningCodes.has(code),
          ).length;
          if (fixable > 0)
            process.stderr.write(
              `${fixable} of these ${fixable === 1 ? "warning is" : "warnings are"} auto-fixable: run \`${cmd("check --fix")}\`.\n`,
            );
        }
        const human = diagnostics.length
          ? `Repository check found ${diagnostics.length} ${diagnostics.length === 1 ? "diagnostic" : "diagnostics"}:\n${groupedDiagnosticLines(diagnostics, input)}`
          : "Repository is valid.\n";
        const cut = cutJsonGroups(diagnostics, ({ code }) => code, input);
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
      fix: Flag.boolean("fix").pipe(
        Flag.withDescription(
          "Repair the auto-fixable warnings (a link written inside backticks) before checking.",
        ),
        Flag.withDefault(false),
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
        "  --fix first rewrites each auto-fixable warning (a link written inside\n" +
        "  backticks, so not a link) and then checks; warnings that can be fixed\n" +
        "  say so on stderr.\n" +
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
        command: cmd("check --fix"),
        description: "Fix what can be fixed, then check.",
      },
      {
        command: cmd("check --commit .git/COMMIT_EDITMSG"),
        description: "Check a commit message in a commit-msg hook.",
      },
    ]),
  );
}
