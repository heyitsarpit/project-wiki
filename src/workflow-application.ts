import { resolve } from "node:path";

import { Result, Schema } from "effect";

import type { FileTransactionOptions } from "./file-transaction.js";
import { formatWorkflowRepository } from "./workflow-cli/repair-format.js";
import { migrateSpecReferences } from "./spec-reference-migration.js";
import { repairSpecIndex } from "./repository.js";
import { readCheckedRepositoryLinks } from "./checked-repository.js";
import { checkRepositoryWithDiscovery } from "./repository-check.js";
import type { RepositoryArtifactCodecObserver } from "./repository-check.js";
import { cleanupTombstones } from "./workflow-mutations.js";
import { executeWorkflowCreateOperation } from "./workflow-create-application.js";
import {
  executeWorkflowEditRequest,
  WorkflowEditRequestSchema,
  WorkflowEditResultSchema,
} from "./workflow-edit-application.js";
import {
  executeWorkflowLinkRequest,
  WorkflowLinkRequestSchema,
  WorkflowLinkResultSchema,
} from "./workflow-link-application.js";
import {
  exportWorkflowData,
  importWorkflowData,
  WorkflowDataEnvelopeSchema,
  WorkflowDataImportResultSchema,
} from "./workflow-data.js";
import {
  executeWorkflowQueryBatch,
  executeWorkflowQuery,
  validateWorkflowQueryRequest,
} from "./workflow-query-service.js";
import type { WorkflowQueryExecution } from "./workflow-query-service.js";
import { SpecModelSchema } from "./spec-model.js";
import { SpecModelJsonSchema } from "./spec-model-json.js";
import type { WorkflowArtifactCodecObserver } from "./workflow-artifacts.js";
import {
  validRepositoryPlanPath,
  validRepositorySpecPath,
} from "./workflow-create-validation.js";
import { CreateRefusal } from "./workflow-create-errors.js";
import {
  executeWorkflowQueryLinks,
  executeWorkflowQueryStatus,
  WorkflowQueryLinksRequestSchema,
  WorkflowQueryStatusRequestSchema,
  WorkflowQueryWikiResultSchemas,
} from "./workflow-wiki.js";

const RepositoryDiagnosticSchema = Schema.Struct({
  filePath: Schema.String,
  line: Schema.Number,
  code: Schema.String,
  message: Schema.String,
});

const WorkflowLogicalIdSchema = Schema.String.check(
  Schema.isPattern(/^[A-Za-z][A-Za-z0-9_-]*$/),
);
const WorkflowPhaseIdSchema = Schema.String.check(
  Schema.isPattern(/^P\d+(?:[A-Za-z]\d*)*$/),
);
const WorkflowTaskIdSchema = Schema.String.check(
  Schema.isPattern(/^T\d+(?:[A-Za-z]\d*)*$/),
);
const WorkflowSpecPathSchema = Schema.String.check(
  Schema.makeFilter((path) =>
    validRepositorySpecPath(path) ? undefined : "Invalid repository spec path.",
  ),
);

const WorkflowCheckRequestSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("check"),
  root: Schema.NonEmptyString,
  requestId: Schema.optionalKey(Schema.String),
});

const WorkflowQueryListInputSchema = Schema.Struct({
  kind: Schema.Literals(["task", "epic", "spec"]),
  text: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Schema.String),
  epic: Schema.optionalKey(Schema.String),
  phase: Schema.optionalKey(Schema.String),
  assignee: Schema.optionalKey(Schema.String),
  priority: Schema.optionalKey(Schema.String),
  label: Schema.optionalKey(Schema.String),
  ready: Schema.optionalKey(Schema.Boolean),
  blocked: Schema.optionalKey(Schema.Boolean),
});

const WorkflowQueryShowInputSchema = Schema.Struct({
  reference: Schema.NonEmptyString,
  tree: Schema.optionalKey(Schema.Boolean),
  why: Schema.optionalKey(Schema.Boolean),
  notes: Schema.optionalKey(
    Schema.Union([
      Schema.Literal("all"),
      Schema.Int.check(Schema.isGreaterThan(0)),
    ]),
  ),
});

const WorkflowQueryReferencesInputSchema = Schema.Struct({
  reference: Schema.NonEmptyString,
});

const WorkflowQueryNextInputSchema = Schema.Struct({
  epic: Schema.optionalKey(Schema.String),
});

const WorkflowQueryListRequestSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("query.list"),
  root: Schema.NonEmptyString,
  requestId: Schema.optionalKey(Schema.String),
  input: WorkflowQueryListInputSchema,
});

const WorkflowQueryShowRequestSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("query.show"),
  root: Schema.NonEmptyString,
  requestId: Schema.optionalKey(Schema.String),
  input: WorkflowQueryShowInputSchema,
});

const WorkflowQueryReferencesRequestSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("query.references"),
  root: Schema.NonEmptyString,
  requestId: Schema.optionalKey(Schema.String),
  input: WorkflowQueryReferencesInputSchema,
});

const WorkflowQueryNextRequestSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("query.next"),
  root: Schema.NonEmptyString,
  requestId: Schema.optionalKey(Schema.String),
  input: WorkflowQueryNextInputSchema,
});

const WorkflowQueryBatchItemSchema = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("query.references"),
    requestId: Schema.optionalKey(Schema.String),
    input: WorkflowQueryReferencesInputSchema,
  }),
  Schema.Struct({
    op: Schema.Literal("query.list"),
    requestId: Schema.optionalKey(Schema.String),
    input: WorkflowQueryListInputSchema,
  }),
  Schema.Struct({
    op: Schema.Literal("query.show"),
    requestId: Schema.optionalKey(Schema.String),
    input: WorkflowQueryShowInputSchema,
  }),
  Schema.Struct({
    op: Schema.Literal("query.next"),
    requestId: Schema.optionalKey(Schema.String),
    input: WorkflowQueryNextInputSchema,
  }),
]);

const WorkflowQueryBatchRequestSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("query.batch"),
  root: Schema.NonEmptyString,
  requestId: Schema.optionalKey(Schema.String),
  input: Schema.Struct({
    queries: Schema.Array(WorkflowQueryBatchItemSchema),
  }),
});

const WorkflowRepairFormatRequestSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("repair.format"),
  root: Schema.NonEmptyString,
  requestId: Schema.optionalKey(Schema.String),
  input: Schema.Struct({
    mode: Schema.Literals(["check", "write"]),
    path: Schema.optionalKey(Schema.String),
    indentationWidth: Schema.optionalKey(Schema.Literals([2, 4])),
  }),
});

const WorkflowRepairIndexRequestSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("repair.index"),
  root: Schema.NonEmptyString,
  requestId: Schema.optionalKey(Schema.String),
  input: Schema.Struct({
    dryRun: Schema.optionalKey(Schema.Boolean),
  }),
});

const WorkflowRepairCleanupRequestSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("repair.cleanup"),
  root: Schema.NonEmptyString,
  requestId: Schema.optionalKey(Schema.String),
  input: Schema.Struct({
    dryRun: Schema.optionalKey(Schema.Boolean),
  }),
});

const WorkflowRepairMigrateSpecRefsRequestSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("repair.migrate.spec-refs"),
  root: Schema.NonEmptyString,
  requestId: Schema.optionalKey(Schema.String),
  input: Schema.Struct({
    dryRun: Schema.optionalKey(Schema.Boolean),
  }),
});

const WorkflowDataExportRequestSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("data.export"),
  root: Schema.NonEmptyString,
  requestId: Schema.optionalKey(Schema.String),
});

const WorkflowDataImportRequestSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("data.import"),
  root: Schema.NonEmptyString,
  requestId: Schema.optionalKey(Schema.String),
  input: Schema.Struct({
    envelope: WorkflowDataEnvelopeSchema,
    dryRun: Schema.optionalKey(Schema.Boolean),
  }),
});

const WorkflowCreatePlanRequestSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.create.plan"),
  root: Schema.NonEmptyString,
  requestId: Schema.optionalKey(Schema.String),
  input: Schema.Struct({
    id: WorkflowLogicalIdSchema,
    source: Schema.NonEmptyString,
    path: Schema.optionalKey(
      Schema.String.check(
        Schema.makeFilter((path) =>
          validRepositoryPlanPath(path)
            ? undefined
            : "Invalid repository plan path.",
        ),
      ),
    ),
  }),
});

const WorkflowCreateEpicRequestSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.create.epic"),
  root: Schema.NonEmptyString,
  requestId: Schema.optionalKey(Schema.String),
  input: Schema.Struct({
    id: WorkflowLogicalIdSchema,
    source: Schema.NonEmptyString,
  }),
});

const WorkflowCreatePhaseRequestSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.create.phase"),
  root: Schema.NonEmptyString,
  requestId: Schema.optionalKey(Schema.String),
  input: Schema.Struct({
    epicId: WorkflowLogicalIdSchema,
    id: Schema.optionalKey(WorkflowPhaseIdSchema),
    title: Schema.String,
  }),
});

const WorkflowCreateTaskRequestSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.create.task"),
  root: Schema.NonEmptyString,
  requestId: Schema.optionalKey(Schema.String),
  input: Schema.Struct({
    epicId: WorkflowLogicalIdSchema,
    phaseId: WorkflowPhaseIdSchema,
    id: Schema.optionalKey(WorkflowTaskIdSchema),
    fields: Schema.Struct({
      title: Schema.String,
      status: Schema.String,
      priority: Schema.String,
      labels: Schema.optionalKey(Schema.String),
      work_type: Schema.optionalKey(Schema.String),
      assignee: Schema.optionalKey(Schema.String),
      defer_until: Schema.optionalKey(Schema.String),
      parent: Schema.optionalKey(Schema.String),
      blocked_by: Schema.optionalKey(Schema.String),
      derives_from: Schema.optionalKey(Schema.String),
      satisfies: Schema.optionalKey(Schema.String),
    }),
    files: Schema.Struct({
      description: Schema.optionalKey(Schema.String),
      acceptance: Schema.optionalKey(Schema.String),
    }),
  }),
});

const WorkflowCreateSpecRequestSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.create.spec"),
  root: Schema.NonEmptyString,
  requestId: Schema.optionalKey(Schema.String),
  input: Schema.Struct({
    id: WorkflowLogicalIdSchema,
    path: WorkflowSpecPathSchema,
    source: Schema.NonEmptyString,
  }),
});

/** Request variants are added here as their application routes are integrated. */
export const WorkflowRequestSchema = Schema.Union([
  WorkflowCheckRequestSchema,
  WorkflowQueryBatchRequestSchema,
  WorkflowQueryListRequestSchema,
  WorkflowQueryShowRequestSchema,
  WorkflowQueryNextRequestSchema,
  WorkflowQueryReferencesRequestSchema,
  WorkflowQueryLinksRequestSchema,
  WorkflowQueryStatusRequestSchema,
  WorkflowRepairFormatRequestSchema,
  WorkflowRepairIndexRequestSchema,
  WorkflowRepairCleanupRequestSchema,
  WorkflowRepairMigrateSpecRefsRequestSchema,
  WorkflowDataExportRequestSchema,
  WorkflowDataImportRequestSchema,
  WorkflowCreatePlanRequestSchema,
  WorkflowCreateEpicRequestSchema,
  WorkflowCreatePhaseRequestSchema,
  WorkflowCreateTaskRequestSchema,
  WorkflowCreateSpecRequestSchema,
  WorkflowEditRequestSchema,
  WorkflowLinkRequestSchema,
]);
export type WorkflowRequest = typeof WorkflowRequestSchema.Type;
export type WorkflowQueryRequest = Extract<
  WorkflowRequest,
  {
    readonly op:
      | "query.list"
      | "query.show"
      | "query.next"
      | "query.references";
  }
>;
export type WorkflowQueryBatchRequest = Extract<
  WorkflowRequest,
  { readonly op: "query.batch" }
>;
export type WorkflowRepairRequest = Extract<
  WorkflowRequest,
  { readonly op: `repair.${string}` }
>;
export type WorkflowDataRequest = Extract<
  WorkflowRequest,
  { readonly op: `data.${string}` }
>;
export type WorkflowCreateRequest = Extract<
  WorkflowRequest,
  { readonly op: `write.create.${string}` }
>;
export type WorkflowEditRequest = Extract<
  WorkflowRequest,
  { readonly op: `write.edit.${string}` }
>;
export type WorkflowLinkRequest = Extract<
  WorkflowRequest,
  { readonly op: "write.link" }
>;

const CheckDataSchema = Schema.Struct({
  diagnostics: Schema.Array(RepositoryDiagnosticSchema),
  warnings: Schema.optionalKey(Schema.Array(RepositoryDiagnosticSchema)),
});

const TaskReadinessSchema = Schema.Struct({
  ready: Schema.Boolean,
  reasons: Schema.Array(
    Schema.Literals([
      "ambiguous-task",
      "task-not-open",
      "not-leaf",
      "epic-not-active",
      "deferred",
      "unresolved-blocker",
    ]),
  ),
  unresolvedBlockers: Schema.optionalKey(Schema.Array(Schema.String)),
});

const WorkflowTaskProjectionFields = {
  id: Schema.String,
  epicId: Schema.String,
  phaseId: Schema.String,
  filePath: Schema.String,
  title: Schema.String,
  status: Schema.String,
  priority: Schema.Literals(["low", "medium", "high", "max"]),
  assignee: Schema.optionalKey(Schema.String),
  workType: Schema.optionalKey(Schema.String),
  labels: Schema.Array(Schema.String),
  deferUntil: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  acceptance: Schema.optionalKey(Schema.String),
  deletionReason: Schema.optionalKey(Schema.String),
  comments: Schema.Array(
    Schema.Struct({ timestamp: Schema.String, text: Schema.String }),
  ),
  parent: Schema.Array(Schema.String),
  blockedBy: Schema.Array(Schema.String),
  derivesFrom: Schema.Array(Schema.String),
  satisfies: Schema.Array(Schema.String),
  readiness: Schema.optionalKey(TaskReadinessSchema),
};

const WorkflowTaskProjectionSchema = Schema.Struct(
  WorkflowTaskProjectionFields,
);
type WorkflowTaskProjection = typeof WorkflowTaskProjectionSchema.Type;

interface WorkflowTaskTreeProjection extends WorkflowTaskProjection {
  readonly children: readonly WorkflowTaskTreeProjection[];
}

const WorkflowTaskTreeSchema: Schema.Codec<WorkflowTaskTreeProjection> =
  Schema.suspend((): Schema.Codec<WorkflowTaskTreeProjection> =>
    Schema.Struct({
      ...WorkflowTaskProjectionFields,
      children: Schema.Array(WorkflowTaskTreeSchema),
    }),
  );

const WorkflowEpicProjectionSchema = Schema.Struct({
  kind: Schema.Literal("epic"),
  id: Schema.String,
  title: Schema.String,
  status: Schema.String,
  description: Schema.optionalKey(Schema.String),
  blockedBy: Schema.Array(Schema.String),
  derivesFrom: Schema.Array(Schema.String),
  skill: Schema.optionalKey(Schema.String),
  run: Schema.optionalKey(Schema.String),
  instructions: Schema.optionalKey(Schema.String),
  cadence: Schema.optionalKey(Schema.String),
  stops: Schema.optionalKey(Schema.String),
  notes: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ timestamp: Schema.String, text: Schema.String }),
    ),
  ),
});

const WorkflowPhaseProjectionSchema = Schema.Struct({
  kind: Schema.Literal("phase-tasks"),
  id: Schema.String,
  epicId: Schema.String,
  title: Schema.String,
  description: Schema.optionalKey(Schema.String),
  comments: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ timestamp: Schema.String, text: Schema.String }),
    ),
  ),
});

const WorkflowProgressSchema = Schema.Struct({
  totalLeafTasks: Schema.Number,
  unfinishedLeafTasks: Schema.Number,
  finishedLeafTasks: Schema.Number,
  tombstoneLeafTasks: Schema.Number,
  statusCounts: Schema.Record(Schema.String, Schema.Number),
});

const WorkflowNoReadyReasonsSchema = Schema.Struct({
  tasks: Schema.Number,
  byStatus: Schema.Record(Schema.String, Schema.Number),
  blocked: Schema.Number,
  inactiveEpics: Schema.Array(Schema.String),
});

const WorkflowTaskListDataSchema = Schema.Struct({
  tasks: Schema.Array(WorkflowTaskProjectionSchema),
  why: Schema.optionalKey(WorkflowNoReadyReasonsSchema),
});

const WorkflowEpicListDataSchema = Schema.Struct({
  epics: Schema.Array(WorkflowEpicProjectionSchema),
});

const WorkflowQueryListDataSchema = Schema.Union([
  WorkflowTaskListDataSchema,
  WorkflowEpicListDataSchema,
  Schema.Struct({
    specs: Schema.Array(
      Schema.Struct({
        name: SpecModelSchema.fields.name,
        filePath: Schema.String,
        header: SpecModelSchema.fields.header,
      }),
    ),
  }),
]);

const WorkflowEpicTreeSchema = Schema.Struct({
  ...WorkflowEpicProjectionSchema.fields,
  phases: Schema.Array(
    Schema.Struct({
      ...WorkflowPhaseProjectionSchema.fields,
      tasks: Schema.Array(WorkflowTaskProjectionSchema),
    }),
  ),
});

const WorkflowPhaseTreeSchema = Schema.Struct({
  ...WorkflowPhaseProjectionSchema.fields,
  tasks: Schema.Array(WorkflowTaskProjectionSchema),
});

const WorkflowPlanObjectProjectionSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  description: Schema.optionalKey(Schema.String),
});

const WorkflowPlanProjectionSchema = Schema.Struct({
  id: Schema.String,
  filePath: Schema.String,
  title: Schema.String,
  status: Schema.optionalKey(Schema.String),
  goal: Schema.String,
  outcomes: Schema.Array(WorkflowPlanObjectProjectionSchema),
  decisions: Schema.Array(WorkflowPlanObjectProjectionSchema),
  constraints: Schema.Array(WorkflowPlanObjectProjectionSchema),
  questions: Schema.Array(WorkflowPlanObjectProjectionSchema),
  verification: Schema.Array(WorkflowPlanObjectProjectionSchema),
});

const WorkflowQueryShowDataSchema = Schema.Union([
  Schema.Struct({
    spec: Schema.Struct({
      ...SpecModelJsonSchema.fields,
      filePath: Schema.String,
    }),
  }),
  Schema.Struct({ task: WorkflowTaskProjectionSchema }),
  Schema.Struct({ plan: WorkflowPlanProjectionSchema }),
  Schema.Struct({ tree: WorkflowTaskTreeSchema }),
  Schema.Struct({
    epic: WorkflowEpicProjectionSchema,
    progress: WorkflowProgressSchema,
  }),
  Schema.Struct({
    tree: WorkflowEpicTreeSchema,
    progress: WorkflowProgressSchema,
  }),
  Schema.Struct({
    phase: WorkflowPhaseProjectionSchema,
    progress: WorkflowProgressSchema,
    tasks: Schema.Array(WorkflowTaskProjectionSchema),
  }),
  Schema.Struct({
    tree: WorkflowPhaseTreeSchema,
    progress: WorkflowProgressSchema,
  }),
]);

const WorkflowQueryNextDataSchema = Schema.Struct({
  task: Schema.NullOr(WorkflowTaskProjectionSchema),
  inProgress: Schema.Array(WorkflowTaskProjectionSchema),
  why: Schema.optionalKey(WorkflowNoReadyReasonsSchema),
});

const WorkflowRepairFormatDataSchema = Schema.Struct({
  files: Schema.Array(Schema.String),
  written: Schema.Boolean,
  cleanupWarnings: Schema.Array(Schema.String),
});

const WorkflowRepairDiagnosticSchema = Schema.Struct({
  filePath: Schema.String,
  line: Schema.Number,
  code: Schema.String,
  message: Schema.String,
  start: Schema.optionalKey(Schema.Number),
  end: Schema.optionalKey(Schema.Number),
});

const WorkflowFileChangePreviewSchema = Schema.Struct({
  path: Schema.String,
  action: Schema.Literals(["create", "update", "delete"]),
  before: Schema.NullOr(Schema.String),
  after: Schema.NullOr(Schema.String),
});

const WorkflowRepairIndexDataSchema = Schema.Struct({
  paths: Schema.Array(Schema.String),
  diagnostics: Schema.Array(WorkflowRepairDiagnosticSchema),
  written: Schema.Boolean,
  preview: Schema.Array(WorkflowFileChangePreviewSchema),
  cleanupWarnings: Schema.Array(Schema.String),
});

const WorkflowRepairCleanupDataSchema = Schema.Struct({
  preview: Schema.Array(WorkflowFileChangePreviewSchema),
  diagnostics: Schema.Array(WorkflowRepairDiagnosticSchema),
  written: Schema.Boolean,
  cleanupWarnings: Schema.optionalKey(Schema.Array(Schema.String)),
  removedTaskCount: Schema.optionalKey(Schema.Number),
});

const WorkflowRepairMigrateSpecRefsDataSchema = Schema.Struct({
  preview: Schema.Array(WorkflowFileChangePreviewSchema),
  diagnostics: Schema.Array(WorkflowRepairDiagnosticSchema),
  written: Schema.Boolean,
  cleanupWarnings: Schema.Array(Schema.String),
});

const WorkflowDataImportDataSchema = WorkflowDataImportResultSchema;

const WorkflowCreateDataSchema = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
  cleanupWarnings: Schema.Array(Schema.String),
});

const WorkflowWriteErrorSchema = Schema.Struct({
  code: Schema.Literals(["WRITE_REFUSED", "WRITE_FAILED"]),
  message: Schema.String,
  diagnostics: Schema.optionalKey(Schema.Array(WorkflowRepairDiagnosticSchema)),
});

const WorkflowErrorSchema = Schema.Struct({
  code: Schema.Literals([
    "INVALID_JSON",
    "INVALID_REQUEST",
    "UNSUPPORTED_VERSION",
    "UNSUPPORTED_OPERATION",
    "CHECK_FAILED",
    "QUERY_FAILED",
    "QUERY_NOT_FOUND",
    "REPAIR_FAILED",
    "DATA_FAILED",
    "WRITE_REFUSED",
    "WRITE_FAILED",
  ]),
  message: Schema.String,
});

const WorkflowCheckSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("check"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(true),
  data: CheckDataSchema,
});

const WorkflowCheckInvalidSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("check"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(false),
  data: CheckDataSchema,
});

const WorkflowCheckErrorSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("check"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(false),
  error: WorkflowErrorSchema,
});

const WorkflowQueryListSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("query.list"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(true),
  data: WorkflowQueryListDataSchema,
});

const WorkflowQueryShowSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("query.show"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(true),
  data: WorkflowQueryShowDataSchema,
});

const WorkflowQueryNextSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("query.next"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(true),
  data: WorkflowQueryNextDataSchema,
});

const WorkflowQueryReferenceSchema = Schema.Struct({
  sourcePath: Schema.String,
  line: Schema.Number,
  target: Schema.String,
  kind: Schema.Literals([
    "spec",
    "derivesFrom",
    "satisfies",
    "parent",
    "blockedBy",
    "belongsTo",
  ]),
});
const WorkflowQueryReferencesSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("query.references"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(true),
  data: Schema.Struct({
    reference: Schema.String,
    filePath: Schema.String,
    incoming: Schema.Array(WorkflowQueryReferenceSchema),
    outgoing: Schema.Array(WorkflowQueryReferenceSchema),
  }),
});

const WorkflowQueryInvalidSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literals([
    "query.list",
    "query.show",
    "query.next",
    "query.references",
  ]),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(false),
  data: CheckDataSchema,
});

const WorkflowQueryErrorResponseSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literals([
    "query.list",
    "query.show",
    "query.next",
    "query.references",
  ]),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(false),
  error: WorkflowErrorSchema,
});

const WorkflowQueryBatchItemResultSchema = Schema.Union([
  WorkflowQueryListSuccessSchema,
  WorkflowQueryShowSuccessSchema,
  WorkflowQueryNextSuccessSchema,
  WorkflowQueryReferencesSuccessSchema,
  WorkflowQueryInvalidSchema,
  WorkflowQueryErrorResponseSchema,
]);

const WorkflowQueryBatchDataSchema = Schema.Struct({
  results: Schema.Array(WorkflowQueryBatchItemResultSchema),
});

const WorkflowQueryBatchSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("query.batch"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(true),
  data: WorkflowQueryBatchDataSchema,
});

const WorkflowQueryBatchFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("query.batch"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(false),
  data: WorkflowQueryBatchDataSchema,
});

const WorkflowQueryBatchErrorSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("query.batch"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(false),
  error: WorkflowErrorSchema,
});

const WorkflowRepairFormatSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("repair.format"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(true),
  data: WorkflowRepairFormatDataSchema,
});

const WorkflowRepairFormatCheckFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("repair.format"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(false),
  data: WorkflowRepairFormatDataSchema,
});

const WorkflowRepairFormatErrorSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("repair.format"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(false),
  error: WorkflowErrorSchema,
});

const WorkflowRepairIndexSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("repair.index"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(true),
  data: WorkflowRepairIndexDataSchema,
});

const WorkflowRepairIndexInvalidSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("repair.index"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(false),
  data: WorkflowRepairIndexDataSchema,
});

const WorkflowRepairIndexErrorSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("repair.index"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(false),
  error: WorkflowErrorSchema,
});

const WorkflowRepairCleanupSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("repair.cleanup"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(true),
  data: WorkflowRepairCleanupDataSchema,
});

const WorkflowRepairCleanupInvalidSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("repair.cleanup"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(false),
  data: WorkflowRepairCleanupDataSchema,
});

const WorkflowRepairCleanupErrorSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("repair.cleanup"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(false),
  error: WorkflowErrorSchema,
});

const WorkflowRepairMigrateSpecRefsSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("repair.migrate.spec-refs"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(true),
  data: WorkflowRepairMigrateSpecRefsDataSchema,
});

const WorkflowRepairMigrateSpecRefsInvalidSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("repair.migrate.spec-refs"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(false),
  data: WorkflowRepairMigrateSpecRefsDataSchema,
});

const WorkflowRepairMigrateSpecRefsErrorSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("repair.migrate.spec-refs"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(false),
  error: WorkflowErrorSchema,
});

const WorkflowDataExportSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("data.export"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(true),
  data: WorkflowDataEnvelopeSchema,
});

const WorkflowDataExportErrorSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("data.export"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(false),
  error: WorkflowErrorSchema,
});

const WorkflowDataImportSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("data.import"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(true),
  data: WorkflowDataImportDataSchema,
});

const WorkflowDataImportInvalidSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("data.import"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(false),
  data: WorkflowDataImportDataSchema,
});

const WorkflowDataImportErrorSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("data.import"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(false),
  error: WorkflowErrorSchema,
});

const WorkflowCreatePlanSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.create.plan"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(true),
  data: WorkflowCreateDataSchema,
});

const WorkflowCreatePlanErrorSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.create.plan"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(false),
  error: WorkflowWriteErrorSchema,
});

const WorkflowCreateEpicSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.create.epic"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(true),
  data: WorkflowCreateDataSchema,
});

const WorkflowCreateEpicErrorSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.create.epic"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(false),
  error: WorkflowWriteErrorSchema,
});

const WorkflowCreatePhaseSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.create.phase"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(true),
  data: WorkflowCreateDataSchema,
});

const WorkflowCreatePhaseErrorSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.create.phase"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(false),
  error: WorkflowWriteErrorSchema,
});

const WorkflowCreateTaskSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.create.task"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(true),
  data: WorkflowCreateDataSchema,
});

const WorkflowCreateTaskErrorSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.create.task"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(false),
  error: WorkflowWriteErrorSchema,
});

const WorkflowCreateSpecSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.create.spec"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(true),
  data: WorkflowCreateDataSchema,
});

const WorkflowCreateSpecErrorSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.create.spec"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(false),
  error: WorkflowWriteErrorSchema,
});

const WorkflowErrorResponseSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.String,
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(false),
  error: WorkflowErrorSchema,
});

/** Result variants are added here as their application routes are integrated. */
export const WorkflowResultSchema = Schema.Union([
  ...WorkflowQueryWikiResultSchemas,
  WorkflowCheckSuccessSchema,
  WorkflowCheckInvalidSchema,
  WorkflowCheckErrorSchema,
  WorkflowQueryBatchSuccessSchema,
  WorkflowQueryBatchFailureSchema,
  WorkflowQueryBatchErrorSchema,
  WorkflowQueryListSuccessSchema,
  WorkflowQueryShowSuccessSchema,
  WorkflowQueryNextSuccessSchema,
  WorkflowQueryReferencesSuccessSchema,
  WorkflowQueryInvalidSchema,
  WorkflowQueryErrorResponseSchema,
  WorkflowRepairFormatSuccessSchema,
  WorkflowRepairFormatCheckFailureSchema,
  WorkflowRepairFormatErrorSchema,
  WorkflowRepairIndexSuccessSchema,
  WorkflowRepairIndexInvalidSchema,
  WorkflowRepairIndexErrorSchema,
  WorkflowRepairCleanupSuccessSchema,
  WorkflowRepairCleanupInvalidSchema,
  WorkflowRepairCleanupErrorSchema,
  WorkflowRepairMigrateSpecRefsSuccessSchema,
  WorkflowRepairMigrateSpecRefsInvalidSchema,
  WorkflowRepairMigrateSpecRefsErrorSchema,
  WorkflowDataExportSuccessSchema,
  WorkflowDataExportErrorSchema,
  WorkflowDataImportSuccessSchema,
  WorkflowDataImportInvalidSchema,
  WorkflowDataImportErrorSchema,
  WorkflowCreatePlanSuccessSchema,
  WorkflowCreatePlanErrorSchema,
  WorkflowCreateEpicSuccessSchema,
  WorkflowCreateEpicErrorSchema,
  WorkflowCreatePhaseSuccessSchema,
  WorkflowCreatePhaseErrorSchema,
  WorkflowCreateTaskSuccessSchema,
  WorkflowCreateTaskErrorSchema,
  WorkflowCreateSpecSuccessSchema,
  WorkflowCreateSpecErrorSchema,
  WorkflowEditResultSchema,
  WorkflowLinkResultSchema,
  WorkflowErrorResponseSchema,
]);
export type WorkflowResult = typeof WorkflowResultSchema.Type;
export type WorkflowQueryResult = Extract<
  WorkflowResult,
  {
    readonly op:
      | "query.list"
      | "query.show"
      | "query.next"
      | "query.references";
  }
>;
export type WorkflowRepairFormatResult = Extract<
  WorkflowResult,
  { readonly op: "repair.format" }
>;
export type WorkflowRepairIndexResult = Extract<
  WorkflowResult,
  { readonly op: "repair.index" }
>;
export type WorkflowRepairCleanupResult = Extract<
  WorkflowResult,
  { readonly op: "repair.cleanup" }
>;
export type WorkflowRepairMigrateSpecRefsResult = Extract<
  WorkflowResult,
  { readonly op: "repair.migrate.spec-refs" }
>;
export type WorkflowDataResult = Extract<
  WorkflowResult,
  { readonly op: `data.${string}` }
>;
export type WorkflowCreateResult = Extract<
  WorkflowResult,
  { readonly op: `write.create.${string}` }
>;
export type WorkflowEditResult = Extract<
  WorkflowResult,
  { readonly op: `write.edit.${string}` }
>;
export type WorkflowLinkResult = Extract<
  WorkflowResult,
  { readonly op: "write.link" }
>;
export type WorkflowResultForRequest<Request extends WorkflowRequest> = Extract<
  WorkflowResult,
  { readonly op: Request["op"] }
>;

export interface WorkflowApplicationService {
  readonly execute: <Request extends WorkflowRequest>(
    request: Request,
  ) => Promise<WorkflowResultForRequest<Request>>;
}

export interface WorkflowApplicationServiceOptions {
  readonly repairTransactionOptions?: Pick<
    FileTransactionOptions,
    "removeBackup"
  >;
  readonly repairIndexSnapshot?: () => Promise<void>;
  readonly workflowArtifactCodecObserver?: WorkflowArtifactCodecObserver;
}

function requestIdFields(requestId: string | undefined): {
  readonly requestId?: string;
} {
  return requestId === undefined ? {} : { requestId };
}

function checkedWorkflowResult(value: unknown): WorkflowResult {
  const encoded = Schema.encodeUnknownSync(WorkflowResultSchema)(value);
  return Schema.decodeUnknownSync(WorkflowResultSchema)(encoded);
}

function checkedWorkflowResultFor<Request extends WorkflowRequest>(
  request: Request,
  value: unknown,
): WorkflowResultForRequest<Request> {
  const result = checkedWorkflowResult(value);
  if (result.op !== request.op) {
    throw new Error("Workflow application result does not match its request.");
  }
  return result as WorkflowResultForRequest<Request>;
}

export function queryResultForExecution(
  request: WorkflowQueryRequest,
  execution: WorkflowQueryExecution,
): WorkflowQueryResult {
  const common = {
    version: 1 as const,
    op: request.op,
    root: request.root,
    ...requestIdFields(request.requestId),
  };
  if (execution.kind === "invalid") {
    return checkedWorkflowResultFor(request, {
      ...common,
      ok: false,
      data: { diagnostics: execution.diagnostics },
    });
  }
  if (execution.kind === "not-found") {
    return checkedWorkflowResultFor(request, {
      ...common,
      ok: false,
      error: { code: "QUERY_NOT_FOUND", message: execution.message },
    });
  }
  if (execution.kind === "failure") {
    return checkedWorkflowResultFor(request, {
      ...common,
      ok: false,
      error: { code: "QUERY_FAILED", message: execution.message },
    });
  }
  return checkedWorkflowResultFor(request, {
    ...common,
    ok: true,
    data: execution.data,
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function repositoryArtifactObserver(
  observer: WorkflowArtifactCodecObserver | undefined,
): RepositoryArtifactCodecObserver | undefined {
  if (!observer) return undefined;
  const forward = (kind: "spec" | "plan" | "epic" | "phase-tasks") => {
    if (kind === "spec") return;
    observer.onLayoutParse?.(kind);
  };
  const forwardSchema = (kind: "spec" | "plan" | "epic" | "phase-tasks") => {
    if (kind === "spec") return;
    observer.onSchemaDecode?.(kind);
  };
  const forwardFormat = (kind: "spec" | "plan" | "epic" | "phase-tasks") => {
    if (kind === "spec") return;
    observer.onFormat?.(kind);
  };
  return {
    onLayoutParse: forward,
    onSchemaDecode: forwardSchema,
    onFormat: forwardFormat,
  };
}

/** Shared application behavior for checks, queries, writes, repair, and data operations. */
export function createWorkflowApplicationService(
  options: WorkflowApplicationServiceOptions = {},
): WorkflowApplicationService {
  return {
    async execute<Request extends WorkflowRequest>(
      request: Request,
    ): Promise<WorkflowResultForRequest<Request>> {
      const root = resolve(request.root);
      const envelope = {
        version: 1 as const,
        op: "check" as const,
        root,
      };
      if (request.op === "query.batch") {
        const queries: WorkflowQueryRequest[] = request.input.queries.map(
          (query) => ({ version: 1, root, ...query }),
        );
        const results: (WorkflowQueryResult | undefined)[] = Array.from(
          { length: queries.length },
          () => undefined,
        );
        const executable: {
          readonly index: number;
          readonly request: WorkflowQueryRequest;
        }[] = [];
        for (const [index, query] of queries.entries()) {
          const inputError = validateWorkflowQueryRequest(query);
          if (inputError) {
            results[index] = checkedWorkflowResultFor(query, {
              version: 1,
              op: query.op,
              root,
              ...requestIdFields(query.requestId),
              ok: false,
              error: { code: "INVALID_REQUEST", message: inputError },
            });
          } else {
            executable.push({ index, request: query });
          }
        }

        const executions = await executeWorkflowQueryBatch(
          executable.map(({ request: query }) => query),
          repositoryArtifactObserver(options.workflowArtifactCodecObserver),
        );
        for (const [index, execution] of executions.entries()) {
          const item = executable[index]!;
          results[item.index] = queryResultForExecution(
            item.request,
            execution,
          );
        }
        const queryResults = results.map((result) => {
          if (!result) throw new Error("Query batch result was not populated.");
          return result;
        });
        return checkedWorkflowResultFor(request, {
          ...envelope,
          op: request.op,
          ...requestIdFields(request.requestId),
          ok: queryResults.every(({ ok }) => ok),
          data: { results: queryResults },
        });
      }
      if (
        request.op === "write.create.plan" ||
        request.op === "write.create.epic" ||
        request.op === "write.create.phase" ||
        request.op === "write.create.task" ||
        request.op === "write.create.spec"
      ) {
        try {
          const data = await executeWorkflowCreateOperation(
            request,
            root,
            options.workflowArtifactCodecObserver,
          );
          return checkedWorkflowResultFor(request, {
            ...envelope,
            op: request.op,
            ...requestIdFields(request.requestId),
            ok: true,
            data,
          });
        } catch (error) {
          const refused = error instanceof CreateRefusal;
          return checkedWorkflowResultFor(request, {
            ...envelope,
            op: request.op,
            ...requestIdFields(request.requestId),
            ok: false,
            error: {
              code: refused ? "WRITE_REFUSED" : "WRITE_FAILED",
              message: errorMessage(error),
              ...(refused && error.diagnostics.length > 0
                ? { diagnostics: error.diagnostics }
                : {}),
            },
          });
        }
      }
      if (request.op === "repair.format") {
        try {
          const formatted = await formatWorkflowRepository(root, {
            ...(request.input.path === undefined
              ? {}
              : { path: request.input.path }),
            ...(request.input.indentationWidth === undefined
              ? {}
              : { indentationWidth: request.input.indentationWidth }),
            write: request.input.mode === "write",
            ...(options.repairTransactionOptions === undefined
              ? {}
              : { transactionOptions: options.repairTransactionOptions }),
          });
          const data = {
            files: formatted.files,
            written: formatted.written,
            cleanupWarnings: formatted.cleanupWarnings,
          };
          return checkedWorkflowResultFor(request, {
            ...envelope,
            op: request.op,
            ...requestIdFields(request.requestId),
            ok: request.input.mode === "write" || formatted.files.length === 0,
            data,
          });
        } catch (error) {
          return checkedWorkflowResultFor(request, {
            ...envelope,
            op: request.op,
            ...requestIdFields(request.requestId),
            ok: false,
            error: { code: "REPAIR_FAILED", message: errorMessage(error) },
          });
        }
      }
      if (request.op === "repair.index") {
        try {
          const repaired = await repairSpecIndex(root, {
            dryRun: request.input.dryRun ?? false,
            ...(options.repairTransactionOptions === undefined
              ? {}
              : { transactionOptions: options.repairTransactionOptions }),
            ...(options.repairIndexSnapshot === undefined
              ? {}
              : { assertReadSnapshot: options.repairIndexSnapshot }),
          });
          return checkedWorkflowResultFor(request, {
            ...envelope,
            op: request.op,
            ...requestIdFields(request.requestId),
            ok: repaired.diagnostics.length === 0,
            data: {
              paths: repaired.paths,
              diagnostics: repaired.diagnostics,
              written: repaired.written,
              preview: repaired.preview,
              cleanupWarnings: repaired.cleanupWarnings,
            },
          });
        } catch (error) {
          return checkedWorkflowResultFor(request, {
            ...envelope,
            op: request.op,
            ...requestIdFields(request.requestId),
            ok: false,
            error: { code: "REPAIR_FAILED", message: errorMessage(error) },
          });
        }
      }
      if (request.op === "repair.cleanup") {
        try {
          const cleaned = await cleanupTombstones(root, {
            dryRun: request.input.dryRun ?? false,
          });
          return checkedWorkflowResultFor(request, {
            ...envelope,
            op: request.op,
            ...requestIdFields(request.requestId),
            ok: cleaned.diagnostics.length === 0,
            data: cleaned,
          });
        } catch (error) {
          return checkedWorkflowResultFor(request, {
            ...envelope,
            op: request.op,
            ...requestIdFields(request.requestId),
            ok: false,
            error: { code: "REPAIR_FAILED", message: errorMessage(error) },
          });
        }
      }
      if (request.op === "repair.migrate.spec-refs") {
        try {
          const migrated = await migrateSpecReferences(root, {
            dryRun: request.input.dryRun ?? false,
            ...(options.repairTransactionOptions === undefined
              ? {}
              : { transactionOptions: options.repairTransactionOptions }),
          });
          return checkedWorkflowResultFor(request, {
            ...envelope,
            op: request.op,
            ...requestIdFields(request.requestId),
            ok: migrated.diagnostics.length === 0,
            data: migrated,
          });
        } catch (error) {
          return checkedWorkflowResultFor(request, {
            ...envelope,
            op: request.op,
            ...requestIdFields(request.requestId),
            ok: false,
            error: { code: "REPAIR_FAILED", message: errorMessage(error) },
          });
        }
      }
      if (request.op === "data.export") {
        try {
          const data = await exportWorkflowData(root);
          return checkedWorkflowResultFor(request, {
            ...envelope,
            op: request.op,
            ...requestIdFields(request.requestId),
            ok: true,
            data,
          });
        } catch (error) {
          return checkedWorkflowResultFor(request, {
            ...envelope,
            op: request.op,
            ...requestIdFields(request.requestId),
            ok: false,
            error: { code: "DATA_FAILED", message: errorMessage(error) },
          });
        }
      }
      if (request.op === "data.import") {
        try {
          const data = await importWorkflowData(root, request.input.envelope, {
            dryRun: request.input.dryRun ?? false,
          });
          return checkedWorkflowResultFor(request, {
            ...envelope,
            op: request.op,
            ...requestIdFields(request.requestId),
            ok: data.diagnostics.length === 0,
            data,
          });
        } catch (error) {
          return checkedWorkflowResultFor(request, {
            ...envelope,
            op: request.op,
            ...requestIdFields(request.requestId),
            ok: false,
            error: { code: "DATA_FAILED", message: errorMessage(error) },
          });
        }
      }
      if (
        request.op === "write.edit.plan" ||
        request.op === "write.edit.epic" ||
        request.op === "write.edit.phase" ||
        request.op === "write.edit.task" ||
        request.op === "write.edit.spec"
      ) {
        return checkedWorkflowResultFor(
          request,
          await executeWorkflowEditRequest(request),
        );
      }
      if (request.op === "query.links") {
        return checkedWorkflowResultFor(
          request,
          await executeWorkflowQueryLinks({ ...request, root }),
        );
      }
      if (request.op === "query.status") {
        return checkedWorkflowResultFor(
          request,
          await executeWorkflowQueryStatus({ ...request, root }),
        );
      }
      if (request.op === "write.link") {
        return checkedWorkflowResultFor(
          request,
          await executeWorkflowLinkRequest(request, root),
        );
      }
      if (request.op !== "check") {
        const inputError = validateWorkflowQueryRequest(request);
        if (inputError) {
          return checkedWorkflowResultFor(request, {
            ...envelope,
            op: request.op,
            ...requestIdFields(request.requestId),
            ok: false,
            error: { code: "INVALID_REQUEST", message: inputError },
          });
        }
        try {
          const query = await executeWorkflowQuery({ ...request, root });
          if (query.kind === "invalid") {
            return checkedWorkflowResultFor(request, {
              ...envelope,
              op: request.op,
              ...requestIdFields(request.requestId),
              ok: false,
              data: { diagnostics: query.diagnostics },
            });
          }
          if (query.kind === "not-found") {
            return checkedWorkflowResultFor(request, {
              ...envelope,
              op: request.op,
              ...requestIdFields(request.requestId),
              ok: false,
              error: { code: "QUERY_NOT_FOUND", message: query.message },
            });
          }
          if (query.kind === "failure") {
            return checkedWorkflowResultFor(request, {
              ...envelope,
              op: request.op,
              ...requestIdFields(request.requestId),
              ok: false,
              error: { code: "QUERY_FAILED", message: query.message },
            });
          }
          return checkedWorkflowResultFor(request, {
            ...envelope,
            op: request.op,
            ...requestIdFields(request.requestId),
            ok: true,
            data: query.data,
          });
        } catch (error) {
          return checkedWorkflowResultFor(request, {
            ...envelope,
            op: request.op,
            ...requestIdFields(request.requestId),
            ok: false,
            error: { code: "QUERY_FAILED", message: errorMessage(error) },
          });
        }
      }

      try {
        const checked = await checkRepositoryWithDiscovery(root);
        const warnings = readCheckedRepositoryLinks(checked)?.warnings ?? [];
        const data = {
          diagnostics: checked.result.diagnostics,
          ...(warnings.length === 0 ? {} : { warnings }),
        };
        return checkedWorkflowResultFor(
          request,
          checked.result.ok
            ? {
                ...envelope,
                ...requestIdFields(request.requestId),
                ok: true,
                data,
              }
            : {
                ...envelope,
                ...requestIdFields(request.requestId),
                ok: false,
                data,
              },
        );
      } catch (error) {
        return checkedWorkflowResultFor(request, {
          ...envelope,
          ...requestIdFields(request.requestId),
          ok: false,
          error: {
            code: "CHECK_FAILED",
            message: errorMessage(error),
          },
        });
      }
    },
  };
}

export const workflowApplicationService = createWorkflowApplicationService();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface RequestMetadata {
  readonly op: string;
  readonly root: string;
  readonly requestId?: string;
}

function requestMetadata(value: unknown): RequestMetadata {
  const record = isRecord(value) ? value : {};
  const root =
    typeof record.root === "string" ? resolve(record.root) : resolve();
  return {
    op: typeof record.op === "string" ? record.op : "check",
    root,
    ...(typeof record.requestId === "string"
      ? { requestId: record.requestId }
      : {}),
  };
}

function protocolFailure(
  code:
    | "INVALID_JSON"
    | "INVALID_REQUEST"
    | "UNSUPPORTED_VERSION"
    | "UNSUPPORTED_OPERATION",
  message: string,
  value?: unknown,
): WorkflowResult {
  const metadata = requestMetadata(value);
  return checkedWorkflowResult({
    version: 1,
    ...metadata,
    ok: false,
    error: { code, message },
  });
}

function protocolFailureExitCode(result: WorkflowResult): number {
  return "error" in result && result.error.code !== "CHECK_FAILED" ? 2 : 1;
}

export interface WorkflowJsonOutcome {
  readonly response: WorkflowResult;
  readonly exitCode: number;
}

/** Decode an explicit stdin JSON request, then pass admitted requests to the service. */
export async function runWorkflowJsonProtocol(
  input: string,
  service: WorkflowApplicationService = workflowApplicationService,
): Promise<WorkflowJsonOutcome> {
  let value: unknown;
  try {
    value = JSON.parse(input) as unknown;
  } catch {
    const response = protocolFailure(
      "INVALID_JSON",
      "Input must contain one JSON request.",
    );
    return { response, exitCode: protocolFailureExitCode(response) };
  }

  if (!isRecord(value) || typeof value.version !== "number") {
    const response = protocolFailure(
      "INVALID_REQUEST",
      "Request must include a numeric version.",
      value,
    );
    return { response, exitCode: protocolFailureExitCode(response) };
  }

  if (value.version !== 1) {
    const response = protocolFailure(
      "UNSUPPORTED_VERSION",
      `Protocol version ${value.version} is not supported.`,
      value,
    );
    return { response, exitCode: protocolFailureExitCode(response) };
  }

  if (typeof value.op !== "string") {
    const response = protocolFailure(
      "INVALID_REQUEST",
      "Request must include an operation name.",
      value,
    );
    return { response, exitCode: protocolFailureExitCode(response) };
  }

  if (
    value.op !== "check" &&
    value.op !== "query.batch" &&
    value.op !== "query.list" &&
    value.op !== "query.show" &&
    value.op !== "query.next" &&
    value.op !== "query.references" &&
    value.op !== "query.links" &&
    value.op !== "query.status" &&
    value.op !== "repair.format" &&
    value.op !== "repair.index" &&
    value.op !== "repair.cleanup" &&
    value.op !== "repair.migrate.spec-refs" &&
    value.op !== "data.export" &&
    value.op !== "data.import" &&
    value.op !== "write.create.plan" &&
    value.op !== "write.create.epic" &&
    value.op !== "write.create.phase" &&
    value.op !== "write.create.task" &&
    value.op !== "write.create.spec" &&
    value.op !== "write.edit.plan" &&
    value.op !== "write.edit.epic" &&
    value.op !== "write.edit.phase" &&
    value.op !== "write.edit.task" &&
    value.op !== "write.edit.spec" &&
    value.op !== "write.link"
  ) {
    const response = protocolFailure(
      "UNSUPPORTED_OPERATION",
      `Operation ${value.op} is not available in this release stage.`,
      value,
    );
    return { response, exitCode: protocolFailureExitCode(response) };
  }

  const decoded = Schema.decodeUnknownResult(WorkflowRequestSchema)(value);
  if (Result.isFailure(decoded)) {
    const response = protocolFailure(
      "INVALID_REQUEST",
      value.op === "check"
        ? "Request does not match the check operation schema."
        : `Request does not match the ${value.op} operation schema.`,
      value,
    );
    return { response, exitCode: protocolFailureExitCode(response) };
  }

  if (
    decoded.success.op === "query.list" ||
    decoded.success.op === "query.show" ||
    decoded.success.op === "query.next" ||
    decoded.success.op === "query.references"
  ) {
    const inputError = validateWorkflowQueryRequest(decoded.success);
    if (inputError) {
      const response = protocolFailure("INVALID_REQUEST", inputError, value);
      return { response, exitCode: protocolFailureExitCode(response) };
    }
  }

  try {
    const response = checkedWorkflowResult(
      await service.execute(decoded.success),
    );
    return {
      response,
      exitCode: response.ok ? 0 : 1,
    };
  } catch (error) {
    const metadata = requestMetadata(decoded.success);
    const code =
      decoded.success.op === "check"
        ? "CHECK_FAILED"
        : decoded.success.op.startsWith("query.")
          ? "QUERY_FAILED"
          : decoded.success.op.startsWith("data.")
            ? "DATA_FAILED"
            : decoded.success.op.startsWith("write.")
              ? "WRITE_FAILED"
              : "REPAIR_FAILED";
    const response = checkedWorkflowResult({
      version: 1,
      ...metadata,
      ok: false,
      error: { code, message: errorMessage(error) },
    });
    return { response, exitCode: 1 };
  }
}

/** Encode through the result schema before writing a protocol response. */
export function encodeWorkflowResult(result: WorkflowResult): string {
  return JSON.stringify(Schema.encodeUnknownSync(WorkflowResultSchema)(result));
}

/** Encode and decode a result to apply the Effect Schema contract at a boundary. */
export function validateWorkflowResult(value: unknown): WorkflowResult {
  const encoded = Schema.encodeUnknownSync(WorkflowResultSchema)(value);
  return Schema.decodeUnknownSync(WorkflowResultSchema)(encoded);
}
