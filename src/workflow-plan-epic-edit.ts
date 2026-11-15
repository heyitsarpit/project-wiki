import { Result } from "effect";

import type { SourceEdit } from "./source-edits.js";
import { applySourceEdits } from "./source-edits.js";
import type { SourceLine } from "./parser.js";
import type { FileChange } from "./file-transaction.js";
import { parseReferenceArray } from "./spec-references.js";
import { analyzeLogFile, appendLogNote } from "./workflow-log-file.js";
import {
  analyzeEpicArtifact,
  analyzeEpicLogArtifact,
  analyzePlanArtifact,
  epicFieldRank,
  epicLoopTextFields,
  type EpicLogModel,
  type EpicModel,
  type EpicTextField,
  type PlanModel,
  type WorkflowArtifactAnalysis,
  type WorkflowArtifactDiagnostic,
  type WorkflowArtifactSourceField,
} from "./workflow-artifacts.js";

export interface PlanEditFields {
  readonly title?: string;
  readonly status?: string;
  readonly goal?: string;
}

export interface EpicEditFields {
  readonly title?: string;
  readonly status?: string;
  readonly description?: string;
  /** Ordered, fully qualified task references for the Epic blocker array. */
  readonly blockedBy?: readonly string[];
  /** Ordered, fully qualified plan references for the Epic provenance array. */
  readonly derivesFrom?: readonly string[];
  /** The skill and revision that wrote the loop, such as `to-loop@9b1dd09`. */
  readonly skill?: string;
  readonly run?: string;
  readonly instructions?: string;
  readonly cadence?: string;
  readonly stops?: string;
  /** A note appended after the existing notes; notes are never edited in place. */
  readonly note?: { readonly timestamp: string; readonly text: string };
}

/**
 * Pure source-edit proposal. A refusal always has an empty `changes` array;
 * an accepted no-op also has no changes and no diagnostics.
 */
export interface WorkflowArtifactEditProposal<Model> {
  readonly accepted: boolean;
  readonly changes: readonly FileChange[];
  readonly diagnostics: readonly WorkflowArtifactDiagnostic[];
  readonly model: Model;
}

/** Minimal T2D projection required by the source-edit proposal functions. */
export type WorkflowArtifactEditAnalysis<Model> = Pick<
  WorkflowArtifactAnalysis<Model>,
  "layout" | "model" | "diagnostics" | "sourceFields"
>;

function editDiagnostic(
  filePath: string,
  code: string,
  message: string,
  field?: string,
): WorkflowArtifactDiagnostic & { readonly field?: string } {
  return {
    code,
    severity: "error",
    filePath,
    line: 1,
    message,
    ...(field === undefined ? {} : { field }),
  };
}

function refuse<Model>(
  filePath: string,
  model: Model,
  diagnostics: readonly WorkflowArtifactDiagnostic[],
): WorkflowArtifactEditProposal<Model> {
  return {
    accepted: false,
    changes: [],
    diagnostics:
      diagnostics.length > 0
        ? diagnostics
        : [
            editDiagnostic(
              filePath,
              "EDIT_REFUSED",
              "Artifact edit was refused.",
            ),
          ],
    model,
  };
}

function makeProposal<Model>(
  filePath: string,
  source: string,
  model: Model,
  candidate: string,
): WorkflowArtifactEditProposal<Model> {
  return {
    accepted: true,
    changes:
      candidate === source
        ? []
        : [{ path: filePath, expected: source, content: candidate }],
    diagnostics: [],
    model,
  };
}

function sourceLine(
  analysis: WorkflowArtifactEditAnalysis<unknown>,
  field: WorkflowArtifactSourceField,
): SourceLine | undefined {
  return analysis.layout.lines[field.line - 1];
}

function sourceField(
  analysis: WorkflowArtifactEditAnalysis<unknown>,
  owner: "plan" | "epic",
  ownerId: string,
  name: string,
): WorkflowArtifactSourceField | undefined {
  return analysis.sourceFields?.find(
    (field) =>
      field.owner === owner && field.ownerId === ownerId && field.name === name,
  );
}

function scalarValueEdit(
  location: WorkflowArtifactSourceField,
  value: string,
): SourceEdit | undefined {
  return location.valueSpan
    ? { ...location.valueSpan, replacement: value }
    : undefined;
}

function newline(source: string): string {
  return source.includes("\r\n") ? "\r\n" : "\n";
}

function lineTerminatorEnd(source: string, line: SourceLine): number {
  if (source.startsWith("\r\n", line.span.end)) return line.span.end + 2;
  if (source.startsWith("\n", line.span.end)) return line.span.end + 1;
  return line.span.end;
}

function replaceMissingPlanStatus(
  source: string,
  analysis: WorkflowArtifactEditAnalysis<PlanModel>,
  title: WorkflowArtifactSourceField,
  value: string,
): SourceEdit | undefined {
  const line = sourceLine(analysis, title);
  if (!line) return undefined;
  const point = lineTerminatorEnd(source, line);
  return {
    start: point,
    end: point,
    replacement: `${line.indentation}status  ${value}${newline(source)}`,
  };
}

function multilineEdit(
  source: string,
  analysis: WorkflowArtifactEditAnalysis<unknown>,
  location: WorkflowArtifactSourceField,
  field: "goal" | EpicTextField,
  value: string,
): SourceEdit | undefined {
  const span = location.span;
  const line = sourceLine(analysis, location);
  if (!span || !line) return undefined;
  const eol = newline(source);
  const bodyLines = value.replace(/\r\n?/g, "\n").split("\n");
  while (bodyLines.at(-1) === "") bodyLines.pop();
  const body = bodyLines
    .map((bodyLine) =>
      bodyLine.length === 0 ? "" : `${line.indentation}    ${bodyLine}`,
    )
    .join(eol);
  return {
    start: span.start,
    end: span.end,
    replacement: body
      ? `${line.indentation}${field}${eol}${body}`
      : `${line.indentation}${field}`,
  };
}

const epicFieldRanks = epicFieldRank;

function multilineLines(name: string, value: string): readonly string[] {
  const bodyLines = value.replace(/\r\n?/g, "\n").split("\n");
  while (bodyLines.at(-1) === "") bodyLines.pop();
  return [name, ...bodyLines.map((line) => (line ? `    ${line}` : ""))];
}

function insertBeforeLaterFields(
  source: string,
  analysis: WorkflowArtifactEditAnalysis<EpicModel>,
  inserts: readonly {
    readonly rank: number;
    readonly lines: readonly string[];
  }[],
): SourceEdit[] {
  const fields = [...(analysis.sourceFields ?? [])]
    .filter(({ owner }) => owner === "epic")
    .sort((left, right) => left.line - right.line);
  const eol = newline(source);
  const atEnd: string[] = [];
  const beforeLine = new Map<number, string[]>();
  for (const insert of [...inserts].sort(
    (left, right) => left.rank - right.rank,
  )) {
    const later = fields.find(
      ({ name }) => (epicFieldRanks.get(name) ?? 0) > insert.rank,
    );
    if (!later) {
      atEnd.push(...insert.lines);
      continue;
    }
    beforeLine.set(later.line, [
      ...(beforeLine.get(later.line) ?? []),
      ...insert.lines,
    ]);
  }
  const edits: SourceEdit[] = [];
  for (const [lineNumber, lines] of beforeLine) {
    const line = analysis.layout.lines[lineNumber - 1]!;
    edits.push({
      start: line.span.start,
      end: line.span.start,
      replacement: `${lines.join(eol)}${eol}`,
    });
  }
  const appended = appendAtEnd(source, analysis.layout.lines, atEnd);
  if (appended) edits.push(appended);
  return edits;
}

function appendAtEnd(
  source: string,
  lines: readonly SourceLine[],
  insertedLines: readonly string[],
): SourceEdit | undefined {
  if (insertedLines.length === 0) return undefined;
  let last: SourceLine | undefined;
  for (const line of lines) {
    if (line.content.trim().length > 0) last = line;
  }
  if (!last) return undefined;
  const end = lineTerminatorEnd(source, last);
  const eol = newline(source);
  const hasTerminator = end > last.span.end;
  const replacement = hasTerminator
    ? `${insertedLines.join(eol)}${eol}`
    : `${eol}${insertedLines.join(eol)}`;
  return { start: end, end, replacement };
}

function relationshipValue(
  fieldName: "blocked_by" | "derives_from",
  values: readonly string[],
): Result.Result<string, string> {
  if (values.some((value) => /[\r\n]/.test(value)))
    return Result.fail(`${fieldName} entries must each be one reference.`);
  for (const value of values) {
    const parsed = parseReferenceArray(`[${value}]`);
    if (!parsed || parsed.length !== 1)
      return Result.fail(
        `${fieldName} entries must each be one qualified reference.`,
      );
  }
  return Result.succeed(values.length === 0 ? "[]" : `[${values.join(", ")}]`);
}

/** Build a codec-validated, pure FileChange proposal for one Plan source. */
export function proposePlanEdit(
  source: string,
  filePath: string,
  fields: PlanEditFields,
): WorkflowArtifactEditProposal<PlanModel> {
  const initial = analyzePlanArtifact(source, filePath);
  return proposePlanEditFromAnalysis(source, filePath, fields, initial);
}

/** Reuse a supplied T2D analysis; the source and analysis must describe the same bytes. */
export function proposePlanEditFromAnalysis(
  source: string,
  filePath: string,
  fields: PlanEditFields,
  initial: WorkflowArtifactEditAnalysis<PlanModel>,
): WorkflowArtifactEditProposal<PlanModel> {
  if (initial.diagnostics.length > 0)
    return refuse(filePath, initial.model, initial.diagnostics);
  if (
    initial.sourceFields === undefined ||
    !sourceField(initial, "plan", initial.model.id, "title") ||
    !sourceField(initial, "plan", initial.model.id, "goal")
  ) {
    return refuse(filePath, initial.model, [
      editDiagnostic(
        filePath,
        "EDIT_SOURCE_FIELDS_MISSING",
        "Plan field source metadata is unavailable; refusing the edit.",
      ),
    ]);
  }
  if (
    [fields.title, fields.status].some(
      (value) => value !== undefined && /[\r\n]/.test(value),
    )
  ) {
    return refuse(filePath, initial.model, [
      editDiagnostic(
        filePath,
        "EDIT_SCALAR_MULTILINE",
        "Plan title and status values must each stay on one line.",
      ),
    ]);
  }

  const edits: SourceEdit[] = [];
  if (fields.title !== undefined) {
    const location = sourceField(initial, "plan", initial.model.id, "title");
    const edit = location ? scalarValueEdit(location, fields.title) : undefined;
    if (edit) edits.push(edit);
  }
  if (fields.status !== undefined) {
    const location = sourceField(initial, "plan", initial.model.id, "status");
    if (location) {
      const edit = scalarValueEdit(location, fields.status);
      if (edit) edits.push(edit);
    } else {
      const title = sourceField(initial, "plan", initial.model.id, "title");
      const edit = title
        ? replaceMissingPlanStatus(source, initial, title, fields.status)
        : undefined;
      if (edit) edits.push(edit);
    }
  }
  if (fields.goal !== undefined) {
    const location = sourceField(initial, "plan", initial.model.id, "goal");
    const edit = location
      ? multilineEdit(source, initial, location, "goal", fields.goal)
      : undefined;
    if (edit) edits.push(edit);
  }

  const candidate = applySourceEdits(source, edits);
  const result = analyzePlanArtifact(candidate, filePath);
  if (result.diagnostics.length > 0)
    return refuse(filePath, initial.model, result.diagnostics);
  return makeProposal(filePath, source, result.model, candidate);
}

/**
 * Append one note to an Epic's `log.task`, creating the log when `source` is
 * undefined.
 *
 * Details: the note goes after the last line; a new log is `log <ID>` then
 * the note. The candidate is checked by the log codec, so a note earlier than
 * the last one is refused (`EPIC_NOTE_ORDER`).
 */
export function proposeEpicLogAppend(
  source: string | undefined,
  filePath: string,
  epicId: string,
  note: { readonly timestamp: string; readonly text: string },
): WorkflowArtifactEditProposal<EpicLogModel> {
  const empty: EpicLogModel = {
    kind: "epic-log",
    epicId,
    line: 1,
    filePath,
    notes: [],
  };
  if (filePath.endsWith(".log")) {
    const appended = appendLogNote(source, filePath, note);
    if (!appended.ok)
      return refuse(filePath, empty, [
        editDiagnostic(filePath, "EDIT_LOG_NOTE", appended.message),
      ]);
    return {
      accepted: true,
      changes: [
        { path: filePath, expected: source ?? null, content: appended.content },
      ],
      diagnostics: [],
      model: analyzeLogFile(appended.content, filePath).model,
    };
  }
  const noteLines = multilineLines(`note ${note.timestamp}`, note.text);
  if (/[\r\n]/.test(note.timestamp))
    return refuse(filePath, empty, [
      editDiagnostic(
        filePath,
        "EDIT_SCALAR_MULTILINE",
        "A note timestamp must stay on one line.",
      ),
    ]);
  const base =
    source === undefined
      ? `log ${epicId}\n`
      : source.length === 0 || source.endsWith("\n")
        ? source
        : `${source}\n`;
  const candidate = `${base}${noteLines.join("\n")}\n`;
  const result = analyzeEpicLogArtifact(candidate, filePath);
  if (result.diagnostics.length > 0)
    return refuse(filePath, result.model, result.diagnostics);
  return {
    accepted: true,
    changes: [{ path: filePath, expected: source ?? null, content: candidate }],
    diagnostics: [],
    model: result.model,
  };
}

/** Build a codec-validated, pure FileChange proposal for one Epic source. */
export function proposeEpicEdit(
  source: string,
  filePath: string,
  fields: EpicEditFields,
): WorkflowArtifactEditProposal<EpicModel> {
  const initial = analyzeEpicArtifact(source, filePath);
  return proposeEpicEditFromAnalysis(source, filePath, fields, initial);
}

/** Reuse a supplied T2D analysis; the source and analysis must describe the same bytes. */
export function proposeEpicEditFromAnalysis(
  source: string,
  filePath: string,
  fields: EpicEditFields,
  initial: WorkflowArtifactEditAnalysis<EpicModel>,
): WorkflowArtifactEditProposal<EpicModel> {
  if (initial.diagnostics.length > 0)
    return refuse(filePath, initial.model, initial.diagnostics);
  if (
    initial.sourceFields === undefined ||
    !sourceField(initial, "epic", initial.model.id, "title") ||
    !sourceField(initial, "epic", initial.model.id, "status")
  ) {
    return refuse(filePath, initial.model, [
      editDiagnostic(
        filePath,
        "EDIT_SOURCE_FIELDS_MISSING",
        "Epic field source metadata is unavailable; refusing the edit.",
      ),
    ]);
  }
  if (
    [fields.title, fields.status, fields.skill, fields.note?.timestamp].some(
      (value) => value !== undefined && /[\r\n]/.test(value),
    )
  ) {
    return refuse(filePath, initial.model, [
      editDiagnostic(
        filePath,
        "EDIT_SCALAR_MULTILINE",
        "Epic title, status, skill and note timestamp values must each stay on one line.",
      ),
    ]);
  }

  const edits: SourceEdit[] = [];
  const inserts: { rank: number; lines: readonly string[] }[] = [];
  const appendedFields: string[] = [];
  for (const [name, value] of [
    ["title", fields.title],
    ["status", fields.status],
  ] as const) {
    if (value === undefined) continue;
    const location = sourceField(initial, "epic", initial.model.id, name);
    const edit = location ? scalarValueEdit(location, value) : undefined;
    if (edit) edits.push(edit);
  }
  if (fields.skill !== undefined) {
    const location = sourceField(initial, "epic", initial.model.id, "skill");
    const edit = location ? scalarValueEdit(location, fields.skill) : undefined;
    if (edit) edits.push(edit);
    else if (!location)
      inserts.push({ rank: 1, lines: [`skill ${fields.skill}`] });
  }
  for (const [name, value] of [
    ["description", fields.description] as const,
    ...epicLoopTextFields.map((name) => [name, fields[name]] as const),
  ]) {
    if (value === undefined) continue;
    const location = sourceField(initial, "epic", initial.model.id, name);
    if (location) {
      const edit = multilineEdit(source, initial, location, name, value);
      if (edit) edits.push(edit);
    } else {
      inserts.push({
        rank: epicFieldRanks.get(name)!,
        lines: multilineLines(name, value),
      });
    }
  }
  if (fields.note !== undefined)
    inserts.push({
      rank: epicFieldRanks.get("note")!,
      lines: multilineLines(`note ${fields.note.timestamp}`, fields.note.text),
    });
  for (const [name, values] of [
    ["blocked_by", fields.blockedBy],
    ["derives_from", fields.derivesFrom],
  ] as const) {
    if (values === undefined) continue;
    const value = relationshipValue(name, values);
    if (Result.isFailure(value))
      return refuse(filePath, initial.model, [
        editDiagnostic(
          filePath,
          "EDIT_RELATIONSHIP_VALUE",
          value.failure,
          name,
        ),
      ]);
    const location = sourceField(initial, "epic", initial.model.id, name);
    if (location) {
      const edit = scalarValueEdit(location, value.success);
      if (edit) edits.push(edit);
    } else appendedFields.push(`${name} ${value.success}`);
  }

  if (appendedFields.length) inserts.push({ rank: 0, lines: appendedFields });
  edits.push(...insertBeforeLaterFields(source, initial, inserts));
  const candidate = applySourceEdits(source, edits);
  const result = analyzeEpicArtifact(candidate, filePath);
  if (result.diagnostics.length > 0)
    return refuse(filePath, initial.model, result.diagnostics);
  return makeProposal(filePath, source, result.model, candidate);
}
