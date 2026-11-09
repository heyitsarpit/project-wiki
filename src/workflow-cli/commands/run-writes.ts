import { resolve } from "node:path";

import { Effect, Option } from "effect";
import { Argument, Command } from "effect/unstable/cli";

import {
  markDecisionRead,
  openPhaseDrafts,
  type DecisionTarget,
  type RunWriteRefusal,
} from "../../workflow-run-writes.js";
import { isWorkflowTimestamp } from "../../workflow-artifacts.js";
import { escapeTerminalControls } from "../../workflow-query-service.js";
import {
  usageError,
  versionOrHelp,
  workflow,
  writeHelpResult,
  writeWorkflowResult,
} from "../context.js";
import type { CliExecutionState, WorkflowOptions } from "../context.js";
import { refusalText } from "../diagnostics.js";

export const readUsage =
  "Usage: workflow read <PATH:LINE|NOTE_TIMESTAMP> [--json] [--root <dir>]\n";
export const openUsage =
  "Usage: workflow open <@phase.EPIC.P1> [--json] [--root <dir>]\n";

function parseDecisionTarget(value: string): DecisionTarget | undefined {
  if (isWorkflowTimestamp(value)) return { kind: "note", timestamp: value };
  const line = /^(.+):(\d+)$/.exec(value);
  return line
    ? { kind: "line", filePath: line[1]!, line: Number(line[2]) }
    : undefined;
}

function rootOf(
  options: WorkflowOptions,
  state: CliExecutionState,
  usage: string,
): string | undefined {
  const rootFlag = Option.getOrUndefined(options.root);
  if (rootFlag === "") {
    state.exitCode = usageError("--root requires a directory path.", usage);
    return undefined;
  }
  return resolve(rootFlag ?? process.cwd());
}

function help(
  command: string,
  usage: string,
  options: WorkflowOptions,
  state: CliExecutionState,
): boolean {
  return versionOrHelp(options, state, () => {
    state.exitCode = writeHelpResult(
      {
        ok: true,
        command: `${command} help`,
        usage: usage.trimEnd().slice("Usage: ".length),
      },
      options,
      usage,
    );
  });
}

function writeRefusal(
  command: string,
  root: string,
  target: string,
  refusal: RunWriteRefusal,
  options: WorkflowOptions,
  state: CliExecutionState,
): void {
  const text = refusalText(refusal.message, refusal.diagnostics);
  if (options.json)
    writeWorkflowResult(
      {
        ok: false,
        command,
        root,
        target,
        error: {
          message: refusal.message,
          diagnostics: refusal.diagnostics,
        },
      },
      { json: true, human: "" },
    );
  else
    process.stderr.write(
      text
        .split("\n")
        .map((line) => escapeTerminalControls(line))
        .join("\n"),
    );
  state.exitCode = 1;
}

function failure(state: CliExecutionState) {
  return (error: unknown) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    state.exitCode = 1;
  };
}

function handleRead(
  target: string,
  options: WorkflowOptions,
  state: CliExecutionState,
): Effect.Effect<void> {
  if (help("read", readUsage, options, state)) return Effect.void;
  const decision = parseDecisionTarget(target);
  if (!decision)
    return Effect.sync(() => {
      state.exitCode = usageError(
        `Invalid read target "${target}": give PATH:LINE as workflow status prints it, or an Epic note's timestamp.`,
        readUsage,
      );
    });
  const root = rootOf(options, state, readUsage);
  if (root === undefined) return Effect.void;
  return Effect.tryPromise({
    try: () => markDecisionRead(root, decision),
    catch: (error) => error,
  }).pipe(
    Effect.match({
      onFailure: failure(state),
      onSuccess: (result) => {
        if (!result.ok) {
          writeRefusal("read", root, target, result, options, state);
          return;
        }
        writeWorkflowResult(
          {
            ok: true,
            command: "read",
            root,
            filePath: result.filePath,
            line: result.line,
          },
          {
            json: options.json,
            human: `${escapeTerminalControls(
              `Read: ${result.filePath}:${result.line} ${result.text}`,
            )}\n`,
          },
        );
        state.exitCode = 0;
      },
    }),
  );
}

function handleOpen(
  target: string,
  options: WorkflowOptions,
  state: CliExecutionState,
): Effect.Effect<void> {
  if (help("open", openUsage, options, state)) return Effect.void;
  const phase =
    /^@phase\.([A-Za-z][A-Za-z0-9_-]*)\.(P\d+(?:[A-Za-z]\d*)*)$/.exec(target);
  if (!phase)
    return Effect.sync(() => {
      state.exitCode = usageError(
        `Invalid open target "${target}": give a phase, @phase.EPIC.P1.`,
        openUsage,
      );
    });
  const root = rootOf(options, state, openUsage);
  if (root === undefined) return Effect.void;
  return Effect.tryPromise({
    try: () => openPhaseDrafts(root, phase[1]!, phase[2]!),
    catch: (error) => error,
  }).pipe(
    Effect.match({
      onFailure: failure(state),
      onSuccess: (result) => {
        if (!result.ok) {
          writeRefusal("open", root, target, result, options, state);
          return;
        }
        const count = result.opened.length;
        writeWorkflowResult(
          {
            ok: true,
            command: "open",
            root,
            target,
            path: result.filePath,
            opened: result.opened.map((id) => `@task.${phase[1]}.${id}`),
          },
          {
            json: options.json,
            human:
              count === 0
                ? `No draft Tasks in ${target}.\n`
                : `Opened ${count} draft ${count === 1 ? "Task" : "Tasks"} in ${target}: ${result.opened.join(", ")}.\n`,
          },
        );
        state.exitCode = 0;
      },
    }),
  );
}

/** `workflow read` and `workflow open`: the run's two small writes. */
export function makeRunWriteCommands(state: CliExecutionState) {
  const read = Command.make(
    "read",
    {
      target: Argument.string("target").pipe(
        Argument.withMetavar("PATH:LINE|NOTE_TIMESTAMP"),
        Argument.withDescription(
          "The decision: its line as workflow status prints it, or the timestamp of the Epic note that holds it.",
        ),
      ),
    },
    ({ target }) =>
      Effect.gen(function* () {
        const options = yield* workflow;
        yield* handleRead(target, options, state);
      }),
  ).pipe(
    Command.withShortDescription("Mark a decision read by the user."),
    Command.withDescription(
      "Mark a decision read by the user.\n" +
        "  Flips its User's read: pending to done in place, the one in-place\n" +
        "  edit a note permits; workflow status stops listing it. Refused when\n" +
        "  the target is not a decision pending the user's read.",
    ),
    Command.withExamples([
      {
        command: "workflow read workflow/tasks/V3/epic.task:320",
        description: "Mark the decision whose lead is on that line read.",
      },
      {
        command: "workflow read 2026-11-09T13:50:00Z",
        description: "Mark the one pending decision in that Epic note read.",
      },
    ]),
  );
  const open = Command.make(
    "open",
    {
      target: Argument.string("target").pipe(
        Argument.withMetavar("@phase.EPIC.P1"),
        Argument.withDescription("The phase whose draft Tasks open."),
      ),
    },
    ({ target }) =>
      Effect.gen(function* () {
        const options = yield* workflow;
        yield* handleOpen(target, options, state);
      }),
  ).pipe(
    Command.withShortDescription("Open every draft Task of a phase."),
    Command.withDescription(
      "Open every draft Task of a phase.\n" +
        "  Each draft Task becomes open in one checked write; reports how many.\n" +
        "  Refused unless the Epic is active (approved by the user).",
    ),
    Command.withExamples([
      {
        command: "workflow open @phase.V3.P4",
        description: "Open P4's draft Tasks.",
      },
    ]),
  );
  return [read, open] as const;
}
