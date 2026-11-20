import { resolve } from "node:path";

import { Effect, Option } from "effect";
import { Command, Flag } from "effect/unstable/cli";

import type { WorkflowApplicationService } from "../../workflow-application.js";
import { escapeTerminalControls } from "../../workflow-query-service.js";
import type { WorkflowStatus } from "../../workflow-wiki.js";
import {
  statusUsage,
  usageError,
  versionOrHelp,
  workflow,
  writeHelpResult,
  writeWorkflowResult,
} from "../context.js";
import type { CliExecutionState, WorkflowOptions } from "../context.js";
import { formatDiagnostic } from "../diagnostics.js";
import {
  budgetFlags,
  budgetProblem,
  cutJson,
  cutRows,
  type RowBudget,
} from "../../workflow-output-budget.js";
import { cmd } from "../program.js";

function statusHuman(status: WorkflowStatus): string {
  const lines = [
    `Repository: ${status.valid ? "valid" : `${status.diagnostics} check diagnostics (run ${cmd("check")})`}`,
    ...status.configDiagnostics.map(formatDiagnostic),
    ...status.warnings.map(
      (warning) => `Warning: ${formatDiagnostic(warning)}`,
    ),
  ];
  for (const epic of status.epics) {
    lines.push(
      `@epic.${epic.id} [${epic.status}] ${epic.title}${epic.loop ? ` — loop ${epic.loop}` : ""}`,
    );
    for (const task of epic.inProgress)
      lines.push(`  in progress: ${task.id} ${task.title}`);
    for (const note of epic.lastNotes)
      lines.push(`  note ${note.timestamp}: ${note.text}`);
  }
  lines.push(
    `Agent decisions: ${status.agentDecisions.length}${status.agentDecisions.length > 0 ? ` (${cmd("status --decisions")} prints them)` : ""}`,
  );
  lines.push(`Ready: ${status.ready.length}`);
  for (const task of status.ready) lines.push(`  ${task.id} ${task.title}`);
  lines.push(
    `Dangling links: ${status.dangling}. Objects with no links: ${status.orphans}.`,
  );
  return `${lines.map(escapeTerminalControls).join("\n")}\n`;
}

/** The text of a decision cut to its first line and at most this many characters. */
const DECISION_TEXT_WIDTH = 100;

function decisionRow(
  decision: NonNullable<WorkflowStatus["decisions"]>[number],
): string {
  const first = (decision.text.split("\n")[0] ?? "").trim();
  const text =
    first.length > DECISION_TEXT_WIDTH
      ? `${first.slice(0, DECISION_TEXT_WIDTH - 1)}…`
      : first;
  return `${decision.address}  ${decision.judge}  ${decision.date}  ${text}`;
}

function decisionsHuman(
  decisions: NonNullable<WorkflowStatus["decisions"]>,
  by: DecisionsBy,
  budget: RowBudget,
): string {
  const lines = [
    `${by === "agent" ? "Agent decisions" : by === "user" ? "User decisions" : "Decisions"}: ${decisions.length}`,
    ...cutRows(decisions.map(decisionRow), budget),
  ];
  return `${lines.map(escapeTerminalControls).join("\n")}\n`;
}

type DecisionsBy = "user" | "agent" | "all";

interface DecisionsInput {
  readonly decisions: boolean;
  readonly by: Option.Option<DecisionsBy>;
  readonly since: Option.Option<string>;
  readonly about: Option.Option<string>;
  readonly limit: Option.Option<number>;
  readonly all: boolean;
}

function statusHandler(
  input: DecisionsInput,
  options: WorkflowOptions,
  state: CliExecutionState,
  service: WorkflowApplicationService,
): Effect.Effect<void> {
  if (
    versionOrHelp(options, state, () => {
      state.exitCode = writeHelpResult(
        {
          ok: true,
          command: "status help",
          usage: statusUsage.slice("Usage: ".length),
        },
        options,
        `${statusUsage}\n`,
      );
    })
  )
    return Effect.void;
  const rootFlag = Option.getOrUndefined(options.root);
  if (rootFlag === "")
    return Effect.sync(() => {
      state.exitCode = usageError("--root requires a directory path.");
    });
  if (
    !input.decisions &&
    (Option.isSome(input.by) ||
      Option.isSome(input.since) ||
      Option.isSome(input.about))
  )
    return Effect.sync(() => {
      state.exitCode = usageError(
        "--by, --since and --about filter the decision listing: use them with --decisions.",
      );
    });
  const problem = budgetProblem(input);
  if (problem !== undefined)
    return Effect.sync(() => {
      state.exitCode = usageError(problem, statusUsage);
    });
  if (!input.decisions && (Option.isSome(input.limit) || input.all))
    return Effect.sync(() => {
      state.exitCode = usageError(
        "--limit and --all cut the decision listing: use them with --decisions.",
      );
    });
  const by = Option.getOrElse(input.by, () => "agent" as const);
  const since = Option.getOrUndefined(input.since);
  const about = Option.getOrUndefined(input.about);
  if (since !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(since))
    return Effect.sync(() => {
      state.exitCode = usageError("--since takes a date: YYYY-MM-DD.");
    });
  const root = resolve(rootFlag ?? process.cwd());
  return Effect.tryPromise({
    try: () =>
      service.execute({
        version: 1,
        op: "query.status",
        root,
        input: input.decisions
          ? {
              decisions: {
                by,
                ...(since === undefined ? {} : { since }),
                ...(about === undefined ? {} : { about }),
              },
            }
          : {},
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
      onSuccess: (result) => {
        if (!result.ok) {
          writeWorkflowResult(
            { ok: false, command: "status", root, error: result.error.message },
            { json: options.json, human: "" },
          );
          if (!options.json) process.stderr.write(`${result.error.message}\n`);
          state.exitCode = 1;
          return;
        }
        if (input.decisions) {
          const decisions = result.data.decisions ?? [];
          const cut = cutJson(decisions, input);
          writeWorkflowResult(
            {
              ok: true,
              command: "status",
              root,
              valid: result.data.valid,
              configDiagnostics: result.data.configDiagnostics,
              decisions: cut.rows,
              ...(cut.total === undefined ? {} : { total: cut.total }),
            },
            { json: options.json, human: decisionsHuman(decisions, by, input) },
          );
          state.exitCode = 0;
          return;
        }
        const { decisions: _listing, ...home } = result.data;
        writeWorkflowResult(
          { ok: true, command: "status", root, ...home },
          { json: options.json, human: statusHuman(home) },
        );
        state.exitCode = 0;
      },
    }),
  );
}

/** `wk status`: the derived home view; nothing it shows is stored. */
export function makeStatusCommand(
  state: CliExecutionState,
  service: WorkflowApplicationService,
) {
  const flags = {
    decisions: Flag.boolean("decisions").pipe(
      Flag.withDescription(
        "Print one line per decision: address, judge, date and the start of its text.",
      ),
      Flag.atMost(1),
      Flag.map((values) => values.length > 0),
    ),
    by: Flag.choice("by", ["user", "agent", "all"] as const).pipe(
      Flag.withDescription(
        "With --decisions: whose decisions to list (default agent).",
      ),
      Flag.atMost(1),
      Flag.map((values) => Option.fromNullishOr(values[0])),
    ),
    since: Flag.string("since").pipe(
      Flag.withDescription(
        "With --decisions: only decisions dated on or after YYYY-MM-DD.",
      ),
      Flag.withMetavar("DATE"),
      Flag.atMost(1),
      Flag.map((values) => Option.fromNullishOr(values[0])),
    ),
    about: Flag.string("about").pipe(
      Flag.withDescription(
        "With --decisions: only decisions whose paragraph links this record.",
      ),
      Flag.withMetavar("REF"),
      Flag.atMost(1),
      Flag.map((values) => Option.fromNullishOr(values[0])),
    ),
    ...budgetFlags,
  };
  return Command.make("status", flags, (input) =>
    Effect.gen(function* () {
      const options = yield* workflow;
      yield* statusHandler(input, options, state, service);
    }),
  ).pipe(
    Command.withShortDescription(
      "Show Epics, agent decisions, ready work, and link health.",
    ),
    Command.withDescription(
      "Show Epics, agent decisions, ready work, and link health.\n" +
        "  Each Epic shows its in-progress Tasks first, then its loop skill and\n" +
        "  last three notes. Agent decisions are counted from their\n" +
        "  [decided: agent ROLE DATE] tags in Markdown records, notes and\n" +
        "  comments, and from the older Decision (agent, date): lead-ins;\n" +
        "  open questions and accepted-but-unmerged items come from tags too.\n" +
        "  --decisions prints one line per decision; `wk show ADDRESS` prints it whole.\n" +
        "  Link health counts dangling links and orphans. Derived, never stored.",
    ),
    Command.withExamples([
      {
        command: cmd("status --root ./repo"),
        description: "Show the derived home view of a repository.",
      },
    ]),
  );
}
