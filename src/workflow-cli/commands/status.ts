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

function statusHuman(status: WorkflowStatus): string {
  const lines = [
    `Repository: ${status.valid ? "valid" : `${status.diagnostics} check diagnostics (run workflow check)`}`,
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
  lines.push(`Waiting for the user's read: ${status.pendingReads.length}`);
  for (const decision of status.pendingReads)
    lines.push(
      `  ${decision.filePath}:${decision.line} Decision (${decision.judge}, ${decision.date}): ${decision.text}`,
    );
  lines.push(`Ready: ${status.ready.length}`);
  for (const task of status.ready) lines.push(`  ${task.id} ${task.title}`);
  lines.push(
    `Dangling links: ${status.dangling}. Objects with no links: ${status.orphans}.`,
  );
  return `${lines.map(escapeTerminalControls).join("\n")}\n`;
}

function decisionsHuman(status: WorkflowStatus): string {
  const lines = [`Waiting for the user's read: ${status.pendingReads.length}`];
  for (const decision of status.pendingReads)
    lines.push(
      "",
      `${decision.filePath}:${decision.line}`,
      ...decision.paragraph.split("\n").map((line) => `  ${line}`),
    );
  return `${lines.map(escapeTerminalControls).join("\n")}\n`;
}

function statusHandler(
  decisions: boolean,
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
  const root = resolve(rootFlag ?? process.cwd());
  return Effect.tryPromise({
    try: () =>
      service.execute({ version: 1, op: "query.status", root, input: {} }),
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
        writeWorkflowResult(
          { ok: true, command: "status", root, ...result.data },
          {
            json: options.json,
            human: decisions
              ? decisionsHuman(result.data)
              : statusHuman(result.data),
          },
        );
        state.exitCode = 0;
      },
    }),
  );
}

/** `workflow status`: the derived home view; nothing it shows is stored. */
export function makeStatusCommand(
  state: CliExecutionState,
  service: WorkflowApplicationService,
) {
  const flags = {
    decisions: Flag.boolean("decisions").pipe(
      Flag.withDescription(
        "Print each decision waiting for the user's read in full, with its file:line.",
      ),
      Flag.atMost(1),
      Flag.map((values) => values.length > 0),
    ),
  };
  return Command.make("status", flags, ({ decisions }) =>
    Effect.gen(function* () {
      const options = yield* workflow;
      yield* statusHandler(decisions, options, state, service);
    }),
  ).pipe(
    Command.withShortDescription(
      "Show Epics, pending reads, ready work, and link health.",
    ),
    Command.withDescription(
      "Show Epics, pending reads, ready work, and link health.\n" +
        "  Each Epic shows its in-progress Tasks first, then its loop skill and\n" +
        "  last three notes. Pending reads are decisions with User's read:\n" +
        "  pending, at the line of their lead (mark one with workflow read);\n" +
        "  --decisions prints each in full.\n" +
        "  Link health counts dangling links and orphans. Derived, never stored.",
    ),
    Command.withExamples([
      {
        command: "workflow status --root ./repo",
        description: "Show the derived home view of a repository.",
      },
    ]),
  );
}
