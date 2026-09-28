import { Effect } from "effect";
import { Command } from "effect/unstable/cli";

import { makeCreatePlanEpicCommand } from "./write-create-plan-epic.js";
import {
  makeCreatePhaseCommand,
  makeCreateTaskCommand,
} from "./write-create-phase-task.js";
import { makeCreateSpecCommand } from "./write-create-spec.js";
import { makeWriteEditCommand } from "./write-edit.js";
import { makeWriteLinkCommand } from "./write-link.js";
import {
  usageError,
  versionOrHelp,
  workflow,
  writeHelpResult,
} from "../context.js";
import type { CliExecutionState } from "../context.js";
import type { WorkflowApplicationService } from "../../workflow-application.js";

export const writeUsage =
  "Usage: workflow write <create|edit|link> [arguments] [--json] [--root <dir>]\n";

export function makeWriteCommand(
  state: CliExecutionState,
  applicationService: WorkflowApplicationService,
) {
  return Command.make("write", {}, () =>
    Effect.gen(function* () {
      const options = yield* workflow;
      if (
        versionOrHelp(options, state, () => {
          state.exitCode = writeHelpResult(
            {
              ok: true,
              command: "write help",
              usage: writeUsage.trimEnd(),
            },
            options,
            writeUsage,
          );
        })
      )
        return;
      state.exitCode = usageError(undefined, writeUsage);
    }),
  ).pipe(
    Command.withDescription("Create, edit, and link workflow artifacts."),
    Command.withSubcommands([
      makeCreatePlanEpicCommand(state, applicationService, [
        makeCreatePhaseCommand(state, applicationService),
        makeCreateTaskCommand(state, applicationService),
        makeCreateSpecCommand(state, applicationService),
      ]),
      makeWriteEditCommand(state, applicationService),
      makeWriteLinkCommand(state, applicationService),
    ]),
  );
}
