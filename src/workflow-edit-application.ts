import { resolve } from "node:path";

import { Schema } from "effect";

import type { FileChange, FileTransactionOptions } from "./file-transaction.js";
import { checkProposedRepositoryWithSourceSnapshot } from "./checked-repository.js";
import { buildRepositoryCheckResult } from "./repository-check.js";
import type {
  RepositoryArtifactCodecObserver,
  RepositoryDiagnostic,
  RepositoryDiscovery,
} from "./repository.js";
import {
  executeRepositoryMutation,
  type RepositoryMutationContext,
  type RepositoryMutationObserver,
} from "./repository-mutation.js";
import { overlayRepositorySourceSnapshot } from "./repository-discovery.js";
import { analyzeWorkflowDocumentArtifact } from "./workflow-codec-analysis.js";
import { proposeSpecMetadataEdit } from "./spec-edit.js";
import {
  proposePhaseEdit,
  proposePhaseTitleEdit,
  proposeTaskEdit,
  type TaskEditPatch,
} from "./workflow-edit-proposals.js";
import type { SpecModel } from "./spec-model.js";
import type { SpecMetadataEdit } from "./spec-edit.js";
import type {
  EpicModel,
  PhaseTasksModel,
  PlanModel,
} from "./workflow-artifacts.js";
import { proposeEpicEdit, proposePlanEdit } from "./workflow-plan-epic-edit.js";
import { buildTombstoneCleanupProposal } from "./workflow-mutations.js";

const WorkflowLogicalIdSchema = Schema.String.check(
  Schema.isPattern(/^[A-Za-z][A-Za-z0-9_-]*$/),
);

const WorkflowEditPlanRequestSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.edit.plan"),
  root: Schema.NonEmptyString,
  requestId: Schema.optionalKey(Schema.String),
  input: Schema.Struct({
    planId: WorkflowLogicalIdSchema,
    fields: Schema.Struct({
      title: Schema.optionalKey(Schema.String),
      status: Schema.optionalKey(Schema.String),
      goal: Schema.optionalKey(Schema.String),
    }),
  }),
});

const WorkflowEditEpicRequestSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.edit.epic"),
  root: Schema.NonEmptyString,
  requestId: Schema.optionalKey(Schema.String),
  input: Schema.Struct({
    epicId: WorkflowLogicalIdSchema,
    fields: Schema.Struct({
      title: Schema.optionalKey(Schema.String),
      status: Schema.optionalKey(Schema.String),
      description: Schema.optionalKey(Schema.String),
      blocked_by: Schema.optionalKey(Schema.Array(Schema.String)),
      derives_from: Schema.optionalKey(Schema.Array(Schema.String)),
      skill: Schema.optionalKey(Schema.String),
      run: Schema.optionalKey(Schema.String),
      instructions: Schema.optionalKey(Schema.String),
      cadence: Schema.optionalKey(Schema.String),
      stops: Schema.optionalKey(Schema.String),
      note: Schema.optionalKey(
        Schema.Struct({ timestamp: Schema.String, text: Schema.String }),
      ),
    }),
  }),
});

const WorkflowEditPhaseRequestSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.edit.phase"),
  root: Schema.NonEmptyString,
  requestId: Schema.optionalKey(Schema.String),
  input: Schema.Struct({
    epicId: WorkflowLogicalIdSchema,
    phaseId: Schema.String.check(Schema.isPattern(/^P\d+(?:[A-Za-z]\d*)*$/)),
    fields: Schema.Struct({
      title: Schema.optionalKey(Schema.String),
      description: Schema.optionalKey(Schema.String),
      comment: Schema.optionalKey(
        Schema.Struct({ timestamp: Schema.String, text: Schema.String }),
      ),
    }),
  }),
});

const WorkflowEditTaskRequestSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.edit.task"),
  root: Schema.NonEmptyString,
  requestId: Schema.optionalKey(Schema.String),
  input: Schema.Struct({
    epicId: WorkflowLogicalIdSchema,
    taskId: Schema.String.check(Schema.isPattern(/^T\d+(?:[A-Za-z]\d*)*$/)),
    fields: Schema.Struct({
      title: Schema.optionalKey(Schema.String),
      status: Schema.optionalKey(
        Schema.Literals([
          "draft",
          "open",
          "in_progress",
          "review",
          "done",
          "tombstone",
        ]),
      ),
      priority: Schema.optionalKey(
        Schema.Literals(["low", "medium", "high", "max"]),
      ),
      assignee: Schema.optionalKey(Schema.NullOr(Schema.String)),
      labels: Schema.optionalKey(Schema.Array(Schema.String)),
      defer_until: Schema.optionalKey(Schema.NullOr(Schema.String)),
      description: Schema.optionalKey(Schema.NullOr(Schema.String)),
      acceptance: Schema.optionalKey(Schema.NullOr(Schema.String)),
      comment: Schema.optionalKey(
        Schema.Struct({ timestamp: Schema.String, text: Schema.String }),
      ),
      deleted_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
      deletion_reason: Schema.optionalKey(Schema.NullOr(Schema.String)),
      cleanup_when_unreferenced: Schema.optionalKey(
        Schema.NullOr(Schema.Boolean),
      ),
    }),
  }),
});

const WorkflowEditSpecRequestSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.edit.spec"),
  root: Schema.NonEmptyString,
  requestId: Schema.optionalKey(Schema.String),
  input: Schema.Struct({
    specId: WorkflowLogicalIdSchema,
    fields: Schema.Struct({
      status: Schema.optionalKey(Schema.String),
      basis: Schema.optionalKey(Schema.String),
      location: Schema.optionalKey(Schema.String),
      realized_by: Schema.optionalKey(Schema.String),
      derives_from: Schema.optionalKey(Schema.Array(Schema.String)),
      provides: Schema.optionalKey(Schema.String),
    }),
  }),
});

/** Write-edit requests share the JSON protocol envelope used by the workflow CLI. */
export const WorkflowEditRequestSchema = Schema.Union([
  WorkflowEditPlanRequestSchema,
  WorkflowEditEpicRequestSchema,
  WorkflowEditPhaseRequestSchema,
  WorkflowEditTaskRequestSchema,
  WorkflowEditSpecRequestSchema,
]);
export type WorkflowEditRequest = typeof WorkflowEditRequestSchema.Type;

const WorkflowEditDiagnosticSchema = Schema.Struct({
  code: Schema.String,
  filePath: Schema.String,
  line: Schema.Number,
  message: Schema.String,
});

const WorkflowEditDataSchema = Schema.Struct({
  path: Schema.String,
  written: Schema.Boolean,
  cleanupWarnings: Schema.Array(Schema.String),
});

const WorkflowEditPlanSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.edit.plan"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(true),
  data: WorkflowEditDataSchema,
});

const WorkflowEditPlanFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.edit.plan"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(false),
  error: Schema.Struct({
    code: Schema.Literals(["WRITE_REFUSED", "WRITE_FAILED"]),
    message: Schema.String,
    diagnostics: Schema.optionalKey(Schema.Array(WorkflowEditDiagnosticSchema)),
  }),
});

const WorkflowEditEpicSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.edit.epic"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(true),
  data: WorkflowEditDataSchema,
});

const WorkflowEditEpicFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.edit.epic"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(false),
  error: Schema.Struct({
    code: Schema.Literals(["WRITE_REFUSED", "WRITE_FAILED"]),
    message: Schema.String,
    diagnostics: Schema.optionalKey(Schema.Array(WorkflowEditDiagnosticSchema)),
  }),
});

const WorkflowEditPhaseSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.edit.phase"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(true),
  data: WorkflowEditDataSchema,
});

const WorkflowEditPhaseFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.edit.phase"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(false),
  error: Schema.Struct({
    code: Schema.Literals(["WRITE_REFUSED", "WRITE_FAILED"]),
    message: Schema.String,
    diagnostics: Schema.optionalKey(Schema.Array(WorkflowEditDiagnosticSchema)),
  }),
});

const WorkflowEditTaskSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.edit.task"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(true),
  data: WorkflowEditDataSchema,
});

const WorkflowEditTaskFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.edit.task"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(false),
  error: Schema.Struct({
    code: Schema.Literals(["WRITE_REFUSED", "WRITE_FAILED"]),
    message: Schema.String,
    diagnostics: Schema.optionalKey(Schema.Array(WorkflowEditDiagnosticSchema)),
  }),
});

const WorkflowEditSpecSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.edit.spec"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(true),
  data: WorkflowEditDataSchema,
});

const WorkflowEditSpecFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.edit.spec"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(false),
  error: Schema.Struct({
    code: Schema.Literals(["WRITE_REFUSED", "WRITE_FAILED"]),
    message: Schema.String,
    diagnostics: Schema.optionalKey(Schema.Array(WorkflowEditDiagnosticSchema)),
  }),
});

export const WorkflowEditResultSchema = Schema.Union([
  WorkflowEditPlanSuccessSchema,
  WorkflowEditPlanFailureSchema,
  WorkflowEditEpicSuccessSchema,
  WorkflowEditEpicFailureSchema,
  WorkflowEditPhaseSuccessSchema,
  WorkflowEditPhaseFailureSchema,
  WorkflowEditTaskSuccessSchema,
  WorkflowEditTaskFailureSchema,
  WorkflowEditSpecSuccessSchema,
  WorkflowEditSpecFailureSchema,
]);
export type WorkflowEditResult = typeof WorkflowEditResultSchema.Type;
export type WorkflowEditResultForRequest<Request extends WorkflowEditRequest> =
  Extract<WorkflowEditResult, { readonly op: Request["op"] }>;

/** Local seam for CLI composition; the main application service is extended separately. */
export interface WorkflowEditService {
  readonly execute: (
    request: WorkflowEditRequest,
  ) => Promise<WorkflowEditResult>;
}

export interface WorkflowEditOptions {
  readonly mutationObserver?: RepositoryMutationObserver;
  readonly artifactObserver?: RepositoryArtifactCodecObserver;
  readonly transactionOptions?: Omit<
    FileTransactionOptions,
    "assertReadSnapshot" | "dryRun"
  >;
}

class WorkflowEditRefusal extends Error {
  override readonly name = "WorkflowEditRefusal";

  constructor(readonly diagnostics: readonly RepositoryDiagnostic[]) {
    super("Workflow edit was refused.");
  }
}

function requestIdFields(requestId: string | undefined): {
  readonly requestId?: string;
} {
  return requestId === undefined ? {} : { requestId };
}

function editResult(
  request: WorkflowEditRequest,
  result:
    | {
        readonly ok: true;
        readonly data: {
          readonly path: string;
          readonly written: boolean;
          readonly cleanupWarnings: readonly string[];
        };
      }
    | {
        readonly ok: false;
        readonly error: {
          readonly code: "WRITE_REFUSED" | "WRITE_FAILED";
          readonly message: string;
          readonly diagnostics?: readonly RepositoryDiagnostic[];
        };
      },
): WorkflowEditResult {
  const base = {
    version: 1 as const,
    op: request.op,
    root: resolve(request.root),
    ...requestIdFields(request.requestId),
  };
  if (result.ok) {
    return Schema.decodeUnknownSync(WorkflowEditResultSchema)({
      ...base,
      ok: true,
      data: result.data,
    });
  }
  return Schema.decodeUnknownSync(WorkflowEditResultSchema)({
    ...base,
    ok: false,
    error: result.error,
  });
}

function withEditedPlan(
  discovery: RepositoryDiscovery,
  path: string,
  model: PlanModel,
): RepositoryDiscovery {
  return {
    ...discovery,
    plans: discovery.plans.map((artifact) =>
      artifact.path === path
        ? { ...artifact, model, diagnostics: [] }
        : artifact,
    ),
  };
}

function withEditedEpic(
  discovery: RepositoryDiscovery,
  path: string,
  model: EpicModel,
): RepositoryDiscovery {
  return {
    ...discovery,
    epics: discovery.epics.map((artifact) =>
      artifact.path === path
        ? { ...artifact, model, diagnostics: [] }
        : artifact,
    ),
  };
}

function withEditedPhase(
  discovery: RepositoryDiscovery,
  path: string,
  model: PhaseTasksModel,
): RepositoryDiscovery {
  return {
    ...discovery,
    phases: discovery.phases.map((artifact) =>
      artifact.path === path
        ? { ...artifact, model, diagnostics: [] }
        : artifact,
    ),
  };
}

function withEditedSpec(
  discovery: RepositoryDiscovery,
  path: string,
  model: SpecModel,
): RepositoryDiscovery {
  return {
    ...discovery,
    specs: discovery.specs.map((artifact) =>
      artifact.path === path
        ? { ...artifact, model, diagnostics: [] }
        : artifact,
    ),
  };
}

function taskEditPatch(
  fields: Extract<
    WorkflowEditRequest,
    { readonly op: "write.edit.task" }
  >["input"]["fields"],
): TaskEditPatch {
  return {
    title: fields.title,
    status: fields.status,
    priority: fields.priority,
    assignee: fields.assignee,
    labels: fields.labels,
    deferUntil: fields.defer_until,
    description: fields.description,
    acceptance: fields.acceptance,
    comment: fields.comment,
    deletedAt: fields.deleted_at,
    deletionReason: fields.deletion_reason,
    cleanupWhenUnreferenced: fields.cleanup_when_unreferenced,
  };
}

/**
 * Check the proposed files as `workflow check` would, including code and skill
 * link resolution, so an edit cannot leave a repository that fails check.
 */
async function assertProposedChangesCheck(
  context: RepositoryMutationContext,
  changes: readonly FileChange[],
  artifactObserver?: RepositoryArtifactCodecObserver,
): Promise<void> {
  let proposedSnapshot = context.sourceSnapshot;
  for (const change of changes) {
    if (change.content === null) continue;
    proposedSnapshot = await overlayRepositorySourceSnapshot(
      context.root,
      proposedSnapshot,
      change.path,
      change.content,
    );
  }
  const checked = await checkProposedRepositoryWithSourceSnapshot(
    context.root,
    proposedSnapshot,
    context.checkedSnapshot,
    artifactObserver,
  );
  if (!checked.result.ok) {
    throw new WorkflowEditRefusal(checked.result.diagnostics);
  }
}

async function cleanupAwareProposal(
  context: RepositoryMutationContext,
  priorChanges: readonly FileChange[],
  artifactObserver?: RepositoryArtifactCodecObserver,
): Promise<{
  readonly changes: readonly FileChange[];
  readonly validate: () => Promise<void>;
}> {
  const cleanup = buildTombstoneCleanupProposal(
    context.checkedSnapshot.discovery,
    { contents: context.sourceSnapshot.contents },
    priorChanges,
  );
  let proposedSnapshot = context.sourceSnapshot;
  for (const change of cleanup.changes) {
    if (change.content === null) {
      throw new Error(
        "Workflow edit cleanup proposals must update existing files.",
      );
    }
    proposedSnapshot = await overlayRepositorySourceSnapshot(
      context.root,
      proposedSnapshot,
      change.path,
      change.content,
    );
  }
  return {
    changes: cleanup.changes,
    validate: async () => {
      const checked = await checkProposedRepositoryWithSourceSnapshot(
        context.root,
        proposedSnapshot,
        context.checkedSnapshot,
        artifactObserver,
      );
      if (!checked.result.ok) {
        throw new WorkflowEditRefusal(checked.result.diagnostics);
      }
    },
  };
}

function specMetadataEdit(
  fields: Extract<
    WorkflowEditRequest,
    { readonly op: "write.edit.spec" }
  >["input"]["fields"],
): SpecMetadataEdit {
  return {
    status: fields.status,
    basis: fields.basis,
    location: fields.location,
    realizedBy: fields.realized_by,
    derivesFrom: fields.derives_from,
    provides: fields.provides,
  };
}

async function editPlan(
  request: Extract<WorkflowEditRequest, { readonly op: "write.edit.plan" }>,
  options: WorkflowEditOptions,
): Promise<WorkflowEditResult> {
  const mutation = await executeRepositoryMutation<{
    readonly path: string;
    readonly written: boolean;
    readonly cleanupWarnings: readonly string[];
  }>(
    request.root,
    async (context) => {
      if (!context.checkedSnapshot.result.ok) {
        throw new WorkflowEditRefusal(
          context.checkedSnapshot.result.diagnostics,
        );
      }
      const target = context.checkedSnapshot.discovery.plans.find(
        ({ model }) => model.id === request.input.planId,
      );
      if (!target) {
        throw new WorkflowEditRefusal([
          {
            code: "EDIT_TARGET_NOT_FOUND",
            filePath: `workflow/plans/${request.input.planId}.plan`,
            line: 1,
            message: `Plan ${request.input.planId} does not exist.`,
          },
        ]);
      }
      const source = context.sourceSnapshot.contents.get(target.path);
      if (source === undefined) {
        throw new WorkflowEditRefusal([
          {
            code: "EDIT_SOURCE_MISSING",
            filePath: target.path,
            line: 1,
            message:
              "The checked source snapshot has no content for this Plan.",
          },
        ]);
      }
      const proposal = proposePlanEdit(
        source,
        target.path,
        request.input.fields,
      );
      if (!proposal.accepted) {
        throw new WorkflowEditRefusal(proposal.diagnostics);
      }
      const candidate = withEditedPlan(
        context.checkedSnapshot.discovery,
        target.path,
        proposal.model,
      );
      return {
        changes: proposal.changes,
        transactionOptions: options.transactionOptions,
        validate: async (validationContext, changes) => {
          const checked = buildRepositoryCheckResult(candidate);
          if (!checked.ok) throw new WorkflowEditRefusal(checked.diagnostics);
          await assertProposedChangesCheck(
            validationContext,
            changes,
            options.artifactObserver,
          );
        },
        postcondition: async (_mutationContext, transaction) => ({
          path: target.path,
          written: transaction.written,
          cleanupWarnings: transaction.cleanupWarnings,
        }),
      };
    },
    {
      ...(options.mutationObserver === undefined
        ? {}
        : { observer: options.mutationObserver }),
      ...(options.artifactObserver === undefined
        ? {}
        : { artifactObserver: options.artifactObserver }),
    },
  );
  return editResult(request, { ok: true, data: mutation });
}

async function editEpic(
  request: Extract<WorkflowEditRequest, { readonly op: "write.edit.epic" }>,
  options: WorkflowEditOptions,
): Promise<WorkflowEditResult> {
  const mutation = await executeRepositoryMutation<{
    readonly path: string;
    readonly written: boolean;
    readonly cleanupWarnings: readonly string[];
  }>(
    request.root,
    async (context) => {
      if (!context.checkedSnapshot.result.ok) {
        throw new WorkflowEditRefusal(
          context.checkedSnapshot.result.diagnostics,
        );
      }
      const target = context.checkedSnapshot.discovery.epics.find(
        ({ model }) => model.id === request.input.epicId,
      );
      if (!target) {
        throw new WorkflowEditRefusal([
          {
            code: "EDIT_TARGET_NOT_FOUND",
            filePath: `workflow/tasks/${request.input.epicId}/epic.task`,
            line: 1,
            message: `Epic ${request.input.epicId} does not exist.`,
          },
        ]);
      }
      const source = context.sourceSnapshot.contents.get(target.path);
      if (source === undefined) {
        throw new WorkflowEditRefusal([
          {
            code: "EDIT_SOURCE_MISSING",
            filePath: target.path,
            line: 1,
            message:
              "The checked source snapshot has no content for this Epic.",
          },
        ]);
      }
      const proposal = proposeEpicEdit(source, target.path, {
        title: request.input.fields.title,
        status: request.input.fields.status,
        description: request.input.fields.description,
        blockedBy: request.input.fields.blocked_by,
        derivesFrom: request.input.fields.derives_from,
        skill: request.input.fields.skill,
        run: request.input.fields.run,
        instructions: request.input.fields.instructions,
        cadence: request.input.fields.cadence,
        stops: request.input.fields.stops,
        note: request.input.fields.note,
      });
      if (!proposal.accepted) {
        throw new WorkflowEditRefusal(proposal.diagnostics);
      }
      const candidate = withEditedEpic(
        context.checkedSnapshot.discovery,
        target.path,
        proposal.model,
      );
      const priorChanges = proposal.changes;
      const cleanup =
        priorChanges.length > 0 &&
        (request.input.fields.blocked_by !== undefined ||
          request.input.fields.derives_from !== undefined)
          ? await cleanupAwareProposal(
              context,
              priorChanges,
              options.artifactObserver,
            )
          : undefined;
      return {
        changes: cleanup?.changes ?? priorChanges,
        transactionOptions: options.transactionOptions,
        validate: async (validationContext, changes) => {
          if (cleanup) {
            await cleanup.validate();
            return;
          }
          const checked = buildRepositoryCheckResult(candidate);
          if (!checked.ok) throw new WorkflowEditRefusal(checked.diagnostics);
          await assertProposedChangesCheck(
            validationContext,
            changes,
            options.artifactObserver,
          );
        },
        postcondition: async (_mutationContext, transaction) => ({
          path: target.path,
          written: transaction.written,
          cleanupWarnings: transaction.cleanupWarnings,
        }),
      };
    },
    {
      ...(options.mutationObserver === undefined
        ? {}
        : { observer: options.mutationObserver }),
      ...(options.artifactObserver === undefined
        ? {}
        : { artifactObserver: options.artifactObserver }),
    },
  );
  return editResult(request, { ok: true, data: mutation });
}

async function editPhase(
  request: Extract<WorkflowEditRequest, { readonly op: "write.edit.phase" }>,
  options: WorkflowEditOptions,
): Promise<WorkflowEditResult> {
  const mutation = await executeRepositoryMutation<{
    readonly path: string;
    readonly written: boolean;
    readonly cleanupWarnings: readonly string[];
  }>(
    request.root,
    async (context) => {
      if (!context.checkedSnapshot.result.ok) {
        throw new WorkflowEditRefusal(
          context.checkedSnapshot.result.diagnostics,
        );
      }
      const target = context.checkedSnapshot.discovery.phases.find(
        ({ model }) =>
          model.epicId === request.input.epicId &&
          model.id === request.input.phaseId,
      );
      if (!target) {
        throw new WorkflowEditRefusal([
          {
            code: "EDIT_TARGET_NOT_FOUND",
            filePath: `workflow/tasks/${request.input.epicId}/${request.input.phaseId}.task`,
            line: 1,
            message: `Phase ${request.input.epicId}.${request.input.phaseId} does not exist.`,
          },
        ]);
      }
      const source = context.sourceSnapshot.contents.get(target.path);
      if (source === undefined) {
        throw new WorkflowEditRefusal([
          {
            code: "EDIT_SOURCE_MISSING",
            filePath: target.path,
            line: 1,
            message:
              "The checked source snapshot has no content for this phase.",
          },
        ]);
      }
      const analysis = analyzeWorkflowDocumentArtifact(target.path, source);
      const { title, description, comment } = request.input.fields;
      const proposal =
        description === undefined && comment === undefined
          ? proposePhaseTitleEdit(analysis, request.input.phaseId, title ?? "")
          : proposePhaseEdit(analysis, request.input.phaseId, {
              ...(title === undefined ? {} : { title }),
              description,
              comment,
            });
      if (!proposal.ok) {
        throw new WorkflowEditRefusal(proposal.diagnostics);
      }
      const candidate = withEditedPhase(
        context.checkedSnapshot.discovery,
        target.path,
        proposal.model,
      );
      return {
        changes:
          proposal.content === proposal.expected
            ? []
            : [
                {
                  path: proposal.path,
                  expected: proposal.expected,
                  content: proposal.content,
                },
              ],
        transactionOptions: options.transactionOptions,
        validate: async (validationContext, changes) => {
          const checked = buildRepositoryCheckResult(candidate);
          if (!checked.ok) throw new WorkflowEditRefusal(checked.diagnostics);
          await assertProposedChangesCheck(
            validationContext,
            changes,
            options.artifactObserver,
          );
        },
        postcondition: async (_mutationContext, transaction) => ({
          path: target.path,
          written: transaction.written,
          cleanupWarnings: transaction.cleanupWarnings,
        }),
      };
    },
    {
      ...(options.mutationObserver === undefined
        ? {}
        : { observer: options.mutationObserver }),
      ...(options.artifactObserver === undefined
        ? {}
        : { artifactObserver: options.artifactObserver }),
    },
  );
  return editResult(request, { ok: true, data: mutation });
}

async function editTask(
  request: Extract<WorkflowEditRequest, { readonly op: "write.edit.task" }>,
  options: WorkflowEditOptions,
): Promise<WorkflowEditResult> {
  const mutation = await executeRepositoryMutation<{
    readonly path: string;
    readonly written: boolean;
    readonly cleanupWarnings: readonly string[];
  }>(
    request.root,
    async (context) => {
      if (!context.checkedSnapshot.result.ok) {
        throw new WorkflowEditRefusal(
          context.checkedSnapshot.result.diagnostics,
        );
      }
      const target = context.checkedSnapshot.discovery.phases.find(
        ({ model }) =>
          model.epicId === request.input.epicId &&
          model.tasks.some(({ id }) => id === request.input.taskId),
      );
      if (!target) {
        throw new WorkflowEditRefusal([
          {
            code: "EDIT_TARGET_NOT_FOUND",
            filePath: `workflow/tasks/${request.input.epicId}`,
            line: 1,
            message: `Task ${request.input.epicId}.${request.input.taskId} does not exist.`,
          },
        ]);
      }
      const source = context.sourceSnapshot.contents.get(target.path);
      if (source === undefined) {
        throw new WorkflowEditRefusal([
          {
            code: "EDIT_SOURCE_MISSING",
            filePath: target.path,
            line: 1,
            message:
              "The checked source snapshot has no content for this task.",
          },
        ]);
      }
      const analysis = analyzeWorkflowDocumentArtifact(target.path, source);
      const proposal = proposeTaskEdit(
        analysis,
        request.input.taskId,
        taskEditPatch(request.input.fields),
      );
      if (!proposal.ok) {
        throw new WorkflowEditRefusal(proposal.diagnostics);
      }
      const candidate = withEditedPhase(
        context.checkedSnapshot.discovery,
        target.path,
        proposal.model,
      );
      const priorChanges =
        proposal.content === proposal.expected
          ? []
          : [
              {
                path: proposal.path,
                expected: proposal.expected,
                content: proposal.content,
              },
            ];
      const originalTask = target.model.tasks.find(
        ({ id }) => id === request.input.taskId,
      );
      const editedTask = proposal.model.tasks.find(
        ({ id }) => id === request.input.taskId,
      );
      const isNewlyCleanupMarkedTombstone =
        originalTask !== undefined &&
        editedTask?.status === "tombstone" &&
        editedTask.cleanupWhenUnreferenced === true &&
        (originalTask.status !== "tombstone" ||
          originalTask.cleanupWhenUnreferenced !== true);
      const cleanup =
        priorChanges.length > 0 && isNewlyCleanupMarkedTombstone
          ? await cleanupAwareProposal(
              context,
              priorChanges,
              options.artifactObserver,
            )
          : undefined;
      return {
        changes: cleanup?.changes ?? priorChanges,
        transactionOptions: options.transactionOptions,
        validate: async (validationContext, changes) => {
          if (cleanup) {
            await cleanup.validate();
            return;
          }
          const checked = buildRepositoryCheckResult(candidate);
          if (!checked.ok) throw new WorkflowEditRefusal(checked.diagnostics);
          await assertProposedChangesCheck(
            validationContext,
            changes,
            options.artifactObserver,
          );
        },
        postcondition: async (_mutationContext, transaction) => ({
          path: target.path,
          written: transaction.written,
          cleanupWarnings: transaction.cleanupWarnings,
        }),
      };
    },
    {
      ...(options.mutationObserver === undefined
        ? {}
        : { observer: options.mutationObserver }),
      ...(options.artifactObserver === undefined
        ? {}
        : { artifactObserver: options.artifactObserver }),
    },
  );
  return editResult(request, { ok: true, data: mutation });
}

async function editSpec(
  request: Extract<WorkflowEditRequest, { readonly op: "write.edit.spec" }>,
  options: WorkflowEditOptions,
): Promise<WorkflowEditResult> {
  const mutation = await executeRepositoryMutation<{
    readonly path: string;
    readonly written: boolean;
    readonly cleanupWarnings: readonly string[];
  }>(
    request.root,
    async (context) => {
      if (!context.checkedSnapshot.result.ok) {
        throw new WorkflowEditRefusal(
          context.checkedSnapshot.result.diagnostics,
        );
      }
      const target = context.checkedSnapshot.discovery.specs.find(
        ({ model }) => model.name === request.input.specId,
      );
      if (!target) {
        throw new WorkflowEditRefusal([
          {
            code: "EDIT_TARGET_NOT_FOUND",
            filePath: `specs/${request.input.specId}.spec`,
            line: 1,
            message: `Spec ${request.input.specId} does not exist.`,
          },
        ]);
      }
      const source = context.sourceSnapshot.contents.get(target.path);
      if (source === undefined) {
        throw new WorkflowEditRefusal([
          {
            code: "EDIT_SOURCE_MISSING",
            filePath: target.path,
            line: 1,
            message:
              "The checked source snapshot has no content for this Spec.",
          },
        ]);
      }
      const analysis = analyzeWorkflowDocumentArtifact(target.path, source);
      const proposal = proposeSpecMetadataEdit(
        analysis,
        specMetadataEdit(request.input.fields),
      );
      if (proposal.kind === "refused") {
        throw new WorkflowEditRefusal(
          proposal.diagnostics.map((diagnostic) => ({
            ...diagnostic,
            filePath: target.path,
          })),
        );
      }
      const candidateAnalysis = analyzeWorkflowDocumentArtifact(
        target.path,
        proposal.content,
      );
      if (
        candidateAnalysis.artifactKind !== "spec" ||
        !("header" in candidateAnalysis.model)
      ) {
        throw new WorkflowEditRefusal([
          {
            code: "EDIT_PROPOSAL_KIND",
            filePath: target.path,
            line: 1,
            message:
              "The proposed source no longer decodes as a Spec artifact.",
          },
        ]);
      }
      const candidateDiagnostics = [
        ...candidateAnalysis.layout.syntaxIssues.map((issue) => ({
          code: issue.kind === "lexer" ? "SYNTAX_LEXER" : "SYNTAX_PARSER",
          filePath: target.path,
          line: issue.line,
          message: issue.message,
        })),
        ...candidateAnalysis.diagnostics.map(({ code, line, message }) => ({
          code,
          filePath: target.path,
          line,
          message,
        })),
      ];
      if (candidateDiagnostics.length) {
        throw new WorkflowEditRefusal(candidateDiagnostics);
      }
      const candidate = withEditedSpec(
        context.checkedSnapshot.discovery,
        target.path,
        candidateAnalysis.model,
      );
      const priorChanges =
        proposal.content === source
          ? []
          : [
              {
                path: target.path,
                expected: source,
                content: proposal.content,
              },
            ];
      const cleanup =
        priorChanges.length > 0 &&
        request.input.fields.derives_from !== undefined
          ? await cleanupAwareProposal(
              context,
              priorChanges,
              options.artifactObserver,
            )
          : undefined;
      return {
        changes: cleanup?.changes ?? priorChanges,
        transactionOptions: options.transactionOptions,
        validate: async (validationContext, changes) => {
          if (cleanup) {
            await cleanup.validate();
            return;
          }
          const checked = buildRepositoryCheckResult(candidate);
          if (!checked.ok) throw new WorkflowEditRefusal(checked.diagnostics);
          await assertProposedChangesCheck(
            validationContext,
            changes,
            options.artifactObserver,
          );
        },
        postcondition: async (_mutationContext, transaction) => ({
          path: target.path,
          written: transaction.written,
          cleanupWarnings: transaction.cleanupWarnings,
        }),
      };
    },
    {
      ...(options.mutationObserver === undefined
        ? {}
        : { observer: options.mutationObserver }),
      ...(options.artifactObserver === undefined
        ? {}
        : { artifactObserver: options.artifactObserver }),
    },
  );
  return editResult(request, { ok: true, data: mutation });
}

/** Execute one checked, source-preserving workflow edit. */
export async function executeWorkflowEditRequest(
  request: WorkflowEditRequest,
  options: WorkflowEditOptions = {},
): Promise<WorkflowEditResult> {
  try {
    if (request.op === "write.edit.plan")
      return await editPlan(request, options);
    if (request.op === "write.edit.epic")
      return await editEpic(request, options);
    if (request.op === "write.edit.phase")
      return await editPhase(request, options);
    if (request.op === "write.edit.task")
      return await editTask(request, options);
    return await editSpec(request, options);
  } catch (error) {
    const refused = error instanceof WorkflowEditRefusal;
    return editResult(request, {
      ok: false,
      error: {
        code: refused ? "WRITE_REFUSED" : "WRITE_FAILED",
        message: error instanceof Error ? error.message : String(error),
        ...(refused && error.diagnostics.length > 0
          ? { diagnostics: error.diagnostics }
          : {}),
      },
    });
  }
}
