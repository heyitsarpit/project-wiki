import { Schema } from "effect";

/** Why a Task is or is not ready, as queries report it. */
export const TaskReadinessSchema = Schema.Struct({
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

/** The fields of a Task as queries report it (`show`, `list`, `brief`). */
export const WorkflowTaskProjectionFields = {
  id: Schema.String,
  epicId: Schema.String,
  phaseId: Schema.String,
  filePath: Schema.String,
  title: Schema.String,
  status: Schema.String,
  supersededBy: Schema.optionalKey(Schema.String),
  supersedes: Schema.optionalKey(Schema.Array(Schema.String)),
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

/** A Task as queries report it. */
export const WorkflowTaskProjectionSchema = Schema.Struct(
  WorkflowTaskProjectionFields,
);

/** A phase card as queries report it. */
export const WorkflowPhaseProjectionSchema = Schema.Struct({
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
