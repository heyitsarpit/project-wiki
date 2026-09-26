import { Effect } from "effect";
import { Command } from "effect/unstable/cli";

import { unimplementedHandler, workflow } from "../context.js";
import type { CliExecutionState } from "../context.js";

export function makeQueryCommand(state: CliExecutionState) {
  return Command.make("query", {}, () =>
    Effect.gen(function* () {
      const options = yield* workflow;
      yield* unimplementedHandler("query", options, state);
    }),
  ).pipe(Command.withDescription("Query workflow artifacts and relationships."));
}
