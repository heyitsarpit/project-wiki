import { Effect } from "effect";
import { Command } from "effect/unstable/cli";

import type { WorkflowArtifactCodecObserver } from "../../workflow-artifacts.js";
import { makeCreatePlanEpicCommand } from "./write-create-plan-epic.js";
import {
  makeCreatePhaseCommand,
  makeCreateTaskCommand,
} from "./write-create-phase-task.js";
import { makeCreateSpecCommand } from "./write-create-spec.js";
import { unimplementedHandler, workflow } from "../context.js";
import type { CliExecutionState } from "../context.js";

export function makeWriteCommand(
  state: CliExecutionState,
  observer?: WorkflowArtifactCodecObserver,
) {
  return Command.make("write", {}, () =>
    Effect.gen(function* () {
      const options = yield* workflow;
      yield* unimplementedHandler("write", options, state);
    }),
  ).pipe(
    Command.withDescription("Create or edit workflow artifacts."),
    Command.withSubcommands([
      makeCreatePlanEpicCommand(state, [
        makeCreatePhaseCommand(state, observer),
        makeCreateTaskCommand(state, observer),
        makeCreateSpecCommand(state),
      ]),
    ]),
  );
}
