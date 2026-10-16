import { createArtifact } from "./workflow-cli/commands/write-create-plan-epic.js";
import {
  createPhase,
  createTask,
} from "./workflow-cli/commands/write-create-phase-task.js";
import { createSpec } from "./workflow-cli/commands/write-create-spec.js";
import type { WorkflowArtifactCodecObserver } from "./workflow-artifacts.js";
import type { WorkflowCreateRequest } from "./workflow-application.js";
import { validRepositorySpecPath } from "./workflow-create-validation.js";

/** Execute one admitted write-create request through its existing T2F route. */
export async function executeWorkflowCreateOperation(
  request: WorkflowCreateRequest,
  root: string,
  artifactObserver?: WorkflowArtifactCodecObserver,
) {
  switch (request.op) {
    case "write.create.plan": {
      const result = await createArtifact(
        "plan",
        request.input.id,
        request.input.source,
        root,
        undefined,
        request.input.path,
      );
      return {
        id: `@plan.${request.input.id}`,
        path: result.path,
        cleanupWarnings: result.cleanupWarnings,
      };
    }
    case "write.create.epic": {
      const result = await createArtifact(
        "epic",
        request.input.id,
        request.input.source,
        root,
      );
      return {
        id: `@epic.${request.input.id}`,
        path: result.path,
        cleanupWarnings: result.cleanupWarnings,
      };
    }
    case "write.create.phase": {
      const result = await createPhase(
        request.input.epicId,
        request.input.id,
        request.input.title,
        root,
        artifactObserver,
      );
      return {
        id: `@phase.${request.input.epicId}.${result.id}`,
        path: result.path,
        cleanupWarnings: result.cleanupWarnings,
      };
    }
    case "write.create.task": {
      const result = await createTask(
        request.input.epicId,
        request.input.phaseId,
        request.input.id,
        new Map(Object.entries(request.input.fields)),
        new Map(Object.entries(request.input.files)),
        root,
        artifactObserver,
      );
      return {
        id: `@task.${request.input.epicId}.${result.id}`,
        path: result.path,
        cleanupWarnings: result.cleanupWarnings,
      };
    }
    case "write.create.spec": {
      if (!validRepositorySpecPath(request.input.path)) {
        throw new Error(`Invalid spec path "${request.input.path}".`);
      }
      const result = await createSpec(
        request.input.id,
        request.input.path,
        request.input.source,
        root,
      );
      return {
        id: `@spec.${request.input.id}`,
        path: request.input.path,
        cleanupWarnings: result.cleanupWarnings,
      };
    }
  }
}
