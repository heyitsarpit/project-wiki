import { resolve } from "node:path";
import { TaskPrioritySchema, TaskStatusSchema } from "./workflow-schema.js";

import { Schema } from "effect";

import type { FileChange, FileTransactionOptions } from "./file-transaction.js";
import {
  checkProposedRepositoryWithSourceSnapshot,
  readCheckedRepositoryLinks,
  type CheckedRepositorySnapshot,
} from "./checked-repository.js";
import type {
  RepositoryArtifactCodecObserver,
  RepositoryDiagnostic,
} from "./repository.js";
import {
  executeRepositoryMutation as executeUnwrappedMutation,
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
import type { SpecMetadataEdit } from "./spec-edit.js";
import {
  proposeEpicEdit,
  proposeEpicLogAppend,
  proposePlanEdit,
} from "./workflow-plan-epic-edit.js";
import { epicFilePath } from "./workflow-artifacts.js";
import {
  proposeDescription,
  proposeStatus,
  proposeTag,
  type DocumentEdit,
} from "./markdown-record-edit.js";
import { tagVerbs } from "./record-tags.js";
import { documentsOf } from "./repository-discovery.js";
import { epicDotLogPath } from "./workflow-log-file.js";
import { epicLogFile, epicNoteTarget } from "./workflow-epic-log.js";
import { buildTombstoneCleanupProposal } from "./workflow-mutations.js";
import { RECORDS_DIR } from "./records-dir.js";
import { formatRecordSource, wrapLongLines } from "./workflow-format-source.js";
import {
  proposeRecordStatus,
  proposeRecordTag,
  type RecordStatusPlace,
} from "./record-text-edit.js";
import type { RepositoryDiscovery } from "./repository-discovery.js";

/** `executeRepositoryMutation`, with every changed record wrapped when the edit left a long line. */
const executeRepositoryMutation: typeof executeUnwrappedMutation = (
  root,
  propose,
  options,
) =>
  executeUnwrappedMutation(
    root,
    async (context) => {
      const proposal = await propose(context);
      return {
        ...proposal,
        changes: proposal.changes.map((change) =>
          change.content === null
            ? change
            : {
                ...change,
                content: wrapLongLines(change.content, change.path),
              },
        ),
      };
    },
    options,
  );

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
      status: Schema.optionalKey(TaskStatusSchema),
      priority: Schema.optionalKey(TaskPrioritySchema),
      assignee: Schema.optionalKey(Schema.NullOr(Schema.String)),
      labels: Schema.optionalKey(Schema.Array(Schema.String)),
      parent: Schema.optionalKey(Schema.Array(Schema.String)),
      blocked_by: Schema.optionalKey(Schema.Array(Schema.String)),
      derives_from: Schema.optionalKey(Schema.Array(Schema.String)),
      satisfies: Schema.optionalKey(Schema.Array(Schema.String)),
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

const WorkflowEditDocumentRequestSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.edit.document"),
  root: Schema.NonEmptyString,
  requestId: Schema.optionalKey(Schema.String),
  input: Schema.Struct({
    kind: Schema.String.check(Schema.isPattern(/^[A-Za-z][A-Za-z0-9-]*$/)),
    /** A document's name; for a Plan, Task or Spec, the rest of its address: `Road`, `Road.O1`, `Road.T1`. */
    name: Schema.String.check(Schema.isPattern(/^[A-Za-z][A-Za-z0-9._-]*$/)),
    /** The item to tag; absent for a status edit. */
    slug: Schema.optionalKey(Schema.String),
    /** A Markdown document's new `description` line. */
    description: Schema.optionalKey(Schema.String),
    /** Today, as `YYYY-MM-DD`: the date a new status step or tag carries. */
    date: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/)),
    status: Schema.optionalKey(
      Schema.Struct({
        value: Schema.String,
        judge: Schema.optionalKey(Schema.String),
        links: Schema.Array(Schema.String),
      }),
    ),
    tag: Schema.optionalKey(
      Schema.Struct({
        verb: Schema.Literals(tagVerbs),
        judge: Schema.optionalKey(Schema.String),
        detail: Schema.optionalKey(Schema.String),
        why: Schema.optionalKey(Schema.String),
        reverse: Schema.optionalKey(Schema.String),
        reopenIf: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
});

/** Write-edit requests share the JSON protocol envelope used by the wk CLI. */
export const WorkflowEditRequestSchema = Schema.Union([
  WorkflowEditDocumentRequestSchema,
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
  field: Schema.optionalKey(Schema.String),
});

const WorkflowEditDataSchema = Schema.Struct({
  path: Schema.String,
  written: Schema.Boolean,
  cleanupWarnings: Schema.Array(Schema.String),
  warnings: Schema.optionalKey(Schema.Array(WorkflowEditDiagnosticSchema)),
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

const WorkflowEditDocumentSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.edit.document"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(true),
  data: WorkflowEditDataSchema,
});

const WorkflowEditDocumentFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.edit.document"),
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
  WorkflowEditDocumentSuccessSchema,
  WorkflowEditDocumentFailureSchema,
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
  /** The clock that bounds note and comment times; defaults to the system clock. */
  readonly now?: () => Date;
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
          readonly warnings: readonly RepositoryDiagnostic[];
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
    parent: fields.parent,
    blockedBy: fields.blocked_by,
    derivesFrom: fields.derives_from,
    satisfies: fields.satisfies,
    deferUntil: fields.defer_until,
    description: fields.description,
    acceptance: fields.acceptance,
    comment: fields.comment,
    deletedAt: fields.deleted_at,
    deletionReason: fields.deletion_reason,
    cleanupWhenUnreferenced: fields.cleanup_when_unreferenced,
  };
}

function diagnosticKey(diagnostic: RepositoryDiagnostic): string {
  return `${diagnostic.filePath}\u0000${diagnostic.code}\u0000${diagnostic.message}`;
}

/** The diagnostics of `after` that `before` does not have, counted per file, code and message. */
function introducedDiagnostics(
  before: readonly RepositoryDiagnostic[],
  after: readonly RepositoryDiagnostic[],
): RepositoryDiagnostic[] {
  const remaining = new Map<string, number>();
  for (const diagnostic of before) {
    const key = diagnosticKey(diagnostic);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  return after.filter((diagnostic) => {
    const key = diagnosticKey(diagnostic);
    const count = remaining.get(key) ?? 0;
    if (count === 0) return true;
    remaining.set(key, count - 1);
    return false;
  });
}

const fieldHeader = /^\s*([a-z_]+)(?:\s|$)/;

/**
 * The edited field whose block holds a diagnostic's line in the proposed
 * file: the nearest field header at or above the line.
 */
function originField(
  diagnostic: RepositoryDiagnostic,
  changes: readonly FileChange[],
  fields: ReadonlySet<string>,
): string | undefined {
  const content = changes.find(
    (change) => change.path === diagnostic.filePath,
  )?.content;
  if (content === undefined || content === null) return undefined;
  const lines = content.split("\n");
  const indentation = (line: string) => /^\s*/.exec(line)![0].length;
  let ceiling = Infinity;
  for (let index = diagnostic.line - 1; index >= 0; index -= 1) {
    const line = lines[index] ?? "";
    if (line.trim() === "") continue;
    const depth = indentation(line);
    if (depth >= ceiling) continue;
    ceiling = depth;
    const header = fieldHeader.exec(line)?.[1];
    if (header !== undefined && fields.has(header)) return header;
    if (depth === 0) return undefined;
  }
  return undefined;
}

function editedFieldNames(
  request: Exclude<WorkflowEditRequest, { readonly op: "write.edit.document" }>,
): ReadonlySet<string> {
  return new Set(
    Object.entries(request.input.fields)
      .filter(([, value]) => value !== undefined)
      .map(([name]) => name),
  );
}

/**
 * What an edit may not add: check's diagnostics, and the dangling links of
 * Epic notes, which check reports only as warnings because a link may go stale
 * after its note is written, but which must resolve when the note is written.
 */
function blockingDiagnostics(
  checked: CheckedRepositorySnapshot,
): readonly RepositoryDiagnostic[] {
  return [
    ...checked.result.diagnostics,
    ...(readCheckedRepositoryLinks(checked)?.noteLinkWarnings ?? []),
  ];
}

/**
 * Check the proposed files as `wk check` would and refuse only the
 * diagnostics the edit introduces, each attributed to the edited field it
 * sits in; diagnostics the repository already had do not block. A link the
 * edit adds to an Epic note must resolve too.
 */
async function assertNoNewDiagnostics(
  context: RepositoryMutationContext,
  changes: readonly FileChange[],
  fields: ReadonlySet<string>,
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
  const introduced = introducedDiagnostics(
    blockingDiagnostics(context.checkedSnapshot),
    blockingDiagnostics(checked),
  );
  if (introduced.length > 0)
    throw new WorkflowEditRefusal(
      introduced.map((diagnostic) => {
        const field = originField(diagnostic, changes, fields);
        return field === undefined ? diagnostic : { ...diagnostic, field };
      }),
    );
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
      const introduced = introducedDiagnostics(
        context.checkedSnapshot.result.diagnostics,
        checked.result.diagnostics,
      );
      if (introduced.length > 0) throw new WorkflowEditRefusal(introduced);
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
    readonly warnings: readonly RepositoryDiagnostic[];
  }>(
    request.root,
    async (context) => {
      const target = context.checkedSnapshot.discovery.plans.find(
        ({ model }) => model.id === request.input.planId,
      );
      if (!target) {
        throw new WorkflowEditRefusal([
          {
            code: "EDIT_TARGET_NOT_FOUND",
            filePath: `${RECORDS_DIR}/plans/${request.input.planId}.plan`,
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
      return {
        changes: proposal.changes,
        transactionOptions: options.transactionOptions,
        validate: async (validationContext, changes) => {
          await assertNoNewDiagnostics(
            validationContext,
            changes,
            editedFieldNames(request),
            options.artifactObserver,
          );
        },
        postcondition: async (_mutationContext, transaction) => ({
          path: target.path,
          written: transaction.written,
          cleanupWarnings: transaction.cleanupWarnings,
          warnings: context.checkedSnapshot.result.diagnostics,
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
    readonly warnings: readonly RepositoryDiagnostic[];
  }>(
    request.root,
    async (context) => {
      const target = context.checkedSnapshot.discovery.epics.find(
        ({ model }) => model.id === request.input.epicId,
      );
      if (!target) {
        throw new WorkflowEditRefusal([
          {
            code: "EDIT_TARGET_NOT_FOUND",
            filePath: epicFilePath(request.input.epicId),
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
      const note = request.input.fields.note;
      const noteTarget =
        note === undefined
          ? undefined
          : epicNoteTarget(context.checkedSnapshot.discovery, target.model.id);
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
        note: noteTarget === "epic" ? note : undefined,
      });
      if (!proposal.accepted) {
        throw new WorkflowEditRefusal(proposal.diagnostics);
      }
      const logPath =
        epicLogFile(context.checkedSnapshot.discovery, target.model.id)?.path ??
        epicDotLogPath(target.model.id);
      const logChanges = (() => {
        if (note === undefined || noteTarget === "epic") return [];
        const logSource = context.sourceSnapshot.contents.get(logPath);
        if (noteTarget === "log" && logSource === undefined)
          throw new WorkflowEditRefusal([
            {
              code: "EDIT_SOURCE_MISSING",
              filePath: logPath,
              line: 1,
              message:
                "The checked source snapshot has no content for this Epic's log.",
            },
          ]);
        const appended = proposeEpicLogAppend(
          noteTarget === "log" ? logSource : undefined,
          logPath,
          target.model.id,
          note,
        );
        if (!appended.accepted)
          throw new WorkflowEditRefusal(appended.diagnostics);
        return appended.changes;
      })();
      const priorChanges = [...proposal.changes, ...logChanges];
      const writtenPath =
        proposal.changes.length === 0 && logChanges.length > 0
          ? logPath
          : target.path;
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
          await assertNoNewDiagnostics(
            validationContext,
            changes,
            editedFieldNames(request),
            options.artifactObserver,
          );
        },
        postcondition: async (_mutationContext, transaction) => ({
          path: writtenPath,
          written: transaction.written,
          cleanupWarnings: transaction.cleanupWarnings,
          warnings: context.checkedSnapshot.result.diagnostics,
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
    readonly warnings: readonly RepositoryDiagnostic[];
  }>(
    request.root,
    async (context) => {
      const target = context.checkedSnapshot.discovery.phases.find(
        ({ model }) =>
          model.epicId === request.input.epicId &&
          model.id === request.input.phaseId,
      );
      if (!target) {
        throw new WorkflowEditRefusal([
          {
            code: "EDIT_TARGET_NOT_FOUND",
            filePath: `${RECORDS_DIR}/tasks/${request.input.epicId}/${request.input.phaseId}.task`,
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
          await assertNoNewDiagnostics(
            validationContext,
            changes,
            editedFieldNames(request),
            options.artifactObserver,
          );
        },
        postcondition: async (_mutationContext, transaction) => ({
          path: target.path,
          written: transaction.written,
          cleanupWarnings: transaction.cleanupWarnings,
          warnings: context.checkedSnapshot.result.diagnostics,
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
    readonly warnings: readonly RepositoryDiagnostic[];
  }>(
    request.root,
    async (context) => {
      const target = context.checkedSnapshot.discovery.phases.find(
        ({ model }) =>
          model.epicId === request.input.epicId &&
          model.tasks.some(({ id }) => id === request.input.taskId),
      );
      if (!target) {
        throw new WorkflowEditRefusal([
          {
            code: "EDIT_TARGET_NOT_FOUND",
            filePath: `${RECORDS_DIR}/tasks/${request.input.epicId}`,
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
          await assertNoNewDiagnostics(
            validationContext,
            changes,
            editedFieldNames(request),
            options.artifactObserver,
          );
        },
        postcondition: async (_mutationContext, transaction) => ({
          path: target.path,
          written: transaction.written,
          cleanupWarnings: transaction.cleanupWarnings,
          warnings: context.checkedSnapshot.result.diagnostics,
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
    readonly warnings: readonly RepositoryDiagnostic[];
  }>(
    request.root,
    async (context) => {
      const target = context.checkedSnapshot.discovery.specs.find(
        ({ model }) => model.name === request.input.specId,
      );
      if (!target) {
        throw new WorkflowEditRefusal([
          {
            code: "EDIT_TARGET_NOT_FOUND",
            filePath: `${RECORDS_DIR}/specs/${request.input.specId}.spec`,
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
          await assertNoNewDiagnostics(
            validationContext,
            changes,
            editedFieldNames(request),
            options.artifactObserver,
          );
        },
        postcondition: async (_mutationContext, transaction) => ({
          path: target.path,
          written: transaction.written,
          cleanupWarnings: transaction.cleanupWarnings,
          warnings: context.checkedSnapshot.result.diagnostics,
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

/** The outcome of one Markdown document edit; the link command shares it for `supersedes`. */
export type DocumentMutation =
  | {
      readonly ok: true;
      readonly data: {
        readonly path: string;
        readonly written: boolean;
        readonly cleanupWarnings: readonly string[];
        readonly warnings: readonly RepositoryDiagnostic[];
      };
    }
  | {
      readonly ok: false;
      readonly diagnostics: readonly RepositoryDiagnostic[];
    };

/**
 * Edit one Markdown document through the checked mutation coordinator.
 *
 * Details: `propose` gets the file's text and the addresses of every declared document, and returns
 * the file's new text; the edit is refused when it introduces a check
 * diagnostic, and nothing is written. The file is never rewrapped: only the lines `propose` changed
 * differ.
 */
export async function applyDocumentEdit(
  root: string,
  document: { readonly kind: string; readonly name: string },
  propose: (source: string, declared: ReadonlySet<string>) => DocumentEdit,
  options: WorkflowEditOptions = {},
): Promise<DocumentMutation> {
  try {
    const data = await executeUnwrappedMutation(
      root,
      async (context) => {
        const target = documentsOf(context.checkedSnapshot.discovery).find(
          ({ model }) =>
            model.frontmatter?.kind === document.kind &&
            model.frontmatter.name === document.name,
        );
        if (!target)
          throw new WorkflowEditRefusal([
            {
              code: "EDIT_TARGET_NOT_FOUND",
              filePath: RECORDS_DIR,
              line: 1,
              message: `No document @${document.kind}.${document.name} is declared.`,
            },
          ]);
        const source = context.sourceSnapshot.contents.get(target.path);
        if (source === undefined)
          throw new WorkflowEditRefusal([
            {
              code: "EDIT_SOURCE_MISSING",
              filePath: target.path,
              line: 1,
              message:
                "The checked source snapshot has no content for this document.",
            },
          ]);
        const outcome = propose(
          source,
          new Set(
            documentsOf(context.checkedSnapshot.discovery).flatMap(
              ({ model }) =>
                model.frontmatter === undefined
                  ? []
                  : [`@${model.frontmatter.kind}.${model.frontmatter.name}`],
            ),
          ),
        );
        if (!outcome.ok)
          throw new WorkflowEditRefusal([
            {
              code: outcome.code,
              filePath: target.path,
              line: 1,
              message: outcome.message,
            },
          ]);
        return {
          changes:
            outcome.content === source
              ? []
              : [
                  {
                    path: target.path,
                    expected: source,
                    content: outcome.content,
                  },
                ],
          transactionOptions: options.transactionOptions,
          validate: async (validationContext, changes) =>
            assertNoNewDiagnostics(
              validationContext,
              changes,
              new Set(),
              options.artifactObserver,
            ),
          postcondition: async (_context, transaction) => ({
            path: target.path,
            written: transaction.written,
            cleanupWarnings: transaction.cleanupWarnings,
            warnings: context.checkedSnapshot.result.diagnostics,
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
    return { ok: true, data };
  } catch (error) {
    if (error instanceof WorkflowEditRefusal)
      return { ok: false, diagnostics: error.diagnostics };
    throw error;
  }
}

const recordKinds = new Set(["plan", "epic", "phase", "task", "spec"]);

/** The 0-based lines of the block under `header`: the lines after it that are blank or indented deeper. */
function blockAfter(
  lines: readonly string[],
  header: number,
): RecordStatusPlace {
  const indent = /^ */.exec(lines[header] ?? "")![0].length;
  let end = header;
  for (let at = header + 1; at < lines.length; at += 1) {
    const line = lines[at]!.replace(/\r$/, "");
    if (line.trim() === "") continue;
    if (/^ */.exec(line)![0].length <= indent) break;
    end = at;
  }
  return { start: header, end };
}

/**
 * The file and the lines of a Plan, Epic, phase, Task or Spec, or of one prose region of it.
 *
 * Details: a Plan's prose is its goal block and each object's lines (`Road.O1`); a Task's is its own
 * block; an Epic's or a Spec's is the whole file, a phase's what comes before its `tasks` line.
 */
function recordPlace(
  discovery: RepositoryDiscovery,
  lines: (path: string) => readonly string[] | undefined,
  kind: string,
  name: string,
  purpose: "status" | "prose",
): { readonly path: string; readonly place: RecordStatusPlace } | undefined {
  const whole = (path: string) => {
    const text = lines(path);
    return text === undefined
      ? undefined
      : { path, place: { start: 0, end: text.length - 1 } };
  };
  const [first, second] = name.split(".");
  if (kind === "spec") {
    const found = discovery.specs.find(({ model }) => model.name === name);
    return found ? whole(found.path) : undefined;
  }
  if (kind === "epic") {
    const found = discovery.epics.find(({ model }) => model.id === name);
    return found ? whole(found.path) : undefined;
  }
  if (kind === "phase") {
    const found = discovery.phases.find(
      ({ model }) => model.epicId === first && model.id === second,
    );
    const text = found && lines(found.path);
    if (!found || !text) return undefined;
    const tasks = text.findIndex((line) => /^tasks\s*$/.test(line));
    return {
      path: found.path,
      place: { start: 0, end: (tasks < 0 ? text.length : tasks) - 1 },
    };
  }
  if (kind === "plan") {
    const found = discovery.plans.find(({ model }) => model.id === first);
    const text = found && lines(found.path);
    if (!found || !text) return undefined;
    if (purpose === "status") return whole(found.path);
    if (second === undefined) {
      const goal = text.findIndex((line) => /^goal\s*$/.test(line));
      return goal < 0
        ? undefined
        : { path: found.path, place: blockAfter(text, goal) };
    }
    const object = [
      ...found.model.outcomes,
      ...found.model.decisions,
      ...found.model.constraints,
      ...found.model.questions,
      ...found.model.verification,
    ].find(({ id }) => id === second);
    return object
      ? { path: found.path, place: blockAfter(text, object.line - 1) }
      : undefined;
  }
  if (kind === "task") {
    for (const { path, model } of discovery.phases) {
      if (model.epicId !== first) continue;
      const task = model.tasks.find(({ id }) => id === second);
      const text = lines(path);
      if (task && text) return { path, place: blockAfter(text, task.line - 1) };
    }
  }
  return undefined;
}

/**
 * Edit one Plan, Epic, phase, Task or Spec file through the checked mutation coordinator.
 *
 * Details: `propose` gets the file's text and the lines of the record; the edit is refused when it
 * introduces a check diagnostic. A file that was already canonical is formatted again, so a column a
 * new field widens stays aligned; any other file keeps every line it had.
 */
async function applyRecordEdit(
  root: string,
  record: { readonly kind: string; readonly name: string },
  purpose: "status" | "prose",
  propose: (source: string, place: RecordStatusPlace) => DocumentEdit,
  options: WorkflowEditOptions = {},
): Promise<DocumentMutation> {
  try {
    const data = await executeUnwrappedMutation(
      root,
      async (context) => {
        const contents = context.sourceSnapshot.contents;
        const found = recordPlace(
          context.checkedSnapshot.discovery,
          (path) => contents.get(path)?.split("\n"),
          record.kind,
          record.name,
          purpose,
        );
        if (!found)
          throw new WorkflowEditRefusal([
            {
              code: "EDIT_TARGET_NOT_FOUND",
              filePath: RECORDS_DIR,
              line: 1,
              message: `No record @${record.kind}.${record.name} is declared.`,
            },
          ]);
        const source = contents.get(found.path)!;
        const outcome = propose(source, found.place);
        if (!outcome.ok)
          throw new WorkflowEditRefusal([
            {
              code: outcome.code,
              filePath: found.path,
              line: 1,
              message: outcome.message,
            },
          ]);
        const content =
          purpose === "status" &&
          formatRecordSource(source, found.path) === source
            ? formatRecordSource(outcome.content, found.path)
            : outcome.content;
        return {
          changes:
            content === source
              ? []
              : [{ path: found.path, expected: source, content }],
          transactionOptions: options.transactionOptions,
          validate: async (validationContext, changes) =>
            assertNoNewDiagnostics(
              validationContext,
              changes,
              new Set(),
              options.artifactObserver,
            ),
          postcondition: async (_context, transaction) => ({
            path: found.path,
            written: transaction.written,
            cleanupWarnings: transaction.cleanupWarnings,
            warnings: context.checkedSnapshot.result.diagnostics,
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
    return { ok: true, data };
  } catch (error) {
    if (error instanceof WorkflowEditRefusal)
      return { ok: false, diagnostics: error.diagnostics };
    throw error;
  }
}

async function editDocument(
  request: Extract<WorkflowEditRequest, { readonly op: "write.edit.document" }>,
  options: WorkflowEditOptions,
): Promise<WorkflowEditResult> {
  const { kind, name, slug, date, status, tag, description } = request.input;
  if (recordKinds.has(kind)) {
    const refused = (message: string) =>
      editResult(request, {
        ok: false,
        error: { code: "WRITE_REFUSED", message },
      });
    if (status !== undefined) {
      if (kind !== "plan" && kind !== "task" && kind !== "spec")
        return refused("--status with --into edits a Plan, a Task or a Spec.");
      const outcome = await applyRecordEdit(
        request.root,
        { kind, name },
        "status",
        (source, place) =>
          proposeRecordStatus(source, place, status.value, status.links[0]),
        options,
      );
      return outcome.ok
        ? editResult(request, outcome)
        : editResult(request, {
            ok: false,
            error: {
              code: "WRITE_REFUSED",
              message:
                outcome.diagnostics[0]?.message ?? "Workflow edit was refused.",
              diagnostics: outcome.diagnostics,
            },
          });
    }
    if (tag === undefined || slug === undefined)
      return refused(
        "A record edit needs a status, or a tag and an item slug.",
      );
    const outcome = await applyRecordEdit(
      request.root,
      { kind, name },
      "prose",
      (source, place) =>
        proposeRecordTag(source, place, slug, {
          tag: {
            verb: tag.verb,
            ...(tag.judge === undefined ? {} : { judge: tag.judge }),
            date,
            ...(tag.detail === undefined ? {} : { detail: tag.detail }),
          },
          ...(tag.why === undefined ? {} : { why: tag.why }),
          ...(tag.reverse === undefined ? {} : { reverse: tag.reverse }),
          ...(tag.reopenIf === undefined ? {} : { reopenIf: tag.reopenIf }),
        }),
      options,
    );
    return outcome.ok
      ? editResult(request, outcome)
      : editResult(request, {
          ok: false,
          error: {
            code: "WRITE_REFUSED",
            message:
              outcome.diagnostics[0]?.message ?? "Workflow edit was refused.",
            diagnostics: outcome.diagnostics,
          },
        });
  }
  const propose = (source: string): DocumentEdit => {
    if (description !== undefined) return proposeDescription(source, description);
    if (status !== undefined)
      return proposeStatus(source, {
        value: status.value,
        ...(status.judge === undefined ? {} : { judge: status.judge }),
        date,
        links: status.links,
      });
    if (tag === undefined || slug === undefined)
      return {
        ok: false,
        code: "EDIT_FIELDS_MISSING",
        message:
          "A document edit needs a status step, or a tag and an item slug.",
      };
    return proposeTag(source, slug, {
      tag: {
        verb: tag.verb,
        ...(tag.judge === undefined ? {} : { judge: tag.judge }),
        date,
        ...(tag.detail === undefined ? {} : { detail: tag.detail }),
      },
      ...(tag.why === undefined ? {} : { why: tag.why }),
      ...(tag.reverse === undefined ? {} : { reverse: tag.reverse }),
      ...(tag.reopenIf === undefined ? {} : { reopenIf: tag.reopenIf }),
    });
  };
  const outcome = await applyDocumentEdit(
    request.root,
    { kind, name },
    propose,
    options,
  );
  if (outcome.ok) return editResult(request, outcome);
  return editResult(request, {
    ok: false,
    error: {
      code: "WRITE_REFUSED",
      message: outcome.diagnostics[0]?.message ?? "Workflow edit was refused.",
      diagnostics: outcome.diagnostics,
    },
  });
}

const futureToleranceMs = 5 * 60 * 1000;

function appendedEntry(
  request: WorkflowEditRequest,
): { readonly name: string; readonly timestamp: string } | undefined {
  if (request.op === "write.edit.epic" && request.input.fields.note)
    return { name: "note", timestamp: request.input.fields.note.timestamp };
  if (
    (request.op === "write.edit.phase" || request.op === "write.edit.task") &&
    request.input.fields.comment
  )
    return {
      name: "comment",
      timestamp: request.input.fields.comment.timestamp,
    };
  return undefined;
}

/** Execute one checked, source-preserving wk edit. */
export async function executeWorkflowEditRequest(
  request: WorkflowEditRequest,
  options: WorkflowEditOptions = {},
): Promise<WorkflowEditResult> {
  const entry = appendedEntry(request);
  const now = (options.now ?? (() => new Date()))().getTime();
  if (entry && Date.parse(entry.timestamp) > now + futureToleranceMs)
    return editResult(request, {
      ok: false,
      error: {
        code: "WRITE_REFUSED",
        message: `The ${entry.name} time ${entry.timestamp} is more than 5 minutes in the future.`,
      },
    });
  try {
    if (request.op === "write.edit.document")
      return await editDocument(request, options);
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
