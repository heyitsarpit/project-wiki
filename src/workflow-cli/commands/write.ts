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
  jsonHelp = false,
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
    Command.withExamples([
      {
        command:
          "workflow write link add @task.RebuildWorkflow.T2 @task.RebuildWorkflow.T1 --type parent",
        description: "Add a typed relationship between workflow artifacts.",
      },
      {
        command:
          "workflow write edit @task.RebuildWorkflow.T1 --set priority=high",
        description: "Change one field on an addressed artifact.",
      },
    ]),
    Command.withSubcommands([
      makeCreatePlanEpicCommand(
        state,
        applicationService,
        [
          makeCreatePhaseCommand(state, applicationService, jsonHelp),
          makeCreateTaskCommand(state, applicationService, jsonHelp),
          makeCreateSpecCommand(state, applicationService, jsonHelp),
        ],
        jsonHelp,
      ),
      makeWriteEditCommand(state, applicationService),
      makeWriteLinkCommand(state, applicationService, jsonHelp),
    ]),
  );
}
