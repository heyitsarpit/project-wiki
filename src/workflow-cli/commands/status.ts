import { resolve } from "node:path";

import { Effect, Option } from "effect";
import { Command } from "effect/unstable/cli";

import { workflowStatus, type WorkflowStatus } from "../../workflow-wiki.js";
import {
  statusUsage,
  usageError,
  versionOrHelp,
  workflow,
  writeHelpResult,
  writeWorkflowResult,
} from "../context.js";
import type { CliExecutionState, WorkflowOptions } from "../context.js";

function statusHuman(status: WorkflowStatus): string {
  const lines = [
    `Repository: ${status.valid ? "valid" : `${status.diagnostics} check diagnostics (run workflow check)`}`,
  ];
  for (const epic of status.epics) {
    lines.push(
      `@epic.${epic.id} [${epic.status}] ${epic.title}${epic.loop ? ` — loop ${epic.loop}` : ""}`,
    );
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
  return `${lines
    .map((line) =>
      Array.from(line, (character) => {
        const code = character.codePointAt(0)!;
        return code <= 0x1f || (code >= 0x7f && code <= 0x9f)
          ? `\\u${code.toString(16).padStart(4, "0")}`
          : character;
      }).join(""),
    )
    .join("\n")}\n`;
}

function statusHandler(
  options: WorkflowOptions,
  state: CliExecutionState,
): Effect.Effect<void> {
  if (
    versionOrHelp(options, state, () => {
      state.exitCode = writeHelpResult(
        { ok: true, command: "status help", usage: statusUsage.slice(7) },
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
    try: () => workflowStatus(root),
    catch: (error) => error,
  }).pipe(
    Effect.match({
      onFailure: (error) => {
        process.stderr.write(
          `${error instanceof Error ? error.message : String(error)}\n`,
        );
        state.exitCode = 1;
      },
      onSuccess: (status) => {
        writeWorkflowResult(
          { ok: true, command: "status", ...status },
          { json: options.json, human: statusHuman(status) },
        );
        state.exitCode = 0;
      },
    }),
  );
}

/** `workflow status`: the derived home view; nothing it shows is stored. */
export function makeStatusCommand(state: CliExecutionState) {
  return Command.make("status", {}, () =>
    Effect.gen(function* () {
      const options = yield* workflow;
      yield* statusHandler(options, state);
    }),
  ).pipe(
    Command.withDescription(
      "Show Epics, pending reads, ready work, and link health.",
    ),
    Command.withExamples([
      {
        command: "workflow status --root ./repo",
        description: "Show the derived home view of a repository.",
      },
    ]),
  );
}
