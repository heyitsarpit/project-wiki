import { isDeepStrictEqual } from "node:util";
import { foldProseNewlines, isItemBlockerAddress } from "./workflow-artifacts.js";
import { type TaskStatus } from "./workflow-schema.js";

import {
  analyzeWorkflowDocumentArtifact,
  type WorkflowArtifactCodecAnalysis,
} from "./workflow-codec-analysis.js";
import { applySourceEdits, type SourceEdit } from "./source-edits.js";
import type {
  PhaseTasksModel,
  TaskModel,
  WorkflowArtifactSourceField,
} from "./workflow-artifacts.js";
import type { WorkflowArtifactModel } from "./workflow-codec-analysis.js";

export interface WorkflowEditDiagnostic {
  readonly code: string;
  readonly filePath: string;
  readonly line: number;
  readonly message: string;
  readonly start?: number;
  readonly end?: number;
  /** The edited field the diagnostic is about, when the edit knows it. */
  readonly field?: string;
}

export type WorkflowEditProposal =
  | {
      readonly ok: true;
      readonly kind: "phase-title" | "task";
      readonly path: string;
      readonly expected: string;
      readonly content: string;
      readonly edits: readonly SourceEdit[];
      readonly model: PhaseTasksModel;
    }
  | {
      readonly ok: false;
      readonly path: string;
      readonly diagnostics: readonly WorkflowEditDiagnostic[];
      readonly edits: readonly [];
    };

export interface TaskEditComment {
  readonly timestamp: string;
  readonly text: string;
}

export interface TaskEditPatch {
  readonly title?: string;
  readonly status?: TaskStatus;
  readonly priority?: TaskModel["priority"];
  readonly assignee?: string | null;
  readonly labels?: readonly string[];
  readonly parent?: readonly string[];
  readonly blockedBy?: readonly string[];
  readonly derivesFrom?: readonly string[];
  readonly satisfies?: readonly string[];
  readonly deferUntil?: string | null;
  readonly description?: string | null;
  readonly acceptance?: string | null;
  readonly comment?: TaskEditComment;
  readonly deletedAt?: string | null;
  readonly deletionReason?: string | null;
  readonly cleanupWhenUnreferenced?: boolean | null;
}

interface FieldUpdate {
  readonly name: string;
  readonly value: string | null;
  readonly block?: boolean;
}

function isPhaseTasksModel(
  model: WorkflowArtifactModel,
): model is PhaseTasksModel {
  return "tasks" in model && "epicId" in model && "filePath" in model;
}

function analysisPath(analysis: WorkflowArtifactCodecAnalysis): string {
  return analysis.path;
}

function refusal(
  path: string,
  diagnostics: readonly WorkflowEditDiagnostic[],
): WorkflowEditProposal {
  return { ok: false, path, diagnostics, edits: [] };
}

function withoutSourceLines(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutSourceLines);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== "line")
      .map(([key, nested]) => [key, withoutSourceLines(nested)]),
  );
}

function normalizedBlockText(value: string): string {
  return foldProseNewlines(value.replace(/\r\n?/g, "\n").replace(/\n+$/, ""));
}

function singleLineFailure(
  path: string,
  line: number,
  patch: TaskEditPatch,
): WorkflowEditProposal | undefined {
  const values: readonly (readonly [string, string | null | undefined])[] = [
    ["title", patch.title],
    ["status", patch.status],
    ["priority", patch.priority],
    ["assignee", patch.assignee],
    ["defer_until", patch.deferUntil],
    ["deleted_at", patch.deletedAt],
    ["comment timestamp", patch.comment?.timestamp],
    ...(patch.labels ?? []).map(
      (label, index) => [`labels[${index}]`, label] as const,
    ),
  ];
  for (const [field, value] of values) {
    if (typeof value === "string" && /[\r\n]/.test(value)) {
      return refusal(path, [
        {
          code: "EDIT_SINGLE_LINE_FIELD",
          filePath: path,
          line,
          message: `Task edit field ${field} must be a single line.`,
          field: field.replace(/\[\d+\]$| timestamp$/, ""),
        },
      ]);
    }
  }
  return undefined;
}

const relationshipKeys = [
  ["parent", "parent"],
  ["blockedBy", "blockedBy"],
  ["derivesFrom", "derivesFrom"],
  ["satisfies", "satisfies"],
] as const;

function relationshipUpdate(
  name: string,
  values: readonly string[] | undefined,
): FieldUpdate | undefined {
  if (values === undefined) return undefined;
  return { name, value: values.length ? `[${values.join(", ")}]` : null };
}

function expectedTaskAfterPatch(
  task: TaskModel,
  patch: TaskEditPatch,
  edited: TaskModel | undefined,
): TaskModel {
  const expected: Record<string, unknown> = { ...task };
  for (const [patchKey, modelKey] of relationshipKeys) {
    const all = patch[patchKey];
    if (all === undefined) continue;
    const items =
      patchKey === "blockedBy" ? all.filter(isItemBlockerAddress) : [];
    const written =
      patchKey === "blockedBy"
        ? all.filter((value) => !isItemBlockerAddress(value))
        : all;
    if (patchKey === "blockedBy") {
      const parsedItems = edited?.blockedByItems ?? [];
      if (items.length === 0) delete expected.blockedByItems;
      else
        expected.blockedByItems = isDeepStrictEqual(
          parsedItems.map(({ address }) => address),
          items,
        )
          ? parsedItems
          : items.map((address) => ({ address, line: 0 }));
    }
    const parsed = edited?.[modelKey] ?? [];
    expected[modelKey] = isDeepStrictEqual(
      parsed.map(({ value }) => value),
      [...written],
    )
      ? parsed
      : written;
  }
  const setOptional = (
    key: string,
    value: unknown,
    normalize: (value: string) => string = (value) => value,
  ) => {
    if (value === undefined) return;
    if (value === null) {
      delete expected[key];
      return;
    }
    expected[key] = typeof value === "string" ? normalize(value) : value;
  };

  setOptional("title", patch.title);
  setOptional("status", patch.status);
  setOptional("priority", patch.priority);
  setOptional("assignee", patch.assignee);
  setOptional("labels", patch.labels);
  setOptional("deferUntil", patch.deferUntil);
  setOptional("description", patch.description, normalizedBlockText);
  setOptional("acceptance", patch.acceptance, normalizedBlockText);
  setOptional("deletedAt", patch.deletedAt);
  setOptional("deletionReason", patch.deletionReason, normalizedBlockText);
  setOptional("cleanupWhenUnreferenced", patch.cleanupWhenUnreferenced);
  if (patch.comment) {
    expected.comments = [
      ...task.comments,
      {
        timestamp: patch.comment.timestamp,
        text: normalizedBlockText(patch.comment.text),
      },
    ];
  }
  return expected as unknown as TaskModel;
}

function codecDiagnostics(
  analysis: WorkflowArtifactCodecAnalysis,
): readonly WorkflowEditDiagnostic[] {
  return analysis.diagnostics.map(
    ({ code, filePath, line, message, start, end }) => ({
      code,
      filePath: filePath ?? analysis.path,
      line,
      message,
      ...(start === undefined ? {} : { start }),
      ...(end === undefined ? {} : { end }),
    }),
  );
}

function admittedPhase(analysis: WorkflowArtifactCodecAnalysis):
  | {
      readonly ok: true;
      readonly model: PhaseTasksModel;
      readonly path: string;
    }
  | { readonly ok: false; readonly proposal: WorkflowEditProposal } {
  const path = analysisPath(analysis);
  const diagnostics = codecDiagnostics(analysis);
  if (diagnostics.length)
    return { ok: false, proposal: refusal(path, diagnostics) };
  if (
    analysis.artifactKind !== "phase-tasks" ||
    !isPhaseTasksModel(analysis.model)
  ) {
    return {
      ok: false,
      proposal: refusal(path, [
        {
          code: "EDIT_ARTIFACT_KIND",
          filePath: path,
          line: 1,
          message: "This edit requires an admitted phase-task artifact.",
        },
      ]),
    };
  }
  if (!analysis.sourceFields) {
    return {
      ok: false,
      proposal: refusal(path, [
        {
          code: "EDIT_SOURCE_MAP",
          filePath: path,
          line: analysis.model.line,
          message: "The admitted artifact analysis has no field source map.",
        },
      ]),
    };
  }
  return { ok: true, model: analysis.model, path };
}

function candidateProposal(
  analysis: WorkflowArtifactCodecAnalysis,
  kind: "phase-title" | "task",
  model: PhaseTasksModel,
  edits: readonly SourceEdit[],
): WorkflowEditProposal {
  const path = model.filePath;
  const expected = analysis.layout.source;
  let content: string;
  try {
    content = applySourceEdits(expected, edits);
  } catch (error) {
    return refusal(path, [
      {
        code: "EDIT_SOURCE_SPAN",
        filePath: path,
        line: 1,
        message: error instanceof Error ? error.message : String(error),
      },
    ]);
  }
  const candidate = analyzeWorkflowDocumentArtifact(path, content);
  const diagnostics = codecDiagnostics(candidate);
  if (
    diagnostics.length ||
    candidate.artifactKind !== "phase-tasks" ||
    !isPhaseTasksModel(candidate.model)
  ) {
    return refusal(
      path,
      diagnostics.length
        ? diagnostics
        : [
            {
              code: "EDIT_PROPOSAL_KIND",
              filePath: path,
              line: 1,
              message:
                "The proposed source no longer decodes as a phase-task artifact.",
            },
          ],
    );
  }
  return {
    ok: true,
    kind,
    path,
    expected,
    content,
    edits,
    model: candidate.model,
  };
}

function fieldLine(
  analysis: WorkflowArtifactCodecAnalysis,
  field: WorkflowArtifactSourceField,
) {
  return analysis.layout.lines.find(({ number }) => number === field.line);
}

function lineEnding(source: string): string {
  return source.includes("\r\n") ? "\r\n" : "\n";
}

function replacementForField(
  source: string,
  analysis: WorkflowArtifactCodecAnalysis,
  field: WorkflowArtifactSourceField,
  update: FieldUpdate,
  eol: string,
): SourceEdit | undefined {
  if (update.value === null) {
    return {
      start: field.span.start,
      end: field.span.end,
      replacement: "",
    };
  }
  const line = fieldLine(analysis, field);
  if (!line) return undefined;
  const indentation = source.slice(line.span.start, line.contentSpan.start);
  if (update.block) {
    const normalized = normalizedBlockText(update.value);
    const body = normalized
      ? normalized
          .split("\n")
          .map((part) => (part ? `${indentation}    ${part}` : ""))
          .join(eol)
      : "";
    return {
      start: field.span.start,
      end: field.span.end,
      replacement: `${indentation}${update.name}${body ? `${eol}${body}` : ""}`,
    };
  }
  const sourceKey = line.content.trim().split(/\s+/, 1)[0];
  if (sourceKey !== update.name) {
    return {
      start: line.span.start,
      end: line.span.end,
      replacement: `${indentation}${update.name} ${update.value}`,
    };
  }
  if (!field.valueSpan) return undefined;
  return {
    start: field.valueSpan.start,
    end: field.valueSpan.end,
    replacement: update.value,
  };
}

function insertionPoint(
  analysis: WorkflowArtifactCodecAnalysis,
  model: PhaseTasksModel,
  taskId: string,
): number | undefined {
  const task = model.tasks.find(({ id }) => id === taskId);
  if (!task) return undefined;
  const nextTaskLine = model.tasks
    .filter(({ line }) => line > task.line)
    .reduce<number | undefined>(
      (nearest, candidate) =>
        nearest === undefined || candidate.line < nearest
          ? candidate.line
          : nearest,
      undefined,
    );
  const taskLines = analysis.layout.lines.filter(
    ({ number, content }) =>
      number >= task.line &&
      (nextTaskLine === undefined || number < nextTaskLine) &&
      content.trim().length > 0,
  );
  return taskLines.at(-1)?.span.end;
}

function scalarUpdate(
  name: string,
  value: string | null | undefined,
): FieldUpdate | undefined {
  return value === undefined ? undefined : { name, value };
}

function blockUpdate(
  name: string,
  value: string | null | undefined,
): FieldUpdate | undefined {
  return value === undefined ? undefined : { name, value, block: true };
}

/** Propose a title-only source edit for one phase without reserializing its task records. */
export function proposePhaseTitleEdit(
  analysis: WorkflowArtifactCodecAnalysis,
  phaseId: string,
  title: string,
): WorkflowEditProposal {
  const admitted = admittedPhase(analysis);
  if (!admitted.ok) return admitted.proposal;
  const { model, path } = admitted;
  if (model.id !== phaseId) {
    return refusal(path, [
      {
        code: "EDIT_PHASE_NOT_FOUND",
        filePath: path,
        line: model.line,
        message: `Phase ${phaseId} does not match artifact phase ${model.id}.`,
      },
    ]);
  }
  const field = analysis.sourceFields!.find(
    ({ owner, ownerId, name }) =>
      owner === "phase" && ownerId === phaseId && name === "title",
  );
  const line = field && fieldLine(analysis, field);
  if (!field || !line) {
    return refusal(path, [
      {
        code: "EDIT_SOURCE_SPAN",
        filePath: path,
        line: model.line,
        message: `Cannot locate the title source span for phase ${phaseId}.`,
      },
    ]);
  }
  if (!field.valueSpan) {
    return refusal(path, [
      {
        code: "EDIT_SOURCE_SPAN",
        filePath: path,
        line: field.line,
        message: `Cannot locate the title value span for phase ${phaseId}.`,
      },
    ]);
  }
  const edit: SourceEdit = {
    start: field.valueSpan.start,
    end: field.valueSpan.end,
    replacement: title,
  };
  return candidateProposal(analysis, "phase-title", model, [edit]);
}

/** Fields a phase edit can change: its title and description, and one appended comment. */
export interface PhaseEditFields {
  readonly title?: string;
  readonly description?: string;
  readonly comment?: { readonly timestamp: string; readonly text: string };
}

function indentedBlock(
  heading: string,
  text: string,
  eol: string,
): readonly string[] {
  const body = text.replace(/\r\n?/g, "\n").split("\n");
  while (body.at(-1) === "") body.pop();
  return [heading, ...body.map((line) => (line ? `    ${line}` : ""))].map(
    (line, index, all) => (index === all.length - 1 ? line : `${line}${eol}`),
  );
}

/**
 * Propose a phase edit: replace the title or description, or append one comment.
 *
 * When to use: `wk edit @phase.EPIC.Pn` with `title`, `description` or
 * `comment` fields. Task records are left byte for byte.
 *
 * Details: a missing description is inserted after the title and existing
 * comments come after it; a comment is inserted after the last comment, before
 * `tasks`. A refusal always contains an empty edit list.
 */
export function proposePhaseEdit(
  analysis: WorkflowArtifactCodecAnalysis,
  phaseId: string,
  fields: PhaseEditFields,
): WorkflowEditProposal {
  if (
    fields.title !== undefined &&
    fields.description === undefined &&
    fields.comment === undefined
  )
    return proposePhaseTitleEdit(analysis, phaseId, fields.title);
  const admitted = admittedPhase(analysis);
  if (!admitted.ok) return admitted.proposal;
  const { model, path } = admitted;
  const sourceFields = (analysis.sourceFields ?? []).filter(
    ({ owner, ownerId }) => owner === "phase" && ownerId === phaseId,
  );
  const named = (name: string) =>
    sourceFields.filter((field) => field.name === name);
  const titleField = named("title")[0];
  const tasksField = named("tasks")[0];
  if (model.id !== phaseId || !titleField || !tasksField) {
    return refusal(path, [
      {
        code: "EDIT_SOURCE_SPAN",
        filePath: path,
        line: model.line,
        message: `Cannot locate the root fields of phase ${phaseId}.`,
      },
    ]);
  }
  const source = analysis.layout.source;
  const eol = lineEnding(source);
  const edits: SourceEdit[] = [];
  if (fields.title !== undefined && titleField.valueSpan)
    edits.push({
      start: titleField.valueSpan.start,
      end: titleField.valueSpan.end,
      replacement: fields.title,
    });
  const inserts = new Map<number, string>();
  const insertBefore = (field: WorkflowArtifactSourceField, text: string) => {
    const start = fieldLine(analysis, field)!.span.start;
    inserts.set(start, `${inserts.get(start) ?? ""}${text}${eol}`);
  };
  if (fields.description !== undefined) {
    const existing = named("description")[0];
    const block = indentedBlock("description", fields.description, eol).join(
      "",
    );
    if (existing)
      edits.push({
        start: existing.span.start,
        end: existing.span.end,
        replacement: block,
      });
    else insertBefore(named("comment")[0] ?? tasksField, block);
  }
  if (fields.comment !== undefined)
    insertBefore(
      tasksField,
      indentedBlock(
        `comment ${fields.comment.timestamp}`,
        fields.comment.text,
        eol,
      ).join(""),
    );
  for (const [start, replacement] of inserts)
    edits.push({ start, end: start, replacement });
  return candidateProposal(analysis, "phase-title", model, edits);
}

/** Propose field-level task source edits; a refusal always contains an empty edit list. */
export function proposeTaskEdit(
  analysis: WorkflowArtifactCodecAnalysis,
  taskId: string,
  patch: TaskEditPatch,
): WorkflowEditProposal {
  const admitted = admittedPhase(analysis);
  if (!admitted.ok) return admitted.proposal;
  const { model, path } = admitted;
  const task = model.tasks.find(({ id }) => id === taskId);
  if (!task) {
    return refusal(path, [
      {
        code: "EDIT_TASK_NOT_FOUND",
        filePath: path,
        line: model.line,
        message: `Task ${taskId} does not exist in phase ${model.id}.`,
      },
    ]);
  }
  const singleLineRefusal = singleLineFailure(path, task.line, patch);
  if (singleLineRefusal) return singleLineRefusal;

  const updates: FieldUpdate[] = [
    scalarUpdate("title", patch.title),
    scalarUpdate("status", patch.status),
    scalarUpdate("priority", patch.priority),
    scalarUpdate("assignee", patch.assignee),
    patch.labels === undefined
      ? undefined
      : { name: "labels", value: `[${patch.labels.join(", ")}]` },
    relationshipUpdate("parent", patch.parent),
    relationshipUpdate("blocked_by", patch.blockedBy),
    relationshipUpdate("derives_from", patch.derivesFrom),
    relationshipUpdate("satisfies", patch.satisfies),
    scalarUpdate("defer_until", patch.deferUntil),
    blockUpdate("description", patch.description),
    blockUpdate("acceptance", patch.acceptance),
    scalarUpdate("deleted_at", patch.deletedAt),
    blockUpdate("deletion_reason", patch.deletionReason),
    scalarUpdate(
      "cleanup_when_unreferenced",
      patch.cleanupWhenUnreferenced === undefined
        ? undefined
        : patch.cleanupWhenUnreferenced === null
          ? null
          : String(patch.cleanupWhenUnreferenced),
    ),
  ].filter((update): update is FieldUpdate => update !== undefined);
  const taskFields = analysis.sourceFields!.filter(
    ({ owner, ownerId }) => owner === "task" && ownerId === taskId,
  );
  const fieldIndentation =
    taskFields[0] && fieldLine(analysis, taskFields[0])?.indentation;
  const edits: SourceEdit[] = [];
  const additions: string[] = [];
  const eol = lineEnding(analysis.layout.source);

  for (const update of updates) {
    const existing = taskFields.filter(({ name }) => name === update.name);
    if (update.value === null) {
      for (const field of existing) {
        const edit = replacementForField(
          analysis.layout.source,
          analysis,
          field,
          update,
          eol,
        );
        if (!edit) {
          return refusal(path, [
            {
              code: "EDIT_SOURCE_SPAN",
              filePath: path,
              line: field.line,
              message: `Cannot locate source line for task field ${update.name}.`,
            },
          ]);
        }
        edits.push(edit);
      }
      continue;
    }

    if (existing.length) {
      const field = existing[0]!;
      const edit = replacementForField(
        analysis.layout.source,
        analysis,
        field,
        update,
        eol,
      );
      if (!edit) {
        return refusal(path, [
          {
            code: "EDIT_SOURCE_SPAN",
            filePath: path,
            line: field.line,
            message: `Cannot locate source line for task field ${update.name}.`,
          },
        ]);
      }
      edits.push(edit);
      continue;
    }

    const taskHeading = analysis.layout.lines.find(
      ({ number }) => number === task.line,
    );
    if (!taskHeading) {
      return refusal(path, [
        {
          code: "EDIT_SOURCE_SPAN",
          filePath: path,
          line: task.line,
          message: `Cannot locate task heading ${taskId}.`,
        },
      ]);
    }
    const indentation = fieldIndentation ?? `${taskHeading.indentation}    `;
    if (update.block) {
      const normalized = normalizedBlockText(update.value);
      additions.push(
        `${indentation}${update.name}`,
        ...(normalized
          ? normalized
              .split("\n")
              .map((part) => (part ? `${indentation}    ${part}` : ""))
          : []),
      );
    } else {
      additions.push(`${indentation}${update.name} ${update.value}`);
    }
  }

  if (patch.comment) {
    const normalized = normalizedBlockText(patch.comment.text);
    const taskHeading = analysis.layout.lines.find(
      ({ number }) => number === task.line,
    );
    if (!taskHeading) {
      return refusal(path, [
        {
          code: "EDIT_SOURCE_SPAN",
          filePath: path,
          line: task.line,
          message: `Cannot locate task heading ${taskId}.`,
        },
      ]);
    }
    const indentation = fieldIndentation ?? `${taskHeading.indentation}    `;
    additions.push(
      `${indentation}comment ${patch.comment.timestamp}`,
      ...(normalized
        ? normalized
            .split("\n")
            .map((part) => (part ? `${indentation}    ${part}` : ""))
        : []),
    );
  }

  if (additions.length) {
    const point = insertionPoint(analysis, model, taskId);
    if (point === undefined) {
      return refusal(path, [
        {
          code: "EDIT_SOURCE_SPAN",
          filePath: path,
          line: task.line,
          message: `Cannot locate the end of task ${taskId}.`,
        },
      ]);
    }
    edits.push({
      start: point,
      end: point,
      replacement: `${eol}${additions.join(eol)}`,
    });
  }

  const proposal = candidateProposal(analysis, "task", model, edits);
  if (!proposal.ok) return proposal;

  const expectedModel: PhaseTasksModel = {
    ...model,
    tasks: model.tasks.map((candidate) =>
      candidate.id === taskId
        ? expectedTaskAfterPatch(
            candidate,
            patch,
            proposal.model.tasks.find(({ id }) => id === taskId),
          )
        : candidate,
    ),
  };
  if (
    !isDeepStrictEqual(
      withoutSourceLines(proposal.model),
      withoutSourceLines(expectedModel),
    )
  ) {
    return refusal(path, [
      {
        code: "EDIT_UNEXPECTED_MODEL_CHANGE",
        filePath: path,
        line: task.line,
        message: `The proposed edit changes task fields beyond the patch for ${taskId}.`,
      },
    ]);
  }
  return proposal;
}
