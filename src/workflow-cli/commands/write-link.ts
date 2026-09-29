import { resolve } from "node:path";

import { Effect, Option, Schema } from "effect";
import { Argument, Command, Flag } from "effect/unstable/cli";

import {
  WorkflowLinkRequestSchema,
  workflowLinkDescription,
} from "../../workflow-link-application.js";
import type {
  WorkflowLinkApplicationService,
  WorkflowLinkEndpoint,
  WorkflowLinkRequest,
  WorkflowLinkResult,
} from "../../workflow-link-application.js";
import {
  usageError,
  versionOrHelp,
  workflow,
  writeHelpResult,
} from "../context.js";
import type { CliExecutionState, WorkflowOptions } from "../context.js";

export const writeLinkUsage =
  "Usage: workflow write link <add|remove> <source> <target> --type <parent|blocked-by|derives-from|satisfies|spec-trace> [--json] [--root <dir>]\n";

const linkKinds = [
  "parent",
  "blocked-by",
  "derives-from",
  "satisfies",
  "spec-trace",
] as const;

function optionalLinkTypeFlag() {
  return Flag.choice("type", linkKinds).pipe(
    Flag.withMetavar("TYPE"),
    Flag.withDescription("Relationship type to add or remove."),
    Flag.atMost(1),
    Flag.map((values) => Option.fromNullishOr(values[0])),
  );
}

function failUsage(state: CliExecutionState, message?: string): void {
  state.exitCode = usageError(message, writeLinkUsage);
}

function linkRoot(
  options: WorkflowOptions,
  state: CliExecutionState,
): string | undefined {
  const root = Option.getOrUndefined(options.root);
  if (root === "") {
    failUsage(state, "--root requires a directory path.");
    return undefined;
  }
  return resolve(root ?? process.cwd());
}

function parseEndpoint(value: string): WorkflowLinkEndpoint | undefined {
  const logicalId = "([A-Za-z][A-Za-z0-9_-]*)";
  const taskId = "(T\\d+(?:[A-Za-z]\\d*)*)";
  const task = new RegExp(`^@task\\.${logicalId}\\.${taskId}$`).exec(value);
  if (task) return { kind: "task", epicId: task[1]!, taskId: task[2]! };
  const epic = new RegExp(`^@epic\\.${logicalId}$`).exec(value);
  if (epic) return { kind: "epic", epicId: epic[1]! };
  const plan = new RegExp(`^@plan\\.${logicalId}(?:\\.${logicalId})?$`).exec(
    value,
  );
  if (plan) {
    const objectId = value.slice(`@plan.${plan[1]}`.length + 1);
    return {
      kind: "plan",
      planId: plan[1]!,
      ...(objectId.length === 0 ? {} : { objectId }),
    };
  }
  const spec = new RegExp(`^@spec\\.${logicalId}$`).exec(value);
  if (spec) return { kind: "spec", specId: spec[1]! };
  return undefined;
}

function renderFailure(
  result: Extract<WorkflowLinkResult, { readonly ok: false }>,
): string {
  const diagnostics = result.error.diagnostics ?? [];
  return `${result.error.message}\n${diagnostics
    .map(
      ({ filePath, line, code, message }) =>
        `${filePath ? `${filePath}:` : ""}${line}: ${code}: ${message}`,
    )
    .join("\n")}${diagnostics.length ? "\n" : ""}`;
}

function writeLinkResult(
  result: WorkflowLinkResult,
  options: { readonly json: boolean; readonly human: string },
): void {
  process.stdout.write(
    options.json ? `${JSON.stringify(result)}\n` : options.human,
  );
}

function handleLink(
  operation: WorkflowLinkRequest["input"]["operation"],
  input: {
    readonly source: Option.Option<string>;
    readonly target: Option.Option<string>;
    readonly type: Option.Option<WorkflowLinkRequest["input"]["kind"]>;
  },
  options: WorkflowOptions,
  state: CliExecutionState,
  service: WorkflowLinkApplicationService,
): Effect.Effect<void> {
  if (
    versionOrHelp(options, state, () => {
      state.exitCode = writeHelpResult(
        {
          ok: true,
          command: "write link help",
          usage: writeLinkUsage.trimEnd(),
        },
        options,
        writeLinkUsage,
      );
    })
  )
    return Effect.void;

  const root = linkRoot(options, state);
  if (!root) return Effect.void;

  const sourceText = Option.getOrUndefined(input.source);
  const targetText = Option.getOrUndefined(input.target);
  const kind = Option.getOrUndefined(input.type);
  if (sourceText === undefined || targetText === undefined) {
    failUsage(state, "A source and target reference are required.");
    return Effect.void;
  }
  if (kind === undefined) {
    failUsage(state, "--type is required.");
    return Effect.void;
  }
  const source = parseEndpoint(sourceText);
  if (!source) {
    failUsage(state, `Invalid source reference: ${sourceText}`);
    return Effect.void;
  }
  const target = parseEndpoint(targetText);
  if (!target) {
    failUsage(state, `Invalid target reference: ${targetText}`);
    return Effect.void;
  }

  const request = Schema.decodeUnknownSync(WorkflowLinkRequestSchema)({
    version: 1,
    op: "write.link",
    root,
    input: {
      operation,
      kind,
      source,
      target,
    },
  });

  return Effect.tryPromise({
    try: () => service.execute(request),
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
        if (result.op !== request.op || result.root !== root) {
          process.stderr.write(
            "Workflow link service returned a mismatched result.\n",
          );
          state.exitCode = 1;
          return;
        }
        if (!result.ok) {
          if (options.json) {
            writeLinkResult(result, { json: true, human: "" });
          } else {
            process.stderr.write(renderFailure(result));
          }
          state.exitCode = 1;
          return;
        }
        const action = operation === "add" ? "Added" : "Removed";
        writeLinkResult(result, {
          json: options.json,
          human: `${action} ${workflowLinkDescription(request)} at ${result.data.path}.\n`,
        });
        state.exitCode = 0;
      },
    }),
  );
}

export function makeWriteLinkCommand(
  state: CliExecutionState,
  service: WorkflowLinkApplicationService,
) {
  const add = Command.make(
    "add",
    {
      source: Argument.optional(
        Argument.string("source").pipe(
          Argument.withMetavar("SOURCE"),
          Argument.withDescription(
            "Compact reference for the relationship source.",
          ),
        ),
      ),
      target: Argument.optional(
        Argument.string("target").pipe(
          Argument.withMetavar("TARGET"),
          Argument.withDescription(
            "Compact reference for the relationship target.",
          ),
        ),
      ),
      type: optionalLinkTypeFlag(),
    },
    (input) =>
      Effect.gen(function* () {
        const options = yield* workflow;
        yield* handleLink("add", input, options, state, service);
      }),
  ).pipe(
    Command.withDescription("Add one typed workflow relationship."),
    Command.withExamples([
      {
        command:
          "workflow write link add @task.RebuildWorkflow.T2 @task.RebuildWorkflow.T1 --type parent",
        description: "Set T1 as T2's parent task.",
      },
    ]),
  );

  const remove = Command.make(
    "remove",
    {
      source: Argument.optional(
        Argument.string("source").pipe(
          Argument.withMetavar("SOURCE"),
          Argument.withDescription(
            "Compact reference for the relationship source.",
          ),
        ),
      ),
      target: Argument.optional(
        Argument.string("target").pipe(
          Argument.withMetavar("TARGET"),
          Argument.withDescription(
            "Compact reference for the relationship target.",
          ),
        ),
      ),
      type: optionalLinkTypeFlag(),
    },
    (input) =>
      Effect.gen(function* () {
        const options = yield* workflow;
        yield* handleLink("remove", input, options, state, service);
      }),
  ).pipe(
    Command.withDescription("Remove one typed workflow relationship."),
    Command.withExamples([
      {
        command:
          "workflow write link remove @task.RebuildWorkflow.T2 @task.RebuildWorkflow.T1 --type parent",
        description: "Remove T1 as T2's parent task.",
      },
    ]),
  );

  return Command.make("link", {}, () =>
    Effect.gen(function* () {
      const options = yield* workflow;
      if (
        versionOrHelp(options, state, () => {
          state.exitCode = writeHelpResult(
            {
              ok: true,
              command: "write link help",
              usage: writeLinkUsage.trimEnd(),
            },
            options,
            writeLinkUsage,
          );
        })
      )
        return;
      state.exitCode = usageError(undefined, writeLinkUsage);
    }),
  ).pipe(
    Command.withDescription("Add or remove one typed workflow relationship."),
    Command.withExamples([
      {
        command:
          "workflow write link add @task.RebuildWorkflow.T2 @task.RebuildWorkflow.T1 --type parent",
        description: "Add a task parent relationship.",
      },
    ]),
    Command.withSubcommands([add, remove]),
  );
}
