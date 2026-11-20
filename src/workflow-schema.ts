import { Result, Schema, SchemaIssue } from "effect";

/**
 * The statuses a Task can have, in lifecycle order.
 *
 * When to use: to decode or list Task statuses; the one source for the set.
 */
export const TaskStatusSchema = Schema.Literals([
  "draft",
  "open",
  "in_progress",
  "review",
  "done",
  "superseded",
  "tombstone",
]);
export type TaskStatus = typeof TaskStatusSchema.Type;

/** Task priorities from lowest to highest. */
export const TaskPrioritySchema = Schema.Literals([
  "low",
  "medium",
  "high",
  "max",
]);

export const WorkflowPlanReferenceSchema = Schema.Struct({
  kind: Schema.Literal("plan"),
  planId: Schema.String,
  objectId: Schema.optionalKey(Schema.String),
  value: Schema.String,
  line: Schema.Number,
});
export type WorkflowPlanReference = typeof WorkflowPlanReferenceSchema.Type;

export const WorkflowTaskReferenceSchema = Schema.Struct({
  kind: Schema.Literal("task"),
  epicId: Schema.String,
  taskId: Schema.String,
  value: Schema.String,
  line: Schema.Number,
});
export type WorkflowTaskReference = typeof WorkflowTaskReferenceSchema.Type;

export const WorkflowReferenceSchema = Schema.Union([
  WorkflowPlanReferenceSchema,
  WorkflowTaskReferenceSchema,
]).pipe(Schema.toTaggedUnion("kind"));
export type WorkflowReference = typeof WorkflowReferenceSchema.Type;

export const PlanObjectSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  description: Schema.optionalKey(Schema.String),
  line: Schema.Number,
});
export type PlanObject = typeof PlanObjectSchema.Type;

/** The record a Plan, Task or Spec was replaced by: `superseded_by @<address>`. */
export const SupersededBySchema = Schema.Struct({
  value: Schema.String,
  line: Schema.Number,
});
export type SupersededBy = typeof SupersededBySchema.Type;

export const PlanModelSchema = Schema.Struct({
  kind: Schema.Literal("plan"),
  id: Schema.String,
  line: Schema.Number,
  filePath: Schema.String,
  title: Schema.String,
  status: Schema.optionalKey(Schema.String),
  supersededBy: Schema.optionalKey(SupersededBySchema),
  goal: Schema.String,
  verification: Schema.Array(PlanObjectSchema),
  outcomes: Schema.Array(PlanObjectSchema),
  decisions: Schema.Array(PlanObjectSchema),
  constraints: Schema.Array(PlanObjectSchema),
  questions: Schema.Array(PlanObjectSchema),
});
export type PlanModel = typeof PlanModelSchema.Type;

export const EpicNoteSchema = Schema.Struct({
  timestamp: Schema.String,
  text: Schema.String,
  line: Schema.Number,
});
export type EpicNote = typeof EpicNoteSchema.Type;

export const EpicModelSchema = Schema.Struct({
  kind: Schema.Literal("epic"),
  id: Schema.String,
  line: Schema.Number,
  filePath: Schema.String,
  title: Schema.String,
  status: Schema.String,
  description: Schema.optionalKey(Schema.String),
  blockedBy: Schema.Array(WorkflowTaskReferenceSchema),
  derivesFrom: Schema.Array(WorkflowPlanReferenceSchema),
  skill: Schema.optionalKey(Schema.String),
  run: Schema.optionalKey(Schema.String),
  instructions: Schema.optionalKey(Schema.String),
  cadence: Schema.optionalKey(Schema.String),
  stops: Schema.optionalKey(Schema.String),
  notes: Schema.optionalKey(Schema.Array(EpicNoteSchema)),
});
export type EpicModel = typeof EpicModelSchema.Type;

/**
 * An Epic's log: `RECORDS_DIR/tasks/<ID>/log.task`, headed `log <ID>`, holding
 * only the Epic's notes. Its notes are the Epic's notes; the Epic file then
 * holds none.
 */
export const EpicLogModelSchema = Schema.Struct({
  kind: Schema.Literal("epic-log"),
  epicId: Schema.String,
  line: Schema.Number,
  filePath: Schema.String,
  notes: Schema.Array(EpicNoteSchema),
});
export type EpicLogModel = typeof EpicLogModelSchema.Type;

export const TaskCommentSchema = Schema.Struct({
  timestamp: Schema.String,
  text: Schema.String,
  line: Schema.Number,
});
export type TaskComment = typeof TaskCommentSchema.Type;

/** A Markdown item a Task waits on: `@<kind>.<name>#<slug>` written in `blocked_by`. */
export const WorkflowItemBlockerSchema = Schema.Struct({
  address: Schema.String,
  line: Schema.Number,
});
export type WorkflowItemBlocker = typeof WorkflowItemBlockerSchema.Type;

export const TaskModelSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  status: Schema.String,
  priority: Schema.Literals(["low", "medium", "high", "max"]),
  supersededBy: Schema.optionalKey(SupersededBySchema),
  parent: Schema.Array(WorkflowTaskReferenceSchema),
  blockedBy: Schema.Array(WorkflowTaskReferenceSchema),
  /** Markdown items the Task waits on; ready only once each is answered, decided, accepted, rejected or dropped. */
  blockedByItems: Schema.optionalKey(Schema.Array(WorkflowItemBlockerSchema)),
  derivesFrom: Schema.Array(WorkflowPlanReferenceSchema),
  satisfies: Schema.Array(WorkflowPlanReferenceSchema),
  workType: Schema.optionalKey(Schema.String),
  assignee: Schema.optionalKey(Schema.String),
  labels: Schema.Array(Schema.String),
  deferUntil: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  acceptance: Schema.optionalKey(Schema.String),
  comments: Schema.Array(TaskCommentSchema),
  deletedAt: Schema.optionalKey(Schema.String),
  deletionReason: Schema.optionalKey(Schema.String),
  cleanupWhenUnreferenced: Schema.optionalKey(Schema.Boolean),
  line: Schema.Number,
});
export type TaskModel = typeof TaskModelSchema.Type;

export const PhaseTasksModelSchema = Schema.Struct({
  kind: Schema.Literal("phase-tasks"),
  epicId: Schema.String,
  id: Schema.String,
  line: Schema.Number,
  filePath: Schema.String,
  title: Schema.String,
  description: Schema.optionalKey(Schema.String),
  comments: Schema.optionalKey(Schema.Array(TaskCommentSchema)),
  tasks: Schema.Array(TaskModelSchema),
});
export type PhaseTasksModel = typeof PhaseTasksModelSchema.Type;

export interface WorkflowArtifactSchemaDiagnostic {
  readonly code: "WORKFLOW_MODEL_SCHEMA";
  readonly severity: "error";
  readonly filePath: string;
  readonly line: number;
  readonly message: string;
}

export type WorkflowModelProjectionResult<T> =
  | {
      readonly admitted: true;
      readonly model: T;
      readonly diagnostics: readonly [];
    }
  | {
      readonly admitted: false;
      readonly diagnostics: readonly WorkflowArtifactSchemaDiagnostic[];
    };

export type WorkflowSchemaDecodeObserver = (
  kind: "plan" | "epic" | "phase-tasks",
) => void;

interface FormattedSchemaIssue {
  readonly path: readonly PropertyKey[];
  readonly message: string;
}

function formattedSchemaIssues(
  issue: SchemaIssue.Issue,
  path: readonly PropertyKey[] = [],
): FormattedSchemaIssue[] {
  switch (issue._tag) {
    case "Pointer":
      return formattedSchemaIssues(issue.issue, [...path, ...issue.path]);
    case "Composite":
    case "AnyOf":
      return issue.issues.flatMap((child) =>
        formattedSchemaIssues(child, path),
      );
    case "Filter":
    case "Encoding":
      return formattedSchemaIssues(issue.issue, path);
    default:
      return [{ path, message: SchemaIssue.makeFormatterDefault()(issue) }];
  }
}

function diagnosticLine(
  projection: unknown,
  path: readonly PropertyKey[],
): number {
  if (typeof projection !== "object" || projection === null) return 1;

  let current: unknown = projection;
  let line =
    "line" in projection &&
    typeof projection.line === "number" &&
    Number.isFinite(projection.line)
      ? projection.line
      : 1;
  for (const part of path) {
    if (
      typeof current !== "object" ||
      current === null ||
      !Reflect.has(current, part)
    )
      break;
    current = Reflect.get(current, part);
    if (typeof current !== "object" || current === null) continue;
    const sourceLine = "line" in current ? current.line : undefined;
    const physicalLine = "number" in current ? current.number : undefined;
    if (typeof sourceLine === "number" && Number.isFinite(sourceLine))
      line = sourceLine;
    else if (typeof physicalLine === "number" && Number.isFinite(physicalLine))
      line = physicalLine;
  }
  return line;
}

function displaySchemaPath(path: readonly PropertyKey[]): string {
  return path.reduce<string>(
    (formatted, part) =>
      typeof part === "number"
        ? `${formatted}[${part}]`
        : `${formatted}.${String(part)}`,
    "model",
  );
}

function decodeProjection<T>(
  schema: Schema.Codec<T>,
  projection: unknown,
  filePath: string,
  kind: "plan" | "epic" | "phase-tasks",
  onSchemaDecode?: WorkflowSchemaDecodeObserver,
): WorkflowModelProjectionResult<T> {
  onSchemaDecode?.(kind);
  const decoded = Schema.decodeUnknownResult(schema, { errors: "all" })(
    projection,
  );
  if (Result.isSuccess(decoded)) {
    return { admitted: true, model: decoded.success, diagnostics: [] };
  }
  return {
    admitted: false,
    diagnostics: formattedSchemaIssues(decoded.failure.issue).map(
      ({ path, message }) => ({
        code: "WORKFLOW_MODEL_SCHEMA",
        severity: "error",
        filePath,
        line: diagnosticLine(projection, path),
        message: `${message} at ${displaySchemaPath(path)}.`,
      }),
    ),
  };
}

export function decodeWorkflowModelProjection(
  kind: "plan",
  projection: unknown,
  filePath: string,
  onSchemaDecode?: WorkflowSchemaDecodeObserver,
): WorkflowModelProjectionResult<PlanModel>;
export function decodeWorkflowModelProjection(
  kind: "epic",
  projection: unknown,
  filePath: string,
  onSchemaDecode?: WorkflowSchemaDecodeObserver,
): WorkflowModelProjectionResult<EpicModel>;
export function decodeWorkflowModelProjection(
  kind: "phase-tasks",
  projection: unknown,
  filePath: string,
  onSchemaDecode?: WorkflowSchemaDecodeObserver,
): WorkflowModelProjectionResult<PhaseTasksModel>;
export function decodeWorkflowModelProjection(
  kind: "epic-log",
  projection: unknown,
  filePath: string,
  onSchemaDecode?: WorkflowSchemaDecodeObserver,
): WorkflowModelProjectionResult<EpicLogModel>;
export function decodeWorkflowModelProjection(
  kind: "plan" | "epic" | "phase-tasks" | "epic-log",
  projection: unknown,
  filePath: string,
  onSchemaDecode?: WorkflowSchemaDecodeObserver,
):
  | WorkflowModelProjectionResult<PlanModel>
  | WorkflowModelProjectionResult<EpicModel>
  | WorkflowModelProjectionResult<PhaseTasksModel>
  | WorkflowModelProjectionResult<EpicLogModel> {
  switch (kind) {
    case "epic-log":
      return decodeProjection(
        EpicLogModelSchema,
        projection,
        filePath,
        "epic",
        onSchemaDecode,
      );
    case "plan":
      return decodeProjection(
        PlanModelSchema,
        projection,
        filePath,
        kind,
        onSchemaDecode,
      );
    case "epic":
      return decodeProjection(
        EpicModelSchema,
        projection,
        filePath,
        kind,
        onSchemaDecode,
      );
    case "phase-tasks":
      return decodeProjection(
        PhaseTasksModelSchema,
        projection,
        filePath,
        kind,
        onSchemaDecode,
      );
  }
}
