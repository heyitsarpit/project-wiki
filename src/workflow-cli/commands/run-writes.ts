import { resolve } from "node:path";

import { Effect, Option } from "effect";
import { Argument, Command } from "effect/unstable/cli";

import {
  openPhaseDrafts,
  type RunWriteRefusal,
} from "../../workflow-run-writes.js";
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
import { cmd, usage as usageLine } from "../program.js";

export const openUsage = `${usageLine("open <@phase.EPIC.P1> [--json] [--root <dir>]")}\n`;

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

/** `wk open`: the run's one small write. */
export function makeRunWriteCommands(state: CliExecutionState) {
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
        command: cmd("open @phase.V3.P4"),
        description: "Open P4's draft Tasks.",
      },
    ]),
  );
  return [open] as const;
}
