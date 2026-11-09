import { makeCreatePlanEpicCommand } from "./write-create-plan-epic.js";
import {
  makeCreatePhaseCommand,
  makeCreateTaskCommand,
} from "./write-create-phase-task.js";
import { makeCreateSpecCommand } from "./write-create-spec.js";
import { makeWriteEditCommand } from "./write-edit.js";
import { makeWriteLinkCommands } from "./write-link.js";
import type { CliExecutionState } from "../context.js";
import type { WorkflowApplicationService } from "../../workflow-application.js";

export function makeWriteCommands(
  state: CliExecutionState,
  applicationService: WorkflowApplicationService,
  jsonHelp = false,
  now?: () => Date,
) {
  const create = makeCreatePlanEpicCommand(
    state,
    applicationService,
    [
      makeCreatePhaseCommand(state, applicationService, jsonHelp),
      makeCreateTaskCommand(state, applicationService, jsonHelp),
      makeCreateSpecCommand(state, applicationService, jsonHelp),
    ],
    jsonHelp,
  );
  return [
    create,
    makeWriteEditCommand(state, applicationService, now),
    ...makeWriteLinkCommands(state, applicationService, jsonHelp),
  ] as const;
}
