import { resolve } from "node:path";

import { Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/unstable/cli";

import {
  validateWorkflowResult,
  type WorkflowApplicationService,
} from "../../workflow-application.js";
import { renderWorkflowBrief } from "../../workflow-brief.js";
import {
  briefUsage,
  usageError,
  versionOrHelp,
  workflow,
  writeFailure,
  writeHelpResult,
  writeWorkflowResult,
} from "../context.js";
import type { CliExecutionState, WorkflowOptions } from "../context.js";
import { cmd } from "../program.js";

function briefHandler(
  input: {
    readonly reference: Option.Option<string>;
    readonly check: boolean;
  },
  options: WorkflowOptions,
  state: CliExecutionState,
  service: WorkflowApplicationService,
): Effect.Effect<void> {
  if (
    versionOrHelp(options, state, () => {
      state.exitCode = writeHelpResult(
        {
          ok: true,
          command: "brief help",
          usage: briefUsage.slice("Usage: ".length),
        },
        options,
        `${briefUsage}\n`,
      );
    })
  )
    return Effect.void;
  const reference = Option.getOrUndefined(input.reference);
  if (!reference)
    return Effect.sync(() => {
      state.exitCode = usageError(briefUsage, briefUsage);
    });
  const rootFlag = Option.getOrUndefined(options.root);
  if (rootFlag === "")
    return Effect.sync(() => {
      state.exitCode = usageError("--root requires a directory path.");
    });
  const root = resolve(rootFlag ?? process.cwd());
  return Effect.tryPromise({
    try: () =>
      service.execute({
        version: 1,
        op: "query.brief",
        root,
        input: { reference },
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
      onSuccess: (value) => {
        const result = validateWorkflowResult(value);
        if (result.op !== "query.brief") {
          process.stderr.write(
            "Workflow brief service returned a mismatched result.\n",
          );
          state.exitCode = 1;
          return;
        }
        if (!result.ok) {
          writeFailure(
            { ok: false, command: "brief", root, error: result.error.message },
            { json: options.json, human: `${result.error.message}\n` },
          );
          state.exitCode = 1;
          return;
        }
        const failed = input.check && result.data.missing.length > 0;
        writeWorkflowResult(
          { ok: !failed, command: "brief", root, ...result.data },
          { json: options.json, human: renderWorkflowBrief(result.data) },
        );
        state.exitCode = failed ? 1 : 0;
      },
    }),
  );
}

/** `wk brief @task.EPIC.Tn`: what a lead needs for one Task, read-only. */
export function makeBriefCommand(
  state: CliExecutionState,
  service: WorkflowApplicationService,
  jsonHelp = false,
) {
  const referenceArgument = Argument.string("reference").pipe(
    Argument.withMetavar("@task.EPIC.T1"),
    Argument.withDescription("The Task to brief."),
  );
  return Command.make(
    "brief",
    {
      reference: jsonHelp
        ? Argument.optional(referenceArgument)
        : referenceArgument.pipe(
            Argument.map((reference) => Option.some(reference)),
          ),
      check: Flag.boolean("check").pipe(
        Flag.withDescription("Exit 1 when a record the Task links is missing."),
        Flag.atMost(1),
        Flag.map((values) => values.length > 0),
      ),
    },
    (input) =>
      Effect.gen(function* () {
        const options = yield* workflow;
        yield* briefHandler(input, options, state, service);
      }),
  ).pipe(
    Command.withShortDescription("Print what a lead needs for one Task."),
    Command.withDescription(
      "Print what a lead needs for one Task, in order:\n" +
        "  its phase card; the Task as show prints it; one line (id, file:line, how\n" +
        "  linked, title) per Spec or Plan item it links and per Spec whose\n" +
        "  relationship field links it, with no body text (open one with show);\n" +
        "  the Epic's ## Constraints bullets whose scope (after the last ; of the\n" +
        "  final parenthesis: whole run, P4, P3 to P10) covers the phase, unreadable\n" +
        "  scopes included; and one line per Epic note that links the Task or a\n" +
        "  listed item. Read-only; --check exits 1 when a linked record is missing.",
    ),
    Command.withExamples([
      {
        command: cmd("brief @task.V3.T16"),
        description: "Brief the lead of one Task.",
      },
      {
        command: cmd("brief @task.V3.T16 --check --json"),
        description: "Structured brief; exit 1 on a missing link.",
      },
    ]),
  );
}
