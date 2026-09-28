import {
  parseLayout,
  type ParsedLayout,
  type SourceLine,
  type SourceSpan,
} from "./parser.js";
import { expandReferenceArraySyntax } from "./spec-references.js";
import { decodeWorkflowModelProjection } from "./workflow-schema.js";
import type {
  EpicModel,
  PhaseTasksModel,
  PlanModel,
  PlanObject,
  TaskComment,
  TaskModel,
  WorkflowPlanReference,
  WorkflowReference,
  WorkflowTaskReference,
  WorkflowSchemaDecodeObserver,
} from "./workflow-schema.js";

export {
  decodeWorkflowModelProjection,
  EpicModelSchema,
  PhaseTasksModelSchema,
  PlanModelSchema,
  PlanObjectSchema,
  TaskCommentSchema,
  TaskModelSchema,
  WorkflowPlanReferenceSchema,
  WorkflowReferenceSchema,
  WorkflowTaskReferenceSchema,
} from "./workflow-schema.js";
export type {
  EpicModel,
  PhaseTasksModel,
  PlanModel,
  PlanObject,
  TaskComment,
  TaskModel,
  WorkflowModelProjectionResult,
  WorkflowPlanReference,
  WorkflowReference,
  WorkflowTaskReference,
  WorkflowSchemaDecodeObserver,
} from "./workflow-schema.js";

export interface WorkflowArtifactDiagnostic {
  readonly code: string;
  readonly severity: "error";
  readonly filePath: string;
  readonly line: number;
  readonly message: string;
  readonly start?: number;
  readonly end?: number;
}

export interface WorkflowArtifactResult<T> {
  readonly model: T;
  readonly diagnostics: readonly WorkflowArtifactDiagnostic[];
}

export interface WorkflowArtifactCodecObserver {
  readonly onLayoutParse?: WorkflowSchemaDecodeObserver;
  readonly onSchemaDecode?: WorkflowSchemaDecodeObserver;
}

export interface WorkflowArtifactAnalysis<T> {
  readonly layout: ParsedLayout;
  readonly model: T;
  readonly diagnostics: readonly WorkflowArtifactDiagnostic[];
  readonly formatted: string | undefined;
  readonly sourceFields?: readonly WorkflowArtifactSourceField[];
}

/** Codec-owned source location captured while projecting a semantic artifact field. */
export interface WorkflowArtifactSourceField {
  readonly owner: "plan" | "epic" | "phase" | "task";
  readonly ownerId: string;
  readonly name: string;
  readonly line: number;
  /** The full field, including an indented block when the field has one. */
  readonly span: SourceSpan;
  readonly valueSpan?: SourceSpan;
}

type PlanSection = "outcomes" | "decisions" | "constraints" | "questions";

const planObjectId = /^(O|D|C|Q)\d+$/;

function diagnostic(
  diagnostics: WorkflowArtifactDiagnostic[],
  filePath: string,
  code: string,
  line: number,
  message: string,
): void {
  diagnostics.push({ code, severity: "error", filePath, line, message });
}

function lineContent(line: { readonly content: string }): string {
  return line.content.trimEnd();
}

function isBlank(line: { readonly content: string }): boolean {
  return line.content.trim().length === 0;
}

function blockText(
  lines: readonly {
    readonly indentation: string;
    readonly content: string;
    readonly number: number;
  }[],
  start: number,
  minimumIndent: number,
): {
  readonly text: string;
  readonly next: number;
  readonly lineNumbers: readonly number[];
} {
  const collected: string[] = [];
  const lineNumbers: number[] = [];
  let index = start;
  while (index < lines.length) {
    const line = lines[index]!;
    if (isBlank(line)) {
      let nextContent = index + 1;
      while (nextContent < lines.length && isBlank(lines[nextContent]!))
        nextContent += 1;
      if (
        nextContent >= lines.length ||
        lines[nextContent]!.indentation.length < minimumIndent
      )
        break;
      collected.push("");
      index += 1;
      continue;
    }
    if (line.indentation.length < minimumIndent) break;
    collected.push(lineContent(line));
    lineNumbers.push(line.number);
    index += 1;
  }
  return { text: collected.join("\n"), next: index, lineNumbers };
}

interface FormatRole {
  readonly indentation: number;
  readonly content: string;
}

interface InternalPlanResult {
  readonly result: WorkflowArtifactResult<PlanModel>;
  readonly formatRoles: ReadonlyMap<number, FormatRole>;
  readonly layout: ParsedLayout;
  readonly sourceFields: readonly WorkflowArtifactSourceField[];
}

function workflowFieldValueSpan(
  line: SourceLine,
  fieldName: string,
): SourceSpan {
  const nameOffset = line.content.indexOf(fieldName);
  const afterName = nameOffset + fieldName.length;
  const separatorLength =
    /^[\t ]+/.exec(line.content.slice(afterName))?.[0].length ?? 0;
  const start = line.contentSpan.start + afterName + separatorLength;
  return { start, end: line.span.end };
}

function parsePlanInternal(
  source: string,
  filePath: string,
  observer?: WorkflowArtifactCodecObserver,
): InternalPlanResult {
  observer?.onLayoutParse?.("plan");
  const layout = parseLayout(source);
  const diagnostics: WorkflowArtifactDiagnostic[] = layout.syntaxIssues.map(
    (issue) => ({
      code: issue.kind === "lexer" ? "SYNTAX_LEXER" : "SYNTAX_PARSER",
      severity: "error",
      filePath,
      line: issue.line,
      message: issue.message,
    }),
  );
  const lines = layout.lines;
  const formatRoles = new Map<number, FormatRole>();
  const sourceFields: WorkflowArtifactSourceField[] = [];
  const expectedPath = /^workflow\/plans\/([A-Za-z][A-Za-z0-9_-]*)\.plan$/;
  const pathId = expectedPath.exec(filePath)?.[1];
  if (!pathId) {
    diagnostic(
      diagnostics,
      filePath,
      "PLAN_PATH",
      1,
      "Expected a repository path shaped like workflow/plans/<plan-id>.plan.",
    );
  }

  const firstIndex = lines.findIndex((line) => !isBlank(line));
  const headerLine = firstIndex >= 0 ? lines[firstIndex]! : undefined;
  const header = headerLine
    ? /^plan\s+([A-Za-z][A-Za-z0-9_-]*)$/.exec(headerLine.content.trim())
    : undefined;
  if (!header || !headerLine) {
    diagnostic(
      diagnostics,
      filePath,
      "PLAN_HEADER",
      headerLine?.number ?? 1,
      "Expected `plan <id>` as the first non-blank line.",
    );
  }
  const id = header?.[1] ?? pathId ?? "";
  if (headerLine && header)
    formatRoles.set(headerLine.number, {
      indentation: 0,
      content: `plan ${id}`,
    });
  if (pathId && header && pathId !== id) {
    diagnostic(
      diagnostics,
      filePath,
      "PLAN_ID_PATH_MISMATCH",
      headerLine!.number,
      `Plan ID ${id} does not match filename ID ${pathId}.`,
    );
  }

  let title = "";
  let status: string | undefined;
  let goal = "";
  const collections: Record<PlanSection, PlanObject[]> = {
    outcomes: [],
    decisions: [],
    constraints: [],
    questions: [],
  };
  const sectionLines = new Map<PlanSection, number>();
  const seenFields = new Map<string, number>();
  const seenObjectIds = new Map<string, number>();
  let index = headerLine ? firstIndex + 1 : 0;

  const fields = new Set(["title", "status", "goal"]);
  const sections = new Set<PlanSection>([
    "outcomes",
    "decisions",
    "constraints",
    "questions",
  ]);
  while (index < lines.length) {
    const line = lines[index]!;
    if (isBlank(line)) {
      index += 1;
      continue;
    }
    const content = line.content.trim();
    const fieldMatch = /^([A-Za-z][A-Za-z0-9_-]*)(?:\s+(.*))?$/.exec(content);
    const name = fieldMatch?.[1];
    if (!name) {
      diagnostic(
        diagnostics,
        filePath,
        "PLAN_ENTRY",
        line.number,
        `Unrecognized plan line: ${content}.`,
      );
      index += 1;
      continue;
    }
    if (fields.has(name)) {
      const previous = seenFields.get(name);
      if (previous !== undefined)
        diagnostic(
          diagnostics,
          filePath,
          "DUPLICATE_PLAN_FIELD",
          line.number,
          `Field ${name} appears more than once.`,
        );
      else seenFields.set(name, line.number);
      const value = fieldMatch?.[2] ?? "";
      if (name === "title") {
        title = value;
        if (previous === undefined)
          sourceFields.push({
            owner: "plan",
            ownerId: id,
            name: "title",
            line: line.number,
            span: line.span,
            valueSpan: workflowFieldValueSpan(line, name),
          });
        formatRoles.set(line.number, {
          indentation: 0,
          content: `title   ${value}`.trimEnd(),
        });
        if (!value)
          diagnostic(
            diagnostics,
            filePath,
            "PLAN_TITLE",
            line.number,
            "Plan title must not be empty.",
          );
        index += 1;
      } else if (name === "status") {
        status = value;
        if (previous === undefined)
          sourceFields.push({
            owner: "plan",
            ownerId: id,
            name: "status",
            line: line.number,
            span: line.span,
            valueSpan: workflowFieldValueSpan(line, name),
          });
        formatRoles.set(line.number, {
          indentation: 0,
          content: `status  ${value}`.trimEnd(),
        });
        if (!value)
          diagnostic(
            diagnostics,
            filePath,
            "PLAN_STATUS",
            line.number,
            "Plan status must not be empty.",
          );
        index += 1;
      } else {
        formatRoles.set(line.number, { indentation: 0, content: "goal" });
        if (value)
          diagnostic(
            diagnostics,
            filePath,
            "PLAN_GOAL_INLINE",
            line.number,
            "The goal field uses an indented text block.",
          );
        const block = blockText(lines, index + 1, line.indentation.length + 4);
        goal = block.text;
        if (previous === undefined) {
          const lastBlockLine = block.lineNumbers.at(-1);
          sourceFields.push({
            owner: "plan",
            ownerId: id,
            name: "goal",
            line: line.number,
            span: {
              start: line.span.start,
              end: lastBlockLine
                ? lines[lastBlockLine - 1]!.span.end
                : line.span.end,
            },
          });
        }
        for (const number of block.lineNumbers) {
          const blockLine = lines[number - 1]!;
          formatRoles.set(number, {
            indentation: 4,
            content: lineContent(blockLine),
          });
        }
        if (!goal)
          diagnostic(
            diagnostics,
            filePath,
            "PLAN_GOAL",
            line.number,
            "Plan goal must contain text.",
          );
        index = block.next;
      }
      continue;
    }
    if (sections.has(name as PlanSection) && !(fieldMatch?.[2] ?? "")) {
      const section = name as PlanSection;
      formatRoles.set(line.number, { indentation: 0, content: section });
      const previous = sectionLines.get(section);
      if (previous !== undefined)
        diagnostic(
          diagnostics,
          filePath,
          "DUPLICATE_PLAN_SECTION",
          line.number,
          `Section ${section} appears more than once.`,
        );
      else sectionLines.set(section, line.number);
      index += 1;
      while (index < lines.length) {
        const entry = lines[index]!;
        if (isBlank(entry)) {
          index += 1;
          continue;
        }
        if (entry.indentation.length < line.indentation.length + 4) break;
        const match = /^(O\d+|D\d+|C\d+|Q\d+)\s+(.+)$/.exec(
          entry.content.trim(),
        );
        if (!match) {
          diagnostic(
            diagnostics,
            filePath,
            "PLAN_OBJECT",
            entry.number,
            `Expected a plan object heading under ${section}.`,
          );
          index += 1;
          continue;
        }
        const objectId = match[1]!;
        const objectTitle = match[2]!;
        formatRoles.set(entry.number, {
          indentation: 4,
          content: `${objectId}  ${objectTitle}`,
        });
        const objectKind = objectId[0]!;
        const expectedKind = (
          {
            outcomes: "O",
            decisions: "D",
            constraints: "C",
            questions: "Q",
          } as const
        )[section];
        if (!planObjectId.test(objectId) || objectKind !== expectedKind) {
          diagnostic(
            diagnostics,
            filePath,
            "PLAN_OBJECT_KIND",
            entry.number,
            `${section} entries must use ${expectedKind} IDs.`,
          );
        }
        const priorObject = seenObjectIds.get(objectId);
        if (priorObject !== undefined)
          diagnostic(
            diagnostics,
            filePath,
            "DUPLICATE_PLAN_OBJECT_ID",
            entry.number,
            `Plan object ID ${objectId} appears more than once.`,
          );
        else seenObjectIds.set(objectId, entry.number);
        const details = blockText(
          lines,
          index + 1,
          entry.indentation.length + 4,
        );
        for (const number of details.lineNumbers) {
          const detailLine = lines[number - 1]!;
          formatRoles.set(number, {
            indentation: 8,
            content: lineContent(detailLine),
          });
        }
        collections[section].push({
          id: objectId,
          title: objectTitle,
          ...(details.text ? { description: details.text } : {}),
          line: entry.number,
        });
        index = details.next;
      }
      continue;
    }
    diagnostic(
      diagnostics,
      filePath,
      "UNKNOWN_PLAN_FIELD",
      line.number,
      `Unrecognized plan field: ${name}.`,
    );
    index += 1;
  }

  if (!title)
    diagnostic(
      diagnostics,
      filePath,
      "PLAN_TITLE",
      headerLine?.number ?? 1,
      "Plan must have exactly one non-empty title.",
    );
  if (
    seenFields.get("title") === undefined &&
    !diagnostics.some((item) => item.code === "PLAN_TITLE")
  ) {
    diagnostic(
      diagnostics,
      filePath,
      "PLAN_TITLE",
      headerLine?.number ?? 1,
      "Plan must have exactly one non-empty title.",
    );
  }
  if (!seenFields.has("goal"))
    diagnostic(
      diagnostics,
      filePath,
      "PLAN_GOAL",
      headerLine?.number ?? 1,
      "Plan must have exactly one goal field.",
    );

  const projection: unknown = {
    kind: "plan",
    id,
    line: headerLine?.number ?? 1,
    filePath,
    title,
    ...(status !== undefined ? { status } : {}),
    goal,
    outcomes: collections.outcomes,
    decisions: collections.decisions,
    constraints: collections.constraints,
    questions: collections.questions,
  };
  const admitted = decodeWorkflowModelProjection(
    "plan",
    projection,
    filePath,
    observer?.onSchemaDecode,
  );
  diagnostics.push(...admitted.diagnostics);
  const model = admitted.admitted
    ? admitted.model
    : {
        kind: "plan" as const,
        id,
        line: headerLine?.number ?? 1,
        filePath,
        title: "",
        goal: "",
        outcomes: [],
        decisions: [],
        constraints: [],
        questions: [],
      };
  return {
    result: { model, diagnostics },
    formatRoles,
    layout,
    sourceFields,
  };
}

function formatParsedPlan(parsed: InternalPlanResult): string {
  const lines = parsed.layout.lines;
  const canonical = lines.map((line) => {
    if (isBlank(line)) return "";
    const role = parsed.formatRoles.get(line.number);
    if (!role) return lineContent(line);
    return `${" ".repeat(role.indentation)}${role.content}`.trimEnd();
  });
  const output = canonical.join("\n");
  return `${output}\n`;
}

export function analyzePlanArtifact(
  source: string,
  filePath: string,
  observer?: WorkflowArtifactCodecObserver,
): WorkflowArtifactAnalysis<PlanModel> {
  const parsed = parsePlanInternal(source, filePath, observer);
  const diagnostics = locateWorkflowDiagnostics(
    parsed.layout,
    parsed.result.diagnostics,
  );
  return {
    layout: parsed.layout,
    model: parsed.result.model,
    diagnostics,
    formatted: diagnostics.length === 0 ? formatParsedPlan(parsed) : undefined,
    sourceFields: parsed.sourceFields,
  };
}

export function parsePlan(
  source: string,
  filePath: string,
): WorkflowArtifactResult<PlanModel> {
  return parsePlanInternal(source, filePath).result;
}

export function validatePlan(
  source: string,
  filePath: string,
): WorkflowArtifactResult<PlanModel> {
  return parsePlan(source, filePath);
}

export class WorkflowArtifactFormatError extends Error {
  constructor(readonly diagnostics: readonly WorkflowArtifactDiagnostic[]) {
    super("Cannot format an invalid workflow artifact.");
    this.name = "WorkflowArtifactFormatError";
  }
}

export function formatPlan(source: string, filePath: string): string {
  const analysis = analyzePlanArtifact(source, filePath);
  if (analysis.diagnostics.length)
    throw new WorkflowArtifactFormatError(analysis.diagnostics);
  return analysis.formatted!;
}

const taskStatuses = new Set([
  "draft",
  "open",
  "in_progress",
  "review",
  "done",
  "tombstone",
]);
const priorities = new Set<TaskModel["priority"]>([
  "low",
  "medium",
  "high",
  "max",
]);
const identifierPattern = /^[A-Za-z][A-Za-z0-9_-]*$/;
const taskIdPattern = /^T\d+(?:[A-Za-z]\d*)*$/;

function isTaskPriority(value: string): value is TaskModel["priority"] {
  return priorities.has(value as TaskModel["priority"]);
}
const phaseIdPattern = /^P\d+(?:[A-Za-z]\d*)*$/;

function parseLabelArray(
  value: string,
  line: number,
  filePath: string,
  diagnostics: WorkflowArtifactDiagnostic[],
): string[] {
  const match = /^\[\s*(.*?)\s*\]$/.exec(value.trim());
  if (!match) {
    diagnostic(
      diagnostics,
      filePath,
      "TASK_LABELS",
      line,
      "labels must use a bracketed array such as [one, two].",
    );
    return [];
  }
  if (!match[1]!.trim()) return [];
  const values = match[1]!.split(",").map((label) => label.trim());
  if (values.some((label) => !label)) {
    diagnostic(
      diagnostics,
      filePath,
      "TASK_LABELS",
      line,
      "labels arrays cannot contain empty entries.",
    );
  }
  for (const label of values.filter(Boolean)) {
    if (!identifierPattern.test(label)) {
      diagnostic(
        diagnostics,
        filePath,
        "TASK_LABEL",
        line,
        "Each label must be an identifier.",
      );
    }
  }
  return values.filter(Boolean);
}

function parseTaskAddress(
  value: string,
  line: number,
  filePath: string,
  diagnostics: WorkflowArtifactDiagnostic[],
  localEpicId?: string,
): WorkflowTaskReference | undefined {
  const match =
    /^@task\.([A-Za-z][A-Za-z0-9_-]*)\.(T\d+(?:[A-Za-z]\d*)*)$/.exec(value);
  const localMatch = localEpicId
    ? /^@(T\d+(?:[A-Za-z]\d*)*)$/.exec(value)
    : undefined;
  if (localMatch) {
    return {
      kind: "task",
      epicId: localEpicId!,
      taskId: localMatch[1]!,
      value,
      line,
    };
  }
  if (!match) {
    diagnostic(
      diagnostics,
      filePath,
      "INVALID_TASK_REFERENCE",
      line,
      `Invalid task reference ${value}.`,
    );
    return undefined;
  }
  return { kind: "task", epicId: match[1]!, taskId: match[2]!, value, line };
}

function parsePlanAddress(
  value: string,
  line: number,
  filePath: string,
  diagnostics: WorkflowArtifactDiagnostic[],
  outcomeOnly = false,
): WorkflowPlanReference | undefined {
  const match = /^@plan\.([A-Za-z][A-Za-z0-9_-]*)(?:\.([ODCQ]\d+))?$/.exec(
    value,
  );
  if (!match || (outcomeOnly && !/^O\d+$/.test(match[2] ?? ""))) {
    diagnostic(
      diagnostics,
      filePath,
      "INVALID_PLAN_REFERENCE",
      line,
      `Invalid plan reference ${value}.`,
    );
    return undefined;
  }
  return {
    kind: "plan",
    planId: match[1]!,
    ...(match[2] ? { objectId: match[2] } : {}),
    value,
    line,
  };
}

function referenceArray<T extends WorkflowReference>(
  value: string,
  line: number,
  filePath: string,
  diagnostics: WorkflowArtifactDiagnostic[],
  parse: (item: string) => T | undefined,
): T[] {
  const items = expandReferenceArraySyntax(value);
  if (!items) {
    diagnostic(
      diagnostics,
      filePath,
      "REFERENCE_ARRAY",
      line,
      "Relationship values must use a bracketed reference array or a qualified shared-prefix group.",
    );
    return [];
  }
  const values: T[] = [];
  for (const item of items) {
    if (!item) {
      diagnostic(
        diagnostics,
        filePath,
        "REFERENCE_ARRAY",
        line,
        "Reference arrays cannot contain empty entries.",
      );
      continue;
    }
    const parsed = parse(item);
    if (parsed) values.push(parsed);
  }
  return values;
}

function canonicalReferenceArray(value: string): string {
  const trimmed = value.trim();
  const group =
    /^(@(?:spec|plan|task)\.[A-Za-z][A-Za-z0-9_-]*)\.\{([^{}]*)\}$/.exec(
      trimmed,
    );
  if (group) {
    const members = group[2]!.split(",").map((member) => member.trim());
    if (members.every(Boolean)) return `${group[1]}.{${members.join(",")}}`;
  }
  const items = expandReferenceArraySyntax(trimmed);
  if (!items) return trimmed;
  return `[${items.join(", ")}]`;
}

function typedReferenceArray(
  field: string,
  value: string,
  line: number,
  filePath: string,
  diagnostics: WorkflowArtifactDiagnostic[],
  localTaskEpicId?: string,
): WorkflowReference[] {
  switch (field) {
    case "parent":
    case "blocked_by":
      return referenceArray(value, line, filePath, diagnostics, (item) =>
        parseTaskAddress(item, line, filePath, diagnostics, localTaskEpicId),
      );
    case "derives_from":
      return referenceArray(value, line, filePath, diagnostics, (item) =>
        parsePlanAddress(item, line, filePath, diagnostics),
      );
    case "satisfies":
      return referenceArray(value, line, filePath, diagnostics, (item) =>
        parsePlanAddress(item, line, filePath, diagnostics, true),
      );
    default:
      return [];
  }
}

function scalarField(
  line: SourceLine,
): { readonly name: string; readonly value: string } | undefined {
  const match = /^([A-Za-z][A-Za-z0-9_-]*)(?:\s+(.*))?$/.exec(
    line.content.trim(),
  );
  return match ? { name: match[1]!, value: match[2] ?? "" } : undefined;
}

function sourceValueSpan(
  line: SourceLine,
  name: string,
  value: string,
): SourceSpan | undefined {
  if (!line.content.startsWith(name)) return undefined;
  let valueStart = name.length;
  while (/\s/.test(line.content[valueStart] ?? "")) valueStart += 1;
  const start = line.contentSpan.start + valueStart;
  return { start, end: start + value.length };
}

function alignedWorkflowField(name: string, value: string): string {
  return `${name}${" ".repeat(13 - name.length)}${value}`.trimEnd();
}

function markBlockRoles(
  roles: Map<number, FormatRole>,
  lines: readonly SourceLine[],
  block: { readonly lineNumbers: readonly number[] },
  indentation: number,
): void {
  for (const number of block.lineNumbers) {
    const line = lines[number - 1]!;
    roles.set(number, { indentation, content: lineContent(line) });
  }
}

interface InternalArtifactResult<T> {
  readonly result: WorkflowArtifactResult<T>;
  readonly formatRoles: ReadonlyMap<number, FormatRole>;
  readonly layout: ParsedLayout;
  readonly sourceFields: readonly WorkflowArtifactSourceField[];
}

function internalEpicTask(
  source: string,
  filePath: string,
  observer?: WorkflowArtifactCodecObserver,
): InternalArtifactResult<EpicModel> {
  observer?.onLayoutParse?.("epic");
  const layout = parseLayout(source);
  const diagnostics: WorkflowArtifactDiagnostic[] = layout.syntaxIssues.map(
    (issue) => ({
      code: issue.kind === "lexer" ? "SYNTAX_LEXER" : "SYNTAX_PARSER",
      severity: "error",
      filePath,
      line: issue.line,
      message: issue.message,
    }),
  );
  const lines = layout.lines;
  const formatRoles = new Map<number, FormatRole>();
  const sourceFields: WorkflowArtifactSourceField[] = [];
  const pathMatch =
    /^workflow\/tasks\/([A-Za-z][A-Za-z0-9_-]*)\/epic\.task$/.exec(filePath);
  const pathId = pathMatch?.[1];
  if (!pathId)
    diagnostic(
      diagnostics,
      filePath,
      "EPIC_PATH",
      1,
      "Expected a repository path shaped like workflow/tasks/<epic-id>/epic.task.",
    );
  const firstIndex = lines.findIndex((line) => !isBlank(line));
  const headerLine = firstIndex >= 0 ? lines[firstIndex]! : undefined;
  const header = headerLine
    ? /^epic\s+([A-Za-z][A-Za-z0-9_-]*)$/.exec(headerLine.content.trim())
    : undefined;
  if (!header || !headerLine)
    diagnostic(
      diagnostics,
      filePath,
      "EPIC_HEADER",
      headerLine?.number ?? 1,
      "Expected `epic <id>` as the first non-blank line.",
    );
  const id = pathId ?? header?.[1] ?? "";
  if (headerLine && header) {
    formatRoles.set(headerLine.number, {
      indentation: 0,
      content: alignedWorkflowField("epic", header[1]!),
    });
    if (pathId && header[1] !== pathId)
      diagnostic(
        diagnostics,
        filePath,
        "EPIC_ID_PATH_MISMATCH",
        headerLine.number,
        `Epic ID ${header[1]} does not match its directory ID ${pathId}.`,
      );
  }

  let title = "";
  let status = "";
  let description: string | undefined;
  let blockedBy: WorkflowTaskReference[] = [];
  let derivesFrom: WorkflowPlanReference[] = [];
  const seen = new Set<string>();
  let titleCount = 0;
  let statusCount = 0;
  let index = headerLine ? firstIndex + 1 : 0;
  while (index < lines.length) {
    const line = lines[index]!;
    if (isBlank(line)) {
      index += 1;
      continue;
    }
    const field = scalarField(line);
    if (!field) {
      diagnostic(
        diagnostics,
        filePath,
        "EPIC_FIELD",
        line.number,
        `Unrecognized Epic line: ${line.content.trim()}.`,
      );
      index += 1;
      continue;
    }
    if (
      !new Set([
        "title",
        "status",
        "description",
        "blocked_by",
        "derives_from",
      ]).has(field.name)
    ) {
      diagnostic(
        diagnostics,
        filePath,
        "UNKNOWN_EPIC_FIELD",
        line.number,
        `Unrecognized Epic field: ${field.name}.`,
      );
      index += 1;
      continue;
    }
    const previous = seen.has(field.name);
    if (previous)
      diagnostic(
        diagnostics,
        filePath,
        "DUPLICATE_EPIC_FIELD",
        line.number,
        `Epic field ${field.name} appears more than once.`,
      );
    seen.add(field.name);
    const block =
      field.name === "description"
        ? blockText(lines, index + 1, line.indentation.length + 4)
        : undefined;
    const lastBlockLine = block?.lineNumbers.at(-1);
    const blockEnd = lastBlockLine
      ? lines[lastBlockLine - 1]!.span.end
      : line.span.end;
    sourceFields.push(
      sourceField(line, "epic", id, field.name, field.value, blockEnd),
    );
    if (field.name === "title") {
      titleCount += 1;
      title = field.value;
      if (!previous)
        sourceFields.push({
          owner: "epic",
          ownerId: id,
          name: "title",
          line: line.number,
          span: line.span,
          valueSpan: workflowFieldValueSpan(line, field.name),
        });
      formatRoles.set(line.number, {
        indentation: 0,
        content: alignedWorkflowField("title", field.value),
      });
      if (!field.value)
        diagnostic(
          diagnostics,
          filePath,
          "EPIC_TITLE",
          line.number,
          "Epic title must not be empty.",
        );
    } else if (field.name === "status") {
      statusCount += 1;
      status = field.value;
      if (!previous)
        sourceFields.push({
          owner: "epic",
          ownerId: id,
          name: "status",
          line: line.number,
          span: line.span,
          valueSpan: workflowFieldValueSpan(line, field.name),
        });
      formatRoles.set(line.number, {
        indentation: 0,
        content: alignedWorkflowField("status", field.value),
      });
      if (!field.value)
        diagnostic(
          diagnostics,
          filePath,
          "EPIC_STATUS",
          line.number,
          "Epic status must not be empty.",
        );
    } else if (field.name === "description") {
      if (field.value && block!.text.trim()) {
        diagnostic(
          diagnostics,
          filePath,
          "EPIC_DESCRIPTION_BOTH",
          line.number,
          "Epic description cannot combine inline and multiline text.",
        );
      }
      description = field.value || block!.text;
      if (!previous) {
        const lastBlockLine = block!.lineNumbers.at(-1);
        sourceFields.push({
          owner: "epic",
          ownerId: id,
          name: "description",
          line: line.number,
          span: {
            start: line.span.start,
            end: lastBlockLine
              ? lines[lastBlockLine - 1]!.span.end
              : line.span.end,
          },
        });
      }
      formatRoles.set(line.number, {
        indentation: 0,
        content: field.value
          ? alignedWorkflowField("description", field.value)
          : "description",
      });
      markBlockRoles(formatRoles, lines, block!, 4);
      index = block!.next;
      continue;
    } else if (field.name === "blocked_by") {
      if (!previous)
        sourceFields.push({
          owner: "epic",
          ownerId: id,
          name: "blocked_by",
          line: line.number,
          span: line.span,
          valueSpan: workflowFieldValueSpan(line, field.name),
        });
      formatRoles.set(line.number, {
        indentation: 0,
        content: alignedWorkflowField(
          "blocked_by",
          canonicalReferenceArray(field.value),
        ),
      });
      blockedBy = typedReferenceArray(
        field.name,
        field.value,
        line.number,
        filePath,
        diagnostics,
      ) as WorkflowTaskReference[];
    } else {
      if (!previous)
        sourceFields.push({
          owner: "epic",
          ownerId: id,
          name: "derives_from",
          line: line.number,
          span: line.span,
          valueSpan: workflowFieldValueSpan(line, field.name),
        });
      formatRoles.set(line.number, {
        indentation: 0,
        content: alignedWorkflowField(
          "derives_from",
          canonicalReferenceArray(field.value),
        ),
      });
      derivesFrom = typedReferenceArray(
        field.name,
        field.value,
        line.number,
        filePath,
        diagnostics,
      ) as WorkflowPlanReference[];
    }
    index += 1;
  }
  if (titleCount !== 1)
    diagnostic(
      diagnostics,
      filePath,
      "EPIC_TITLE_CARDINALITY",
      headerLine?.number ?? 1,
      "Epic must have exactly one title.",
    );
  if (statusCount !== 1)
    diagnostic(
      diagnostics,
      filePath,
      "EPIC_STATUS_CARDINALITY",
      headerLine?.number ?? 1,
      "Epic must have exactly one status.",
    );

  const projection: unknown = {
    kind: "epic",
    id,
    line: headerLine?.number ?? 1,
    filePath,
    title,
    status,
    ...(description !== undefined ? { description } : {}),
    blockedBy,
    derivesFrom,
  };
  const admitted = decodeWorkflowModelProjection(
    "epic",
    projection,
    filePath,
    observer?.onSchemaDecode,
  );
  diagnostics.push(...admitted.diagnostics);
  const model = admitted.admitted
    ? admitted.model
    : {
        kind: "epic" as const,
        id,
        line: headerLine?.number ?? 1,
        filePath,
        title: "",
        status: "",
        blockedBy: [],
        derivesFrom: [],
      };
  return {
    result: { model, diagnostics },
    formatRoles,
    layout,
    sourceFields,
  };
}

function dateIsValid(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

function timestampIsValid(value: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(
      value,
    ) && Number.isFinite(Date.parse(value))
  );
}

function parseTaskRecord(
  lines: readonly SourceLine[],
  start: number,
  epicId: string,
  filePath: string,
  diagnostics: WorkflowArtifactDiagnostic[],
  formatRoles: Map<number, FormatRole>,
  sourceFields: WorkflowArtifactSourceField[],
): { readonly task: TaskModel; readonly next: number } {
  const heading = lines[start]!;
  const id = heading.content.trim();
  formatRoles.set(heading.number, { indentation: 4, content: id });
  const values = new Map<string, string>();
  const taskFieldNames = new Map<number, string>();
  const parents: WorkflowTaskReference[] = [];
  let blockedBy: WorkflowTaskReference[] = [];
  let derivesFrom: WorkflowPlanReference[] = [];
  let satisfies: WorkflowPlanReference[] = [];
  const labels: string[] = [];
  const comments: TaskComment[] = [];
  let description: string | undefined;
  let acceptance: string | undefined;
  let deletionReason: string | undefined;
  let index = start + 1;
  const scalarNames = new Set([
    "title",
    "status",
    "priority",
    "work_type",
    "assignee",
    "defer_until",
    "description",
    "acceptance",
    "deleted_at",
    "deletion_reason",
    "cleanup_when_unreferenced",
    "labels",
    "parent",
    "blocked_by",
    "derives_from",
    "satisfies",
  ]);
  while (index < lines.length) {
    const line = lines[index]!;
    if (isBlank(line)) {
      index += 1;
      continue;
    }
    if (line.indentation.length <= heading.indentation.length) break;
    const field = scalarField(line);
    if (!field) {
      diagnostic(
        diagnostics,
        filePath,
        "TASK_FIELD",
        line.number,
        `Unrecognized task line: ${line.content.trim()}.`,
      );
      index += 1;
      continue;
    }
    if (
      !scalarNames.has(field.name) &&
      field.name !== "label" &&
      field.name !== "comment"
    ) {
      diagnostic(
        diagnostics,
        filePath,
        "UNKNOWN_TASK_FIELD",
        line.number,
        `Unrecognized task field: ${field.name}.`,
      );
      index += 1;
      continue;
    }
    taskFieldNames.set(
      line.number,
      field.name === "label" ? "labels" : field.name,
    );
    const repeatable = field.name === "comment";
    const fieldKey =
      field.name === "label" || field.name === "labels" ? "labels" : field.name;
    if (!repeatable && values.has(fieldKey))
      diagnostic(
        diagnostics,
        filePath,
        "DUPLICATE_TASK_FIELD",
        line.number,
        `Task field ${fieldKey} appears more than once.`,
      );
    if (!repeatable) values.set(fieldKey, field.value);

    if (
      field.name === "description" ||
      field.name === "acceptance" ||
      field.name === "deletion_reason" ||
      field.name === "comment"
    ) {
      const block = blockText(lines, index + 1, line.indentation.length + 4);
      const lastBlockLine = block.lineNumbers.at(-1);
      sourceFields.push({
        owner: "task",
        ownerId: id,
        name: field.name,
        line: line.number,
        ...(sourceValueSpan(line, field.name, field.value) === undefined
          ? {}
          : { valueSpan: sourceValueSpan(line, field.name, field.value) }),
        span: {
          start: line.span.start,
          end: lastBlockLine
            ? lines[lastBlockLine - 1]!.span.end
            : line.span.end,
        },
      });
      if (field.name === "comment") {
        if (!timestampIsValid(field.value))
          diagnostic(
            diagnostics,
            filePath,
            "TASK_COMMENT_TIMESTAMP",
            line.number,
            "Comment timestamp must be an ISO-8601 date-time with a UTC offset.",
          );
        comments.push({
          timestamp: field.value,
          text: block.text,
          line: line.number,
        });
        formatRoles.set(line.number, {
          indentation: 12,
          content: `comment ${field.value}`,
        });
      } else if (field.name === "description") {
        if (field.value && block.text.trim()) {
          diagnostic(
            diagnostics,
            filePath,
            "TASK_DESCRIPTION_BOTH",
            line.number,
            "Task description cannot combine inline and multiline text.",
          );
        }
        description = field.value || block.text;
        formatRoles.set(line.number, {
          indentation: 12,
          content: field.value ? `description ${field.value}` : "description",
        });
      } else {
        if (field.value)
          diagnostic(
            diagnostics,
            filePath,
            "TASK_TEXT_INLINE",
            line.number,
            `${field.name} uses an indented text block.`,
          );
        if (field.name === "acceptance") acceptance = block.text;
        if (field.name === "deletion_reason") deletionReason = block.text;
        formatRoles.set(line.number, { indentation: 12, content: field.name });
      }
      markBlockRoles(formatRoles, lines, block, 12);
      index = block.next;
      continue;
    }
    sourceFields.push({
      owner: "task",
      ownerId: id,
      name: field.name === "label" ? "labels" : field.name,
      line: line.number,
      ...(sourceValueSpan(line, field.name, field.value) === undefined
        ? {}
        : { valueSpan: sourceValueSpan(line, field.name, field.value) }),
      span: line.span,
    });
    if (
      field.name === "parent" ||
      field.name === "blocked_by" ||
      field.name === "derives_from" ||
      field.name === "satisfies"
    ) {
      const references = typedReferenceArray(
        field.name,
        field.value,
        line.number,
        filePath,
        diagnostics,
        epicId,
      );
      if (field.name === "parent") {
        parents.push(...(references as WorkflowTaskReference[]));
        if (references.length > 1)
          diagnostic(
            diagnostics,
            filePath,
            "TASK_PARENT_CARDINALITY",
            line.number,
            "A task may have at most one parent.",
          );
        if (
          (references as WorkflowTaskReference[]).some(
            (reference) => reference.epicId !== epicId,
          )
        ) {
          diagnostic(
            diagnostics,
            filePath,
            "TASK_PARENT_EPIC",
            line.number,
            "A task parent must belong to the same Epic.",
          );
        }
      } else if (field.name === "blocked_by")
        blockedBy = references as WorkflowTaskReference[];
      else if (field.name === "derives_from")
        derivesFrom = references as WorkflowPlanReference[];
      else satisfies = references as WorkflowPlanReference[];
      formatRoles.set(line.number, {
        indentation: 12,
        content: `${field.name} ${canonicalReferenceArray(field.value)}`,
      });
      index += 1;
      continue;
    }
    if (field.name === "labels") {
      const parsedLabels = parseLabelArray(
        field.value,
        line.number,
        filePath,
        diagnostics,
      );
      labels.push(...parsedLabels);
      formatRoles.set(line.number, {
        indentation: 12,
        content: `labels [${parsedLabels.join(", ")}]`,
      });
    } else if (field.name === "label") {
      labels.push(field.value);
      formatRoles.set(line.number, {
        indentation: 12,
        content: `labels [${field.value}]`.trimEnd(),
      });
      if (!identifierPattern.test(field.value))
        diagnostic(
          diagnostics,
          filePath,
          "TASK_LABEL",
          line.number,
          "label must be an identifier.",
        );
    } else if (field.name === "title") {
      formatRoles.set(line.number, {
        indentation: 12,
        content: `title ${field.value}`.trimEnd(),
      });
      if (!field.value)
        diagnostic(
          diagnostics,
          filePath,
          "TASK_TITLE",
          line.number,
          "Task title must not be empty.",
        );
    } else if (field.name === "status") {
      formatRoles.set(line.number, {
        indentation: 12,
        content: `status ${field.value}`,
      });
      if (!taskStatuses.has(field.value))
        diagnostic(
          diagnostics,
          filePath,
          "TASK_STATUS",
          line.number,
          "Task status must be draft, open, in_progress, review, done, or tombstone.",
        );
    } else if (field.name === "priority") {
      formatRoles.set(line.number, {
        indentation: 12,
        content: `priority ${field.value}`,
      });
      if (!isTaskPriority(field.value))
        diagnostic(
          diagnostics,
          filePath,
          "TASK_PRIORITY",
          line.number,
          "Task priority must be low, medium, high, or max.",
        );
    } else if (field.name === "work_type" || field.name === "assignee") {
      formatRoles.set(line.number, {
        indentation: 12,
        content: `${field.name} ${field.value}`.trimEnd(),
      });
      if (!identifierPattern.test(field.value))
        diagnostic(
          diagnostics,
          filePath,
          "TASK_IDENTIFIER",
          line.number,
          `${field.name} must be a non-empty identifier.`,
        );
    } else if (field.name === "defer_until") {
      formatRoles.set(line.number, {
        indentation: 12,
        content: `defer_until ${field.value}`,
      });
      if (!dateIsValid(field.value))
        diagnostic(
          diagnostics,
          filePath,
          "TASK_DATE",
          line.number,
          "defer_until must be an ISO-8601 date.",
        );
    } else if (field.name === "deleted_at") {
      formatRoles.set(line.number, {
        indentation: 12,
        content: `deleted_at ${field.value}`,
      });
      if (!timestampIsValid(field.value))
        diagnostic(
          diagnostics,
          filePath,
          "TASK_TIMESTAMP",
          line.number,
          "deleted_at must be an ISO-8601 date-time with a UTC offset.",
        );
    } else if (field.name === "cleanup_when_unreferenced") {
      formatRoles.set(line.number, {
        indentation: 12,
        content: `cleanup_when_unreferenced ${field.value}`,
      });
      if (field.value !== "true" && field.value !== "false")
        diagnostic(
          diagnostics,
          filePath,
          "TASK_BOOLEAN",
          line.number,
          "cleanup_when_unreferenced must be true or false.",
        );
    }
    index += 1;
  }

  const taskFieldWidth = Math.max(
    0,
    ...[...taskFieldNames.values()].map((name) => name.length),
  );
  for (const [line, name] of taskFieldNames) {
    const role = formatRoles.get(line);
    if (!role) continue;
    const value = role.content.slice(name.length).trimStart();
    formatRoles.set(line, {
      indentation: 8,
      content: value
        ? `${name}${" ".repeat(taskFieldWidth - name.length + 1)}${value}`
        : name,
    });
  }

  for (const required of ["title", "status", "priority"] as const) {
    if (!values.has(required))
      diagnostic(
        diagnostics,
        filePath,
        "TASK_REQUIRED_FIELD",
        heading.number,
        `Task ${id} requires exactly one ${required} field.`,
      );
  }
  if ((values.get("status") ?? "") === "tombstone" && !deletionReason?.trim()) {
    diagnostic(
      diagnostics,
      filePath,
      "TASK_TOMBSTONE_REASON",
      heading.number,
      `Tombstone ${id} requires a non-empty deletion_reason.`,
    );
  }
  const priority = values.get("priority") ?? "";
  const task: TaskModel = {
    id,
    title: values.get("title") ?? "",
    status: values.get("status") ?? "",
    priority: isTaskPriority(priority) ? priority : "low",
    parent: parents,
    blockedBy,
    derivesFrom,
    satisfies,
    ...(values.has("work_type") ? { workType: values.get("work_type") } : {}),
    ...(values.has("assignee") ? { assignee: values.get("assignee") } : {}),
    labels,
    ...(values.has("defer_until")
      ? { deferUntil: values.get("defer_until") }
      : {}),
    ...(description !== undefined ? { description } : {}),
    ...(acceptance !== undefined ? { acceptance } : {}),
    comments,
    ...(values.has("deleted_at")
      ? { deletedAt: values.get("deleted_at") }
      : {}),
    ...(deletionReason !== undefined ? { deletionReason } : {}),
    ...(values.has("cleanup_when_unreferenced")
      ? {
          cleanupWhenUnreferenced:
            values.get("cleanup_when_unreferenced") === "true",
        }
      : {}),
    line: heading.number,
  };
  return { task, next: index };
}

function internalPhaseTasks(
  source: string,
  filePath: string,
  observer?: WorkflowArtifactCodecObserver,
): InternalArtifactResult<PhaseTasksModel> {
  observer?.onLayoutParse?.("phase-tasks");
  const layout = parseLayout(source);
  const diagnostics: WorkflowArtifactDiagnostic[] = layout.syntaxIssues.map(
    (issue) => ({
      code: issue.kind === "lexer" ? "SYNTAX_LEXER" : "SYNTAX_PARSER",
      severity: "error",
      filePath,
      line: issue.line,
      message: issue.message,
    }),
  );
  const lines = layout.lines;
  const formatRoles = new Map<number, FormatRole>();
  const sourceFields: WorkflowArtifactSourceField[] = [];
  const pathMatch =
    /^workflow\/tasks\/([A-Za-z][A-Za-z0-9_-]*)\/([A-Za-z][A-Za-z0-9_-]*)\.task$/.exec(
      filePath,
    );
  const epicId = pathMatch?.[1] ?? "";
  const phaseId = pathMatch?.[2] ?? "";
  if (!pathMatch || !phaseIdPattern.test(phaseId))
    diagnostic(
      diagnostics,
      filePath,
      "PHASE_PATH",
      1,
      "Expected workflow/tasks/<epic-id>/<phase-id>.task with a P-prefixed phase ID.",
    );
  const firstIndex = lines.findIndex((line) => !isBlank(line));
  const headerLine = firstIndex >= 0 ? lines[firstIndex]! : undefined;
  const header = headerLine
    ? /^phase\s+(P\d+(?:[A-Za-z]\d*)*)$/.exec(headerLine.content.trim())
    : undefined;
  if (!header || !headerLine)
    diagnostic(
      diagnostics,
      filePath,
      "PHASE_HEADER",
      headerLine?.number ?? 1,
      "Expected `phase <phase-id>` as the first non-blank line.",
    );
  if (headerLine && header) {
    formatRoles.set(headerLine.number, {
      indentation: 0,
      content: `phase ${header[1]}`,
    });
    if (phaseId && header[1] !== phaseId)
      diagnostic(
        diagnostics,
        filePath,
        "PHASE_ID_PATH_MISMATCH",
        headerLine.number,
        `Phase ID ${header[1]} does not match filename ID ${phaseId}.`,
      );
  }

  let title = "";
  let titleCount = 0;
  let tasksCount = 0;
  let tasksIndentation = 0;
  let tasksIndex = -1;
  const sourceFields: WorkflowArtifactSourceField[] = [];
  let index = headerLine ? firstIndex + 1 : 0;
  const rootFields = new Set(["title", "tasks"]);
  while (index < lines.length) {
    const line = lines[index]!;
    if (isBlank(line)) {
      index += 1;
      continue;
    }
    const field = scalarField(line);
    if (!field || !rootFields.has(field.name)) {
      diagnostic(
        diagnostics,
        filePath,
        "PHASE_FIELD",
        line.number,
        `Unrecognized phase field: ${line.content.trim()}.`,
      );
      index += 1;
      continue;
    }
    if (field.name === "title") {
      titleCount += 1;
      title = field.value;
      sourceFields.push({
        owner: "phase",
        ownerId: phaseId,
        name: "title",
        line: line.number,
        ...(sourceValueSpan(line, field.name, field.value) === undefined
          ? {}
          : { valueSpan: sourceValueSpan(line, field.name, field.value) }),
        span: line.span,
      });
      formatRoles.set(line.number, {
        indentation: 0,
        content: `title ${field.value}`.trimEnd(),
      });
      if (!field.value)
        diagnostic(
          diagnostics,
          filePath,
          "PHASE_TITLE",
          line.number,
          "Phase title must not be empty.",
        );
      index += 1;
      continue;
    }
    tasksCount += 1;
    sourceFields.push(
      sourceField(line, "phase", phaseId, field.name, field.value),
    );
    tasksIndentation = line.indentation.length;
    tasksIndex = index;
    formatRoles.set(line.number, { indentation: 0, content: "tasks" });
    if (field.value)
      diagnostic(
        diagnostics,
        filePath,
        "PHASE_TASKS_INLINE",
        line.number,
        "The tasks field contains nested task records.",
      );
    index += 1;
    break;
  }
  if (titleCount !== 1)
    diagnostic(
      diagnostics,
      filePath,
      "PHASE_TITLE_CARDINALITY",
      headerLine?.number ?? 1,
      "Phase file must have exactly one title.",
    );
  if (tasksCount !== 1)
    diagnostic(
      diagnostics,
      filePath,
      "PHASE_TASKS_CARDINALITY",
      headerLine?.number ?? 1,
      "Phase file must have exactly one tasks section.",
    );

  const tasks: TaskModel[] = [];
  const sourceFields: WorkflowArtifactSourceField[] = [];
  const seenIds = new Set<string>();
  if (tasksIndex >= 0) {
    while (index < lines.length) {
      const line = lines[index]!;
      if (isBlank(line)) {
        index += 1;
        continue;
      }
      if (line.indentation.length <= tasksIndentation) {
        diagnostic(
          diagnostics,
          filePath,
          "PHASE_TRAILING_CONTENT",
          line.number,
          `Unexpected content after the tasks section: ${line.content.trim()}.`,
        );
        index += 1;
        continue;
      }
      const taskId = line.content.trim();
      if (!taskIdPattern.test(taskId)) {
        diagnostic(
          diagnostics,
          filePath,
          "TASK_HEADING",
          line.number,
          "Expected a task key such as T1, T1A, or T1A1A2B.",
        );
        index += 1;
        continue;
      }
      const parsed = parseTaskRecord(
        lines,
        index,
        epicId,
        filePath,
        diagnostics,
        formatRoles,
        sourceFields,
      );
      if (seenIds.has(parsed.task.id))
        diagnostic(
          diagnostics,
          filePath,
          "DUPLICATE_TASK_ID",
          parsed.task.line,
          `Task ID ${parsed.task.id} appears more than once in this phase file.`,
        );
      seenIds.add(parsed.task.id);
      tasks.push(parsed.task);
      index = parsed.next;
    }
  }
  const projection: unknown = {
    kind: "phase-tasks",
    epicId,
    id: phaseId,
    line: headerLine?.number ?? 1,
    filePath,
    title,
    tasks,
  };
  const admitted = decodeWorkflowModelProjection(
    "phase-tasks",
    projection,
    filePath,
    observer?.onSchemaDecode,
  );
  diagnostics.push(...admitted.diagnostics);
  const model = admitted.admitted
    ? admitted.model
    : {
        kind: "phase-tasks" as const,
        epicId,
        id: phaseId,
        line: headerLine?.number ?? 1,
        filePath,
        title: "",
        tasks: [],
      };
  return { result: { model, diagnostics }, formatRoles, layout, sourceFields };
}

function formatArtifact(parsed: InternalArtifactResult<unknown>): string {
  if (parsed.result.diagnostics.length)
    throw new WorkflowArtifactFormatError(parsed.result.diagnostics);
  const output = parsed.layout.lines
    .map((line) => {
      if (isBlank(line)) return "";
      const role = parsed.formatRoles.get(line.number);
      return role
        ? `${" ".repeat(role.indentation)}${role.content}`.trimEnd()
        : lineContent(line);
    })
    .join("\n");
  return `${output}\n`;
}

function locateWorkflowDiagnostics(
  layout: ParsedLayout,
  diagnostics: readonly WorkflowArtifactDiagnostic[],
): WorkflowArtifactDiagnostic[] {
  const lineByNumber = new Map(layout.lines.map((line) => [line.number, line]));
  return diagnostics.map((diagnostic) => {
    const line = lineByNumber.get(diagnostic.line);
    return line
      ? { ...diagnostic, start: line.span.start, end: line.span.end }
      : diagnostic;
  });
}

function analyzeWorkflowArtifact<T>(
  parsed: InternalArtifactResult<T>,
): WorkflowArtifactAnalysis<T> {
  const diagnostics = locateWorkflowDiagnostics(
    parsed.layout,
    parsed.result.diagnostics,
  );
  return {
    layout: parsed.layout,
    model: parsed.result.model,
    diagnostics,
    formatted: diagnostics.length === 0 ? formatArtifact(parsed) : undefined,
    sourceFields: parsed.sourceFields,
  };
}

export function analyzeEpicArtifact(
  source: string,
  filePath: string,
  observer?: WorkflowArtifactCodecObserver,
): WorkflowArtifactAnalysis<EpicModel> {
  return analyzeWorkflowArtifact(internalEpicTask(source, filePath, observer));
}

export function parseEpicTask(
  source: string,
  filePath: string,
): WorkflowArtifactResult<EpicModel> {
  return internalEpicTask(source, filePath).result;
}

export function validateEpicTask(
  source: string,
  filePath: string,
): WorkflowArtifactResult<EpicModel> {
  return parseEpicTask(source, filePath);
}

export function formatEpicTask(source: string, filePath: string): string {
  const analysis = analyzeEpicArtifact(source, filePath);
  if (analysis.diagnostics.length)
    throw new WorkflowArtifactFormatError(analysis.diagnostics);
  return analysis.formatted!;
}

function phaseFormatRoles(
  parsed: InternalArtifactResult<PhaseTasksModel>,
): ReadonlyMap<number, FormatRole> {
  const model = parsed.result.model;
  const localTaskIds = new Set(model.tasks.map(({ id }) => id));
  const qualifiedLocalTask =
    /@task\.([A-Za-z][A-Za-z0-9_-]*)\.(T\d+(?:[A-Za-z]\d*)*)/g;
  return new Map(
    [...parsed.formatRoles].map(([line, role]) => [
      line,
      {
        ...role,
        content: (() => {
          const group =
            /^(parent|blocked_by)(\s+)(@task\.([A-Za-z][A-Za-z0-9_-]*)\.\{([^{}]*)\})$/.exec(
              role.content,
            );
          if (group && group[4] === model.epicId) {
            const members = group[5]!.split(",").map((member) => member.trim());
            if (!members.some((member) => localTaskIds.has(member)))
              return role.content;
            return `${group[1]}${group[2]}[${members
              .map((member) =>
                localTaskIds.has(member)
                  ? `@${member}`
                  : `@task.${model.epicId}.${member}`,
              )
              .join(", ")}]`;
          }
          return /^(?:parent|blocked_by)\s+\[.*\]$/.test(role.content)
            ? role.content.replace(
                qualifiedLocalTask,
                (reference, epicId: string, taskId: string) =>
                  epicId === model.epicId && localTaskIds.has(taskId)
                    ? `@${taskId}`
                    : reference,
              )
            : role.content;
        })(),
      },
    ]),
  );
}

export function analyzePhaseTasksArtifact(
  source: string,
  filePath: string,
  observer?: WorkflowArtifactCodecObserver,
): WorkflowArtifactAnalysis<PhaseTasksModel> {
  const parsed = internalPhaseTasks(source, filePath, observer);
  return analyzeWorkflowArtifact({
    ...parsed,
    formatRoles: phaseFormatRoles(parsed),
  });
}

export function parsePhaseTasks(
  source: string,
  filePath: string,
): WorkflowArtifactResult<PhaseTasksModel> {
  return internalPhaseTasks(source, filePath).result;
}

export function validatePhaseTasks(
  source: string,
  filePath: string,
): WorkflowArtifactResult<PhaseTasksModel> {
  return parsePhaseTasks(source, filePath);
}

export function formatPhaseTasks(source: string, filePath: string): string {
  const analysis = analyzePhaseTasksArtifact(source, filePath);
  if (analysis.diagnostics.length)
    throw new WorkflowArtifactFormatError(analysis.diagnostics);
  return analysis.formatted!;
}
