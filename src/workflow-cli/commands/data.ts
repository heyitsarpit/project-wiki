import { Effect } from "effect";
import { Command } from "effect/unstable/cli";

import { unimplementedHandler, workflow } from "../context.js";
import type { CliExecutionState } from "../context.js";

export function makeDataCommand(state: CliExecutionState) {
  return Command.make("data", {}, () =>
    Effect.gen(function* () {
      const options = yield* workflow;
      yield* unimplementedHandler("data", options, state);
    }),
  ).pipe(Command.withDescription("Import and export workflow data."));
}
