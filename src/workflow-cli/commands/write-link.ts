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
import { parseDocumentReference } from "../../workflow-document-query.js";
import {
  usageError,
  versionOrHelp,
  workflow,
  writeHelpResult,
} from "../context.js";
import { refusalText } from "../diagnostics.js";
import type { CliExecutionState, WorkflowOptions } from "../context.js";
import { cmd, usage as usageLine } from "../program.js";

export const writeLinkUsage = `${usageLine("link <source> <target> --type <parent|blocked-by|derives-from|satisfies|spec-trace> [--json] [--root <dir>]")}\n`;
const unlinkUsage = `${usageLine("unlink <source> <target> --type <parent|blocked-by|derives-from|satisfies|spec-trace> [--json] [--root <dir>]")}\n`;

const linkKinds = [
  "parent",
  "blocked-by",
  "derives-from",
  "satisfies",
  "spec-trace",
  "supersedes",
] as const;

function linkTypeFlag(jsonHelp: boolean) {
  const flag = Flag.choice("type", linkKinds).pipe(
    Flag.withMetavar("TYPE"),
    Flag.withDescription("Required relationship type to add or remove."),
  );
  return jsonHelp
    ? flag.pipe(Flag.optional)
    : flag.pipe(
        Flag.between(1, 1),
        Flag.map((values) => values[0]!),
      );
}

function optionalInput<A>(value: A | Option.Option<A>): A | undefined {
  return Option.isOption(value) ? Option.getOrUndefined(value) : value;
}

function failUsage(
  state: CliExecutionState,
  usage: string,
  message?: string,
): void {
  state.exitCode = usageError(message, usage);
}

function linkRoot(
  options: WorkflowOptions,
  state: CliExecutionState,
  usage: string,
): string | undefined {
  const root = Option.getOrUndefined(options.root);
  if (root === "") {
    failUsage(state, usage, "--root requires a directory path.");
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
  const document = parseDocumentReference(value);
  if (document)
    return {
      kind: "document",
      documentKind: document.kind,
      name: document.name,
      ...(document.slug === undefined ? {} : { slug: document.slug }),
    };
  return undefined;
}

function renderFailure(
  result: Extract<WorkflowLinkResult, { readonly ok: false }>,
): string {
  return refusalText(result.error.message, result.error.diagnostics ?? []);
}

function writeLinkResult(
  result: WorkflowLinkResult,
  options: { readonly json: boolean; readonly human: string },
): void {
  if (options.json) process.stdout.write(`${JSON.stringify(result)}\n`);
  else (result.ok ? process.stdout : process.stderr).write(options.human);
}

function handleLink(
  operation: WorkflowLinkRequest["input"]["operation"],
  input: {
    readonly source: string | Option.Option<string>;
    readonly target: string | Option.Option<string>;
    readonly type:
      | WorkflowLinkRequest["input"]["kind"]
      | Option.Option<WorkflowLinkRequest["input"]["kind"]>;
  },
  options: WorkflowOptions,
  state: CliExecutionState,
  service: WorkflowLinkApplicationService,
): Effect.Effect<void> {
  const command = operation === "add" ? "link" : "unlink";
  const usage = operation === "add" ? writeLinkUsage : unlinkUsage;
  if (
    versionOrHelp(options, state, () => {
      state.exitCode = writeHelpResult(
        {
          ok: true,
          command: `${command} help`,
          usage: usage.trimEnd(),
        },
        options,
        usage,
      );
    })
  )
    return Effect.void;

  const root = linkRoot(options, state, usage);
  if (!root) return Effect.void;

  const sourceText = optionalInput(input.source);
  const targetText = optionalInput(input.target);
  const kind = optionalInput(input.type);
  if (sourceText === undefined || targetText === undefined) {
    failUsage(state, usage, "A source and target reference are required.");
    return Effect.void;
  }
  if (kind === undefined) {
    failUsage(state, usage, "--type is required.");
    return Effect.void;
  }
  const source = parseEndpoint(sourceText);
  if (!source) {
    failUsage(state, usage, `Invalid source reference: ${sourceText}`);
    return Effect.void;
  }
  const target = parseEndpoint(targetText);
  if (!target) {
    failUsage(state, usage, `Invalid target reference: ${targetText}`);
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

export function makeWriteLinkCommands(
  state: CliExecutionState,
  service: WorkflowLinkApplicationService,
  jsonHelp = false,
) {
  const sourceArgument = Argument.string("source").pipe(
    Argument.withMetavar("SOURCE"),
    Argument.withDescription("Compact reference for the relationship source."),
  );
  const targetArgument = Argument.string("target").pipe(
    Argument.withMetavar("TARGET"),
    Argument.withDescription("Compact reference for the relationship target."),
  );
  const source = jsonHelp ? Argument.optional(sourceArgument) : sourceArgument;
  const target = jsonHelp ? Argument.optional(targetArgument) : targetArgument;

  const add = Command.make(
    "link",
    {
      source,
      target,
      type: linkTypeFlag(jsonHelp),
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
        command: cmd(
          "link @task.RebuildWorkflow.T2 @task.RebuildWorkflow.T1 --type parent",
        ),
        description: "Set T1 as T2's parent task.",
      },
    ]),
  );

  const remove = Command.make(
    "unlink",
    {
      source,
      target,
      type: linkTypeFlag(jsonHelp),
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
        command: cmd(
          "unlink @task.RebuildWorkflow.T2 @task.RebuildWorkflow.T1 --type parent",
        ),
        description: "Remove T1 as T2's parent task.",
      },
    ]),
  );

  return [add, remove] as const;
}
