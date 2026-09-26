import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/unstable/cli";

import {
  formatRepairUsage,
  indexRepairUsage,
  repairUsage,
  usageError,
  versionOrHelp,
  workflow,
  writeHelpResult,
} from "../context.js";
import type { CliExecutionState } from "../context.js";

function repairHelp(options: { readonly json: boolean }, state: CliExecutionState): void {
  state.exitCode = writeHelpResult(
    { ok: true, command: "repair help", subcommands: ["format", "index"] },
    options,
    `${repairUsage}\n`,
  );
}

function repairHandler(options: Parameters<typeof versionOrHelp>[0], state: CliExecutionState) {
  return Effect.sync(() => {
    if (versionOrHelp(options, state, () => repairHelp(options, state))) return;
    state.exitCode = usageError(repairUsage);
  });
}

function repairFormatHandler(state: CliExecutionState): Effect.Effect<void> {
  return Effect.sync(() => {
    state.exitCode = usageError(formatRepairUsage);
  });
}

function repairIndexHandler(state: CliExecutionState): Effect.Effect<void> {
  return Effect.sync(() => {
    state.exitCode = usageError(indexRepairUsage);
  });
}

export function makeRepairCommand(state: CliExecutionState) {
  const repairFormat = Command.make(
    "format",
    {
      path: Argument.optional(Argument.string("path")),
      check: Flag.boolean("check").pipe(Flag.withDefault(false)),
      write: Flag.boolean("write").pipe(Flag.withDefault(false)),
    },
    () => repairFormatHandler(state),
  );

  const repairIndex = Command.make(
    "index",
    { dryRun: Flag.boolean("dry-run").pipe(Flag.withDefault(false)) },
    () => repairIndexHandler(state),
  );

  return Command.make("repair", {}, () =>
    Effect.gen(function* () {
      const options = yield* workflow;
      yield* repairHandler(options, state);
    }),
  ).pipe(
    Command.withDescription("Repair derived repository files."),
    Command.withSubcommands([repairFormat, repairIndex]),
  );
}
