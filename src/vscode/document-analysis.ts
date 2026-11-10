import type { ParsedLayout, SourceLine } from "../parser.js";
import { TaskStatusSchema } from "../workflow-schema.js";
import type { SpecModel } from "../spec-model.js";
import {
  expandReferenceArraySyntax,
  parseReference,
  parseReferenceArray,
  parseReferenceArrayPrefix,
} from "../spec-references.js";
import type {
  QualifiedReference,
  ReferenceContext,
} from "../spec-references.js";
import {
  analyzeWorkflowDocumentArtifact,
  type WorkflowArtifactCodecAnalysis,
} from "../workflow-codec-analysis.js";
import type {
  EpicLogModel,
  EpicModel,
  PhaseTasksModel,
  PlanModel,
} from "../workflow-schema.js";
import type { WorkflowReference } from "../workflow-schema.js";
import type { RepositoryDiagnostic } from "../repository-discovery.js";

export interface DocumentPosition {
  readonly line: number;
  readonly character: number;
}

export interface DocumentRange {
  readonly start: DocumentPosition;
  readonly end: DocumentPosition;
}

export interface DocumentSymbol {
  readonly id: string;
  readonly kind: string;
  /** One-based model line, matching the artifact codec. */
  readonly sourceLine: number;
  readonly range: DocumentRange;
}

export interface DocumentReference {
  readonly value: string;
  readonly scope: "local" | "qualified";
  readonly target: QualifiedReference;
  readonly sourceLine: number;
  /** Member range for a brace group, or the full token range for a scalar reference. */
  readonly range: DocumentRange;
  /** Full source range for the parsed reference syntax token; it may span lines. */
  readonly syntaxRange: DocumentRange;
  /** Line-local spans used to apply semantic highlighting to the syntax token. */
  readonly syntaxRanges: readonly DocumentRange[];
}

export interface DocumentSemanticToken {
  /** Zero-based LSP line number. */
  readonly line: number;
  readonly character: number;
  readonly length: number;
  readonly type: "type" | "workflowReference";
  readonly modifier: "declaration" | "readonly";
}

export interface DocumentAnalysisDiagnostic extends RepositoryDiagnostic {
  readonly range: DocumentRange;
  readonly severity: "error";
}

export type DocumentHoverTarget =
  | {
      readonly kind: "declaration";
      readonly value: string;
      readonly range: DocumentRange;
    }
  | {
      readonly kind: "reference";
      readonly value: string;
      readonly range: DocumentRange;
      readonly reference: DocumentReference;
    }
  | {
      readonly kind: "enum";
      readonly value: string;
      readonly range: DocumentRange;
      readonly documentation: string;
    };

interface DocumentAnalysisBase {
  readonly uri: string;
  /** Repository-relative POSIX path. */
  readonly path: string;
  /** VS Code document version; undefined means an unopened source snapshot. */
  readonly version: number | undefined;
  readonly source: string;
  readonly layout: ParsedLayout;
  readonly declarations: readonly DocumentSymbol[];
  readonly references: readonly DocumentReference[];
  readonly semanticTokens: readonly DocumentSemanticToken[];
  readonly diagnostics: readonly DocumentAnalysisDiagnostic[];
  hoverAt(position: DocumentPosition): DocumentHoverTarget | undefined;
  contentForDeclaration(declaration: DocumentSymbol): string | undefined;
}

export type DocumentAnalysis = DocumentAnalysisBase &
  (
    | { readonly artifactKind: "spec"; readonly model: SpecModel }
    | { readonly artifactKind: "plan"; readonly model: PlanModel }
    | { readonly artifactKind: "epic"; readonly model: EpicModel }
    | { readonly artifactKind: "phase-tasks"; readonly model: PhaseTasksModel }
    | { readonly artifactKind: "epic-log"; readonly model: EpicLogModel }
  );

export interface DocumentAnalysisInput {
  readonly uri: string;
  readonly path: string;
  readonly version: number | undefined;
  readonly source: string;
}

export interface DocumentAnalysisObserver {
  readonly onLayoutParse?: (
    kind: "spec" | "plan" | "epic" | "phase-tasks",
  ) => void;
  readonly onSchemaDecode?: (
    kind: "spec" | "plan" | "epic" | "phase-tasks",
  ) => void;
  readonly onAnalysis?: (analysis: DocumentAnalysis) => void;
}

type ArtifactCodecResult = WorkflowArtifactCodecAnalysis;

const taskStatusHelp = [
  "Task status values",
  "",
  "- `draft` — being prepared",
  "- `open` — not started, readiness depends on dependencies",
  "- `in_progress` — active",
  "- `review` — awaiting review",
  "- `done` — complete",
  "- `tombstone` — deleted but retained for references/cleanup",
].join("\n");

const taskPriorityHelp = [
  "Task priority (least to most urgent)",
  "",
  "`low` → `medium` → `high` → `max`",
].join("\n");

const specStatusHelp = [
  "Spec status values",
  "",
  "- `proposed` — under consideration",
  "- `accepted` — adopted/current",
  "- `superseded` — replaced by a newer spec",
].join("\n");

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function identifierRange(
  line: SourceLine,
  identifier: string,
  header: "artifact" | "document" | "plan" | "epic" | "phase" = "artifact",
): DocumentRange | undefined {
  if (!identifier) return undefined;
  const prefix =
    header === "document" ? "spec" : header === "artifact" ? undefined : header;
  const heading = prefix
    ? new RegExp(`^${prefix}\\s+(${escapeRegExp(identifier)})(?![A-Za-z0-9_-])`)
    : new RegExp(`^(${escapeRegExp(identifier)})(?![A-Za-z0-9_-])`);
  const match = heading.exec(line.content);
  if (!match) return undefined;
  const startCharacter =
    line.indentation.length + match.index + match[0].length - identifier.length;
  return {
    start: { line: line.number - 1, character: startCharacter },
    end: {
      line: line.number - 1,
      character: startCharacter + identifier.length,
    },
  };
}

function declarationsFor(artifact: ArtifactCodecResult): DocumentSymbol[] {
  const result: DocumentSymbol[] = [];
  const add = (
    id: string,
    kind: string,
    lineNumber: number,
    header: "artifact" | "document" | "plan" | "epic" | "phase" = "artifact",
  ): void => {
    const line = artifact.layout.lines[lineNumber - 1];
    const range = line && identifierRange(line, id, header);
    if (range) result.push({ id, kind, sourceLine: lineNumber, range });
  };

  switch (artifact.artifactKind) {
    case "spec": {
      const model = artifact.model as SpecModel;
      const header = artifact.layout.lines.find((line) =>
        new RegExp(`^spec\\s+${escapeRegExp(model.name)}$`).test(
          line.content.trim(),
        ),
      );
      if (header) add(model.name, "spec", header.number, "document");
      for (const declaration of model.declarations)
        add(declaration.id, declaration.kind, declaration.line);
      break;
    }
    case "plan": {
      const model = artifact.model as PlanModel;
      add(model.id, "plan", model.line, "plan");
      for (const [kind, objects] of [
        ["outcome", model.outcomes],
        ["decision", model.decisions],
        ["constraint", model.constraints],
        ["question", model.questions],
        ["verification", model.verification],
      ] as const) {
        for (const object of objects) add(object.id, kind, object.line);
      }
      break;
    }
    case "epic": {
      const model = artifact.model as EpicModel;
      add(model.id, "epic", model.line, "epic");
      break;
    }
    case "phase-tasks": {
      const model = artifact.model as PhaseTasksModel;
      add(model.id, "phase", model.line, "phase");
      for (const task of model.tasks) add(task.id, "task", task.line);
      break;
    }
  }
  return result;
}

interface DocumentEnumValue {
  readonly value: string;
  readonly range: DocumentRange;
  readonly documentation: string;
}

function enumValueRange(
  line: SourceLine,
  field: "status" | "priority",
  value: string,
): DocumentRange | undefined {
  const match = new RegExp(
    `^${field}\\s+(${escapeRegExp(value)})(?=\\s*$)`,
  ).exec(line.content);
  if (!match) return undefined;
  const startCharacter =
    line.indentation.length + match.index + match[0].length - value.length;
  return {
    start: { line: line.number - 1, character: startCharacter },
    end: { line: line.number - 1, character: startCharacter + value.length },
  };
}

function enumValuesFor(artifact: ArtifactCodecResult): DocumentEnumValue[] {
  const values: DocumentEnumValue[] = [];
  if (artifact.artifactKind === "spec") {
    const model = artifact.model as SpecModel;
    for (const status of model.header.status) {
      if (
        status !== "proposed" &&
        status !== "accepted" &&
        status !== "superseded"
      )
        continue;
      for (const root of model.roots) {
        const line = artifact.layout.lines[root.line - 1];
        const range = line && enumValueRange(line, "status", status);
        if (range)
          values.push({ value: status, range, documentation: specStatusHelp });
      }
    }
    return values;
  }

  if (artifact.artifactKind !== "phase-tasks") return values;

  const model = artifact.model as PhaseTasksModel;
  for (const task of model.tasks) {
    const heading = artifact.layout.lines[task.line - 1];
    if (!heading) continue;
    for (const line of artifact.layout.lines.slice(task.line)) {
      if (
        line.content.trim() &&
        line.indentation.length <= heading.indentation.length
      ) {
        break;
      }
      if (line.indentation.length !== heading.indentation.length + 4) continue;
      if (
        (TaskStatusSchema.literals as readonly string[]).includes(task.status)
      ) {
        const range = enumValueRange(line, "status", task.status);
        if (range)
          values.push({
            value: task.status,
            range,
            documentation: taskStatusHelp,
          });
      }
      const range = enumValueRange(line, "priority", task.priority);
      if (range)
        values.push({
          value: task.priority,
          range,
          documentation: taskPriorityHelp,
        });
    }
  }
  return values;
}

function contentForDeclaration(
  layout: ParsedLayout,
  declaration: DocumentSymbol,
): string | undefined {
  const startIndex = layout.lines.findIndex(
    ({ number }) => number === declaration.sourceLine,
  );
  if (startIndex < 0) return undefined;
  const first = layout.lines[startIndex]!;
  let endIndex = startIndex + 1;
  for (let index = startIndex + 1; index < layout.lines.length; index += 1) {
    const line = layout.lines[index]!;
    if (!line.content.trim()) {
      endIndex = index + 1;
      continue;
    }
    if (line.indentation.length <= first.indentation.length) break;
    endIndex = index + 1;
  }
  const last = layout.lines[endIndex - 1] ?? first;
  const startOffset = first.span.start - layout.sourceOffset;
  const endOffset = last.span.end - layout.sourceOffset;
  return layout.source.slice(startOffset, endOffset);
}

function referenceContext(artifact: ArtifactCodecResult): ReferenceContext {
  switch (artifact.artifactKind) {
    case "spec":
      return {
        artifactKind: "spec",
        artifactId: (artifact.model as SpecModel).name,
      };
    case "plan":
      return {
        artifactKind: "plan",
        artifactId: (artifact.model as PlanModel).id,
      };
    case "epic":
      return {
        artifactKind: "task",
        artifactId: (artifact.model as EpicModel).id,
      };
    case "phase-tasks":
      return {
        artifactKind: "task",
        artifactId: (artifact.model as PhaseTasksModel).epicId,
      };
    case "epic-log":
      return {
        artifactKind: "task",
        artifactId: (artifact.model as EpicLogModel).epicId,
      };
  }
}

interface AdmittedReference {
  readonly line: number;
  readonly value: string;
  readonly field?: string;
}

function workflowReferences(
  references: readonly WorkflowReference[],
): AdmittedReference[] {
  return references.map(({ value, line }) => ({ value, line }));
}

function coverageReferenceLine(
  model: SpecModel,
  line: number,
  field: string,
  value: string,
): number | undefined {
  if (field !== "enforced_by" && field !== "proven_by" && field !== "open_by") {
    return undefined;
  }

  const context: ReferenceContext = {
    artifactKind: "spec",
    artifactId: model.name,
  };
  const coverage = model.roots.find(
    (node) => node.content.trim() === "coverage",
  );
  const row = coverage?.children.find((node) => node.line === line);
  const fieldNode = row?.children.find((node) => {
    const match = /^([A-Za-z][A-Za-z0-9_-]*)(?:\s+(.*))?$/.exec(node.content);
    if (!match || match[1] !== field) return false;
    const references =
      field === "enforced_by"
        ? (parseReferenceArrayPrefix(match[2] ?? "", context)?.references ?? [])
        : (parseReferenceArray(match[2] ?? "", context) ?? []);
    return references.some((reference) => reference.target === value);
  });
  return fieldNode?.line;
}

function specReferenceLines(model: SpecModel): AdmittedReference[] {
  const references: AdmittedReference[] = model.references.map(
    ({ target: value, line, field }) => ({
      value,
      line:
        field === undefined
          ? line
          : (coverageReferenceLine(model, line, field, value) ?? line),
      field,
    }),
  );
  const derivedTargets = new Set(model.header.derivesFrom);
  for (const root of model.roots) {
    const field = /^derives_from\s+(.+)$/.exec(root.content.trim());
    if (!field) continue;
    for (const reference of parseReferenceArray(field[1]!) ?? []) {
      if (derivedTargets.has(reference.target)) {
        references.push({
          value: reference.target,
          line: root.line,
          field: "derives_from",
        });
      }
    }
  }
  return references;
}

function admittedReferences(
  artifact: ArtifactCodecResult,
): AdmittedReference[] {
  switch (artifact.artifactKind) {
    case "spec":
      return specReferenceLines(artifact.model as SpecModel);
    case "plan":
    case "epic-log":
      return [];
    case "epic": {
      const model = artifact.model as EpicModel;
      return workflowReferences([...model.blockedBy, ...model.derivesFrom]);
    }
    case "phase-tasks": {
      const model = artifact.model as PhaseTasksModel;
      return model.tasks.flatMap((task) =>
        workflowReferences([
          ...task.parent,
          ...task.blockedBy,
          ...task.derivesFrom,
          ...task.satisfies,
        ]),
      );
    }
  }
}

interface ReferenceSyntaxSpan {
  readonly value: string;
  /** Character offset relative to SourceLine.content. */
  readonly startCharacter: number;
  readonly segments?: readonly ReferenceSyntaxSegment[];
}

interface ReferenceSyntaxSegment {
  readonly line: SourceLine;
  readonly valueStart: number;
  readonly valueEnd: number;
  readonly startCharacter: number;
}

interface LocatedReferenceSyntax {
  readonly line: SourceLine;
  readonly syntax: ReferenceSyntaxSpan;
}

const referenceTokenPattern =
  /@(?:spec|plan|task)\.[A-Za-z][A-Za-z0-9_-]*\.\{[^{}]*\}|@[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z][A-Za-z0-9_-]*)*/g;

function arraySyntaxSpan(
  value: string,
  context: ReferenceContext,
  allowSuffix: boolean,
  baseCharacter: number,
): ReferenceSyntaxSpan | undefined {
  const leadingWhitespace = /^\s*/.exec(value)?.[0].length ?? 0;
  const remaining = value.slice(leadingWhitespace);
  const match =
    /^(\[[^\]]*\]|@(?:spec|plan|task)\.[A-Za-z][A-Za-z0-9_-]*\.\{[^{}]*\})/.exec(
      remaining,
    );
  if (!match) return undefined;
  const syntax = match[1]!;
  const parsed = allowSuffix
    ? parseReferenceArrayPrefix(value, context)
    : remaining.slice(syntax.length).trim() === ""
      ? parseReferenceArray(syntax, context)
      : undefined;
  return parsed
    ? { value: syntax, startCharacter: baseCharacter + leadingWhitespace }
    : undefined;
}

function specReferenceSyntax(
  line: SourceLine,
  field: string,
  context: ReferenceContext,
): ReferenceSyntaxSpan | undefined {
  if (field === "coverage") {
    const match =
      /^(@(?:spec\.[A-Za-z][A-Za-z0-9_-]*\.)?(?:FB|RK|ST|R|Q|I|A|T)\d+)(?=\s|$)/.exec(
        line.content,
      );
    if (!match || !parseReference(match[1]!, context)) return undefined;
    return { value: match[1]!, startCharacter: line.indentation.length };
  }
  if (field === "invariant citation") {
    const match = /\[[^\]]*\]\s*$/.exec(line.content);
    if (!match || !parseReferenceArray(match[0]!.trim(), context))
      return undefined;
    return {
      value: match[0]!.trim(),
      startCharacter: line.indentation.length + match.index,
    };
  }
  const fieldMatch = new RegExp(`^${escapeRegExp(field)}\\s+`).exec(
    line.content,
  );
  if (!fieldMatch) return undefined;
  const valueOffset = fieldMatch[0].length;
  return arraySyntaxSpan(
    line.content.slice(valueOffset),
    context,
    field === "enforced_by",
    line.indentation.length + valueOffset,
  );
}

function workflowReferenceSyntax(
  line: SourceLine,
  lines: readonly SourceLine[],
): LocatedReferenceSyntax[] {
  const field = /^[A-Za-z][A-Za-z0-9_-]*\s+/.exec(line.content);
  if (!field) return [];
  const valueOffset = field[0].length;
  const fieldValue = line.content.slice(valueOffset);
  const fieldLines = [line];
  if (fieldValue.includes("[") && !fieldValue.includes("]")) {
    const lineIndex = lines.findIndex(({ number }) => number === line.number);
    if (lineIndex < 0) return [];
    for (const continuation of lines.slice(lineIndex + 1)) {
      fieldLines.push(continuation);
      if (continuation.content.includes("]")) break;
    }
    if (!fieldLines.at(-1)?.content.includes("]")) return [];
  }

  const values = fieldLines.map((sourceLine, index) =>
    index === 0 ? sourceLine.content.slice(valueOffset) : sourceLine.content,
  );
  if (!expandReferenceArraySyntax(values.join(" "))) return [];

  if (fieldLines.length === 1) {
    return [
      {
        line,
        syntax: {
          value: values[0]!,
          startCharacter: line.indentation.length + valueOffset,
        },
      },
    ];
  }

  let valueStart = 0;
  const segments = fieldLines.map((sourceLine, index) => {
    const value = values[index]!;
    const segment = {
      line: sourceLine,
      valueStart,
      valueEnd: valueStart + value.length,
      startCharacter:
        sourceLine.indentation.length + (index === 0 ? valueOffset : 0),
    };
    valueStart = segment.valueEnd + 1;
    return segment;
  });
  return [
    {
      line,
      syntax: {
        value: values.join("\n"),
        startCharacter: line.indentation.length + valueOffset,
        segments,
      },
    },
  ];
}

function syntaxPosition(
  syntax: ReferenceSyntaxSpan,
  line: SourceLine,
  offset: number,
  end: boolean,
): DocumentPosition {
  const segments = syntax.segments;
  if (!segments) {
    return {
      line: line.number - 1,
      character: syntax.startCharacter + offset,
    };
  }

  for (const segment of segments) {
    if (
      offset >= segment.valueStart &&
      (offset < segment.valueEnd || (end && offset === segment.valueEnd))
    ) {
      return {
        line: segment.line.number - 1,
        character: segment.startCharacter + offset - segment.valueStart,
      };
    }
  }
  if (end) {
    const previous = segments.find(({ valueEnd }) => valueEnd === offset);
    if (previous) {
      return {
        line: previous.line.number - 1,
        character:
          previous.startCharacter + previous.valueEnd - previous.valueStart,
      };
    }
  }
  const next = segments.find(({ valueStart }) => valueStart === offset);
  if (next) {
    return {
      line: next.line.number - 1,
      character: next.startCharacter,
    };
  }
  let previous: ReferenceSyntaxSegment | undefined;
  let following: ReferenceSyntaxSegment | undefined;
  for (const segment of segments) {
    if (segment.valueEnd < offset) previous = segment;
    if (segment.valueStart > offset) {
      following = segment;
      break;
    }
  }
  if (end && previous) {
    return {
      line: previous.line.number - 1,
      character:
        previous.startCharacter + previous.valueEnd - previous.valueStart,
    };
  }
  if (following) {
    return {
      line: following.line.number - 1,
      character: following.startCharacter,
    };
  }
  return { line: line.number - 1, character: syntax.startCharacter };
}

function syntaxRange(
  syntax: ReferenceSyntaxSpan,
  line: SourceLine,
  start: number,
  length: number,
): DocumentRange {
  return {
    start: syntaxPosition(syntax, line, start, false),
    end: syntaxPosition(syntax, line, start + length, true),
  };
}

function syntaxSegmentRanges(
  syntax: ReferenceSyntaxSpan,
  line: SourceLine,
  start: number,
  length: number,
): DocumentRange[] {
  if (!syntax.segments) return [syntaxRange(syntax, line, start, length)];
  const end = start + length;
  return syntax.segments.flatMap((segment) => {
    const segmentStart = Math.max(start, segment.valueStart);
    const segmentEnd = Math.min(end, segment.valueEnd);
    return segmentStart < segmentEnd
      ? [syntaxRange(syntax, line, segmentStart, segmentEnd - segmentStart)]
      : [];
  });
}

function referencesInSyntax(
  line: SourceLine,
  syntax: ReferenceSyntaxSpan,
  context: ReferenceContext,
  admittedTargets?: ReadonlySet<string>,
): DocumentReference[] {
  const references: DocumentReference[] = [];
  for (const match of syntax.value.matchAll(referenceTokenPattern)) {
    const value = match[0];
    const matchRange = syntaxRange(syntax, line, match.index, value.length);
    const targets = value.includes(".{")
      ? (parseReferenceArray(value, context) ?? [])
      : [parseReference(value, context)].filter(
          (reference): reference is QualifiedReference =>
            reference !== undefined,
        );
    const group =
      /^(@(?:spec|plan|task)\.[A-Za-z][A-Za-z0-9_-]*)\.\{([^{}]*)\}$/.exec(
        value,
      );
    const members = group?.[2]?.split(",").map((member) => member.trim());
    for (const [index, target] of targets.entries()) {
      if (admittedTargets && !admittedTargets.has(target.target)) continue;
      const member = members?.[index];
      const rawMembers = group?.[2]?.split(",");
      const rawMember = rawMembers?.[index];
      const memberOffset =
        group && rawMember
          ? group[1]!.length +
            2 +
            rawMembers!
              .slice(0, index)
              .reduce((offset, item) => offset + item.length + 1, 0) +
            rawMember.length -
            rawMember.trimStart().length
          : 0;
      const range =
        group && member
          ? syntaxRange(syntax, line, match.index + memberOffset, member.length)
          : matchRange;
      const syntaxRanges = syntaxSegmentRanges(
        syntax,
        line,
        match.index,
        value.length,
      );
      references.push({
        value: target.target,
        scope:
          value.startsWith("@spec.") ||
          value.startsWith("@plan.") ||
          value.startsWith("@task.")
            ? "qualified"
            : "local",
        target,
        sourceLine: range.start.line + 1,
        range,
        syntaxRange: matchRange,
        syntaxRanges,
      });
    }
  }
  return references;
}

/** Editor-only mentions do not add relationship edges or contract obligations. */
function proseReferencesFor(
  artifact: ArtifactCodecResult,
): DocumentReference[] {
  const context = referenceContext(artifact);
  const references: DocumentReference[] = [];
  let fence: { marker: string; length: number } | undefined;
  for (const line of artifact.layout.lines) {
    const text = line.content;
    const fenceMatch = /^\s*(`{3,}|~{3,})(.*)$/.exec(text);
    if (fence) {
      if (
        fenceMatch &&
        fenceMatch[1]![0] === fence.marker &&
        fenceMatch[1]!.length >= fence.length &&
        !fenceMatch[2]!.trim()
      ) {
        fence = undefined;
      }
      continue;
    }
    if (fenceMatch) {
      fence = { marker: fenceMatch[1]![0]!, length: fenceMatch[1]!.length };
      continue;
    }
    // Blank paired code spans while preserving UTF-16 positions for editor ranges.
    let prose = text;
    const runs = [...text.matchAll(/`+/g)];
    for (let index = 0; index < runs.length; index++) {
      const start = runs[index]!;
      if (text[start.index! - 1] === "\\") continue;
      const endIndex = runs.findIndex(
        (run, candidate) =>
          candidate > index && run[0].length === start[0].length,
      );
      if (endIndex < 0) continue;
      const end = runs[endIndex]!;
      const until = end.index! + end[0].length;
      prose =
        prose.slice(0, start.index) +
        " ".repeat(until - start.index!) +
        prose.slice(until);
      index = endIndex;
    }
    for (const match of prose.matchAll(referenceTokenPattern)) {
      const before = prose[match.index! - 1];
      if (before && /[\w@\\]/.test(before)) continue;
      references.push(
        ...referencesInSyntax(
          line,
          {
            value: match[0],
            startCharacter: line.indentation.length + match.index!,
          },
          context,
        ),
      );
    }
  }
  return references;
}

function referencesFor(artifact: ArtifactCodecResult): DocumentReference[] {
  const context = referenceContext(artifact);
  const admittedByLine = new Map<number, AdmittedReference[]>();
  for (const admitted of admittedReferences(artifact)) {
    admittedByLine.set(admitted.line, [
      ...(admittedByLine.get(admitted.line) ?? []),
      admitted,
    ]);
  }
  const references: DocumentReference[] = [];
  const seen = new Set<string>();
  for (const [lineNumber, admitted] of admittedByLine) {
    const line = artifact.layout.lines[lineNumber - 1];
    if (!line) continue;
    const targets = new Set(admitted.map(({ value }) => value));
    const fields = new Set(admitted.map(({ field }) => field));
    const locatedSyntaxes =
      artifact.artifactKind === "spec"
        ? [...fields].flatMap((field) => {
            if (!field) return [];
            const syntax = specReferenceSyntax(line, field, context);
            return syntax ? [{ line, syntax }] : [];
          })
        : workflowReferenceSyntax(line, artifact.layout.lines);
    for (const { line: syntaxLine, syntax } of locatedSyntaxes) {
      for (const reference of referencesInSyntax(
        syntaxLine,
        syntax,
        context,
        targets,
      )) {
        const key = `${reference.target.target}:${reference.range.start.line}:${reference.range.start.character}:${reference.range.end.character}`;
        if (seen.has(key)) continue;
        seen.add(key);
        references.push(reference);
      }
    }
  }
  for (const reference of proseReferencesFor(artifact)) {
    const key = `${reference.target.target}:${reference.range.start.line}:${reference.range.start.character}:${reference.range.end.character}`;
    if (seen.has(key)) continue;
    seen.add(key);
    references.push(reference);
  }
  return references.sort(
    (left, right) =>
      left.range.start.line - right.range.start.line ||
      left.range.start.character - right.range.start.character,
  );
}

function sourcePosition(
  layout: ParsedLayout,
  offset: number | undefined,
  lineNumber: number,
  end: boolean,
): DocumentPosition {
  const sourceLine =
    layout.lines.find(
      (line) =>
        offset !== undefined &&
        offset >= line.span.start &&
        offset <= line.span.end,
    ) ?? layout.lines[lineNumber - 1];
  if (!sourceLine) return { line: Math.max(0, lineNumber - 1), character: 0 };
  const character =
    offset === undefined
      ? end
        ? sourceLine.indentation.length + sourceLine.content.length
        : 0
      : Math.max(
          0,
          Math.min(
            offset - sourceLine.span.start,
            sourceLine.span.end - sourceLine.span.start,
          ),
        );
  return { line: sourceLine.number - 1, character };
}

function diagnosticsFor(
  artifact: ArtifactCodecResult,
  path: string,
): DocumentAnalysisDiagnostic[] {
  const diagnostics = artifact.diagnostics.map((diagnostic) => ({
    code: diagnostic.code,
    filePath: path,
    line: diagnostic.line,
    message: diagnostic.message,
    ...("start" in diagnostic && diagnostic.start !== undefined
      ? { start: diagnostic.start }
      : {}),
    ...("end" in diagnostic && diagnostic.end !== undefined
      ? { end: diagnostic.end }
      : {}),
  }));
  if (artifact.artifactKind === "spec") {
    for (const issue of artifact.layout.syntaxIssues) {
      if (
        diagnostics.some(
          ({ line, code }) => line === issue.line && code.startsWith("SYNTAX_"),
        )
      )
        continue;
      diagnostics.push({
        code: issue.kind === "lexer" ? "SYNTAX_LEXER" : "SYNTAX_PARSER",
        filePath: path,
        line: issue.line,
        message: issue.message,
      });
    }
  }
  return diagnostics.map((diagnostic) => {
    const start = sourcePosition(
      artifact.layout,
      diagnostic.start,
      diagnostic.line,
      false,
    );
    const end = sourcePosition(
      artifact.layout,
      diagnostic.end,
      diagnostic.line,
      true,
    );
    return { ...diagnostic, severity: "error" as const, range: { start, end } };
  });
}

function hoverAt(
  declarations: readonly DocumentSymbol[],
  references: readonly DocumentReference[],
  enumValues: readonly DocumentEnumValue[],
  position: DocumentPosition,
): DocumentHoverTarget | undefined {
  const contains = (range: DocumentRange) =>
    position.line === range.start.line &&
    position.character >= range.start.character &&
    position.character < range.end.character;
  const enumValue = enumValues.find(({ range }) => contains(range));
  if (enumValue) return { kind: "enum", ...enumValue };
  const declaration = declarations.find(({ range }) => contains(range));
  if (declaration)
    return {
      kind: "declaration",
      value: declaration.id,
      range: declaration.range,
    };
  const reference = references.find(({ range }) => contains(range));
  return reference
    ? {
        kind: "reference",
        value: reference.value,
        range: reference.range,
        reference,
      }
    : undefined;
}

function createDocumentAnalysis(
  input: DocumentAnalysisInput,
  observer?: DocumentAnalysisObserver,
): DocumentAnalysis {
  const artifact = analyzeWorkflowDocumentArtifact(
    input.path,
    input.source,
    observer,
    input.uri,
  );
  const declarations = declarationsFor(artifact);
  const references = referencesFor(artifact);
  const enumValues = enumValuesFor(artifact);
  const referenceSyntaxRanges = new Map<string, DocumentRange>();
  for (const reference of references) {
    for (const range of reference.syntaxRanges) {
      const { start, end } = range;
      referenceSyntaxRanges.set(
        `${start.line}:${start.character}:${end.line}:${end.character}`,
        range,
      );
    }
  }
  const semanticTokens: DocumentSemanticToken[] = [
    ...declarations.map(({ range }) => ({
      line: range.start.line,
      character: range.start.character,
      length: range.end.character - range.start.character,
      type: "type" as const,
      modifier: "declaration" as const,
    })),
    ...[...referenceSyntaxRanges.values()].map((range) => ({
      line: range.start.line,
      character: range.start.character,
      length: range.end.character - range.start.character,
      type: "workflowReference" as const,
      modifier: "readonly" as const,
    })),
  ].sort(
    (left, right) => left.line - right.line || left.character - right.character,
  );
  const diagnostics = diagnosticsFor(artifact, input.path);
  const layout = structuredClone(artifact.layout);
  const analysis = {
    ...input,
    artifactKind: artifact.artifactKind,
    // Keep the shared codec cache private: editor consumers receive detached model/layout
    // values so mutating a DocumentAnalysis cannot alter a later checked discovery.
    model: structuredClone(artifact.model),
    layout,
    declarations,
    references,
    semanticTokens,
    diagnostics,
    hoverAt: (position: DocumentPosition) =>
      hoverAt(declarations, references, enumValues, position),
    contentForDeclaration: (declaration: DocumentSymbol) =>
      contentForDeclaration(layout, declaration),
  } as DocumentAnalysis;
  observer?.onAnalysis?.(analysis);
  return analysis;
}

/** Owns the single T2D artifact-codec analysis reused by server-side editor features. */
export class WorkflowDocumentAnalysisService {
  private readonly byUri = new Map<
    string,
    {
      readonly path: string;
      readonly version: number | undefined;
      readonly source: string;
      readonly analysis: DocumentAnalysis;
    }
  >();

  constructor(private readonly observer?: DocumentAnalysisObserver) {}

  analyze(input: DocumentAnalysisInput): DocumentAnalysis {
    const cached = this.byUri.get(input.uri);
    if (
      cached &&
      cached.path === input.path &&
      cached.version === input.version &&
      cached.source === input.source
    ) {
      return cached.analysis;
    }
    const analysis = createDocumentAnalysis(input, this.observer);
    this.byUri.set(input.uri, { ...input, analysis });
    return analysis;
  }

  invalidate(uri: string): void {
    this.byUri.delete(uri);
  }

  clear(): void {
    this.byUri.clear();
  }
}

const sharedServices = new WeakMap<object, WorkflowDocumentAnalysisService>();

/** Reuse one server-owned analysis cache across its validation and LSP providers. */
export function workflowDocumentAnalysisService(
  owner: object,
): WorkflowDocumentAnalysisService {
  let service = sharedServices.get(owner);
  if (!service) {
    service = new WorkflowDocumentAnalysisService();
    sharedServices.set(owner, service);
  }
  return service;
}

/** Keep only references accepted by the current artifact context for existing definition tests. */
