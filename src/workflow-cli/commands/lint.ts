import { resolve } from "node:path";

import { Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/unstable/cli";

import {
  lintExplanations,
  lintWorkflowRepository,
} from "../../workflow-lint.js";
import {
  helpText,
  lintUsage,
  usageError,
  versionOrHelp,
  workflow,
  writeHelpResult,
  writeWorkflowResult,
} from "../context.js";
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

function lintHelp(
  options: { readonly json: boolean },
  state: CliExecutionState,
): void {
  const usage = lintUsage.slice("Usage: ".length);
  state.exitCode = writeHelpResult(
    { ok: true, command: "lint help", usage },
    options,
    `${lintUsage}\n`,
  );
}

function lintHuman(
  findings: readonly {
    readonly code: string;
    readonly file: string;
    readonly line: number;
    readonly message: string;
    readonly detail?: string;
    readonly severity?: "info";
  }[],
  budget: RowBudget,
): string {
  if (findings.length === 0) return "No workflow lint findings.\n";
  const cap = groupRows(budget);
  const groups = [...groupBy(findings, ({ code }) => code)].sort(
    (left, right) =>
      right.rows.length - left.rows.length || left.key.localeCompare(right.key),
  );
  let cut = false;
  const lines = groups.flatMap(({ key, rows }) => {
    const explanation =
      lintExplanations[key as keyof typeof lintExplanations] ??
      (rows.every(({ message }) => message === rows[0]!.message)
        ? rows[0]!.message
        : undefined);
    const shared = explanation !== undefined;
    const info = rows.every(({ severity }) => severity === "info");
    const left = rows.length - cap;
    cut ||= left > 0;
    return [
      `${key} (${rows.length})${info ? " info" : ""}${shared ? `: ${explanation}` : ""}`,
      ...rows
        .slice(0, cap)
        .map(
          ({ file, line, detail, message, severity }) =>
            `  ${file}:${line}${(detail ?? (message === explanation ? undefined : message)) === undefined ? "" : `  ${detail ?? message}`}${severity === "info" && !info ? " (info)" : ""}`,
        ),
      ...(left > 0 ? [`  … and ${left} more (--limit N or --all)`] : []),
    ];
  });
  return `${[
    `Workflow lint found ${findings.length} ${findings.length === 1 ? "finding" : "findings"} in ${groups.length} ${groups.length === 1 ? "code" : "codes"}:`,
    ...lines,
    ...(cut ? ["--limit N shows N rows per code; --all shows every row."] : []),
  ].join("\n")}\n`;
}

function lintHandler(
  input: {
    readonly path: Option.Option<string>;
    readonly strict: boolean;
    readonly limit: Option.Option<number>;
    readonly all: boolean;
  },
  options: WorkflowOptions,
  state: CliExecutionState,
): Effect.Effect<void> {
  if (versionOrHelp(options, state, () => lintHelp(options, state)))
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
      state.exitCode = usageError(lintUsage, helpText);
    });
  }

  const problem = budgetProblem(input);
  if (problem !== undefined)
    return Effect.sync(() => {
      state.exitCode = usageError(problem, lintUsage);
    });

  const root = resolve(rootFlag ?? positionalPath ?? process.cwd());
  return Effect.tryPromise({
    try: () => lintWorkflowRepository(root),
    catch: (error) => error,
  }).pipe(
    Effect.match({
      onFailure: (error) => {
        process.stderr.write(
          `${error instanceof Error ? error.message : String(error)}\n`,
        );
        state.exitCode = 1;
      },
      onSuccess: (findings) => {
        const ok =
          !input.strict ||
          findings.every(({ severity }) => severity === "info");
        const cut = cutJsonGroups(findings, ({ code }) => code, input);
        writeWorkflowResult(
          {
            ok,
            command: "lint",
            root,
            findings: cut.rows,
            ...(cut.total === undefined ? {} : { total: cut.total }),
          },
          { json: options.json, human: lintHuman(findings, input) },
        );
        state.exitCode = ok ? 0 : 1;
      },
    }),
  );
}

export function makeLintCommand(state: CliExecutionState) {
  return Command.make(
    "lint",
    {
      path: Argument.optional(
        Argument.string("path").pipe(
          Argument.withMetavar("DIRECTORY"),
          Argument.withDescription("Repository directory to lint."),
        ),
      ),
      strict: Flag.boolean("strict").pipe(
        Flag.withDescription("Exit 1 when advisory findings are present."),
        Flag.atMost(1),
        Flag.map((values) => values.length > 0),
        Flag.withDefault(false),
      ),
      ...budgetFlags,
    },
    (input) =>
      Effect.gen(function* () {
        const options = yield* workflow;
        yield* lintHandler(input, options, state);
      }),
  ).pipe(
    Command.withDescription("Report advisory Plan and Markdown findings."),
    Command.withExamples([
      {
        command: cmd("lint --root ./repo"),
        description: "Report advisory findings without changing files.",
      },
      {
        command: cmd("lint --strict"),
        description: "Exit 1 when findings are present.",
      },
    ]),
  );
}
