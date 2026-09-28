import { basename, extname } from "node:path";

import { analyzeSpecArtifact } from "../formatter.js";
import type { ParsedLayout, SourceLine } from "../parser.js";
import type { SpecModel } from "../spec-model.js";
import type { Diagnostic as SpecDiagnostic } from "../validator.js";
import { parseReference, parseReferenceArray } from "../spec-references.js";
import type { QualifiedReference, ReferenceContext } from "../spec-references.js";
import {
  analyzeEpicArtifact,
  analyzePhaseTasksArtifact,
  analyzePlanArtifact,
  type WorkflowArtifactDiagnostic,
} from "../workflow-artifacts.js";
import type {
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
  readonly range: DocumentRange;
}

export interface DocumentSemanticToken {
  /** Zero-based LSP line number. */
  readonly line: number;
  readonly character: number;
  readonly length: number;
  readonly type: "type" | "variable";
  readonly modifier: "declaration" | "readonly";
}

export interface DocumentAnalysisDiagnostic extends RepositoryDiagnostic {
  readonly range: DocumentRange;
  readonly severity: "error";
}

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
  hoverAt(position: DocumentPosition):
    | { readonly value: string; readonly range: DocumentRange }
    | undefined;
}

export type DocumentAnalysis = DocumentAnalysisBase &
  (
    | { readonly artifactKind: "spec"; readonly model: SpecModel }
    | { readonly artifactKind: "plan"; readonly model: PlanModel }
    | { readonly artifactKind: "epic"; readonly model: EpicModel }
    | { readonly artifactKind: "phase-tasks"; readonly model: PhaseTasksModel }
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

type ArtifactModel = SpecModel | PlanModel | EpicModel | PhaseTasksModel;

interface ArtifactCodecResult {
  readonly artifactKind: DocumentAnalysis["artifactKind"];
  readonly model: ArtifactModel;
  readonly layout: ParsedLayout;
  readonly diagnostics: readonly (SpecDiagnostic | WorkflowArtifactDiagnostic)[];
}

function analyzeArtifact(
  path: string,
  source: string,
  observer?: DocumentAnalysisObserver,
): ArtifactCodecResult {
  const extension = extname(path);
  if (extension === ".spec") {
    const result = analyzeSpecArtifact(source, {
      filePath: path,
      onLayoutParse: () => observer?.onLayoutParse?.("spec"),
      onSchemaDecode: () => observer?.onSchemaDecode?.("spec"),
    });
    return {
      artifactKind: "spec",
      model: result.model,
      layout: result.layout,
      diagnostics: result.diagnostics,
    };
  }
  if (extension === ".plan") {
    const result = analyzePlanArtifact(source, path, observer);
    return {
      artifactKind: "plan",
      model: result.model,
      layout: result.layout,
      diagnostics: result.diagnostics,
    };
  }
  if (extension === ".task" && basename(path) === "epic.task") {
    const result = analyzeEpicArtifact(source, path, observer);
    return {
      artifactKind: "epic",
      model: result.model,
      layout: result.layout,
      diagnostics: result.diagnostics,
    };
  }
  if (extension === ".task") {
    const result = analyzePhaseTasksArtifact(source, path, observer);
    return {
      artifactKind: "phase-tasks",
      model: result.model,
      layout: result.layout,
      diagnostics: result.diagnostics,
    };
  }
  throw new Error(`Unsupported workflow document path: ${path}`);
}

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
    header === "document"
      ? "spec"
      : header === "artifact"
        ? undefined
        : header;
  const heading = prefix
    ? new RegExp(
        `^${prefix}\\s+(${escapeRegExp(identifier)})(?![A-Za-z0-9_-])`,
      )
    : new RegExp(`^(${escapeRegExp(identifier)})(?![A-Za-z0-9_-])`);
  const match = heading.exec(line.content);
  if (!match) return undefined;
  const startCharacter = line.indentation.length + match.index + match[0].length - identifier.length;
  return {
    start: { line: line.number - 1, character: startCharacter },
    end: {
      line: line.number - 1,
      character: startCharacter + identifier.length,
    },
  };
}

function declarationsFor(
  artifact: ArtifactCodecResult,
): DocumentSymbol[] {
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
  }
}

interface AdmittedReference {
  readonly line: number;
  readonly value: string;
}

function workflowReferences(
  references: readonly WorkflowReference[],
): AdmittedReference[] {
  return references.map(({ value, line }) => ({ value, line }));
}

function specReferenceLines(model: SpecModel): AdmittedReference[] {
  const references: AdmittedReference[] = model.references.map(
    ({ target: value, line }) => ({ value, line }),
  );
  const derivedTargets = new Set(model.header.derivesFrom);
  if (derivedTargets.size === 0) return references;
  const includeLines = (node: SpecModel["roots"][number], lines: Set<number>) => {
    lines.add(node.line);
    for (const child of node.children) includeLines(child, lines);
  };
  for (const root of model.roots) {
    if (!/^derives_from(?:\s|$)/.test(root.content.trim())) continue;
    const lines = new Set<number>();
    includeLines(root, lines);
    for (const line of lines) {
      const sourceLine = model.lines[line - 1];
      if (!sourceLine) continue;
      const tokens = sourceLine.content.match(/@(?:spec|plan|task)\.[A-Za-z][A-Za-z0-9_.-]*/g) ?? [];
      for (const value of tokens)
        if (derivedTargets.has(value)) references.push({ value, line });
    }
  }
  return references;
}

function admittedReferences(artifact: ArtifactCodecResult): AdmittedReference[] {
  switch (artifact.artifactKind) {
    case "spec":
      return specReferenceLines(artifact.model as SpecModel);
    case "plan":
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

function referencesFor(artifact: ArtifactCodecResult): DocumentReference[] {
  const context = referenceContext(artifact);
  const references: DocumentReference[] = [];
  const tokenPattern = /@(?:spec|plan|task)\.[A-Za-z][A-Za-z0-9_-]*\.\{[^{}]*\}|@[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z][A-Za-z0-9_-]*)*/g;
  const seenRanges = new Set<string>();
  for (const admitted of admittedReferences(artifact)) {
    const line = artifact.layout.lines[admitted.line - 1];
    if (!line) continue;
    for (const match of line.content.matchAll(tokenPattern)) {
      const value = match[0];
      const candidates = value.includes(".{")
        ? parseReferenceArray(value, context) ?? []
        : [parseReference(value, context)].filter(
            (reference): reference is QualifiedReference => reference !== undefined,
          );
      if (!candidates.some(({ target }) => target === admitted.value)) continue;
      const startCharacter = line.indentation.length + match.index;
      const range = {
        start: { line: line.number - 1, character: startCharacter },
        end: { line: line.number - 1, character: startCharacter + value.length },
      };
      const key = `${line.number}:${range.start.character}:${range.end.character}`;
      if (seenRanges.has(key)) continue;
      seenRanges.add(key);
      references.push({
        value,
        scope: value.startsWith("@spec.") || value.startsWith("@plan.") || value.startsWith("@task.")
          ? "qualified"
          : "local",
        target: candidates.find(({ target }) => target === admitted.value)!,
        sourceLine: line.number,
        range,
      });
    }
  }
  return references;
}

function sourcePosition(
  layout: ParsedLayout,
  offset: number | undefined,
  lineNumber: number,
  end: boolean,
): DocumentPosition {
  const sourceLine = layout.lines.find(
    (line) => offset !== undefined && offset >= line.span.start && offset <= line.span.end,
  ) ?? layout.lines[lineNumber - 1];
  if (!sourceLine) return { line: Math.max(0, lineNumber - 1), character: 0 };
  const character =
    offset === undefined
      ? end
        ? sourceLine.indentation.length + sourceLine.content.length
        : 0
      : Math.max(0, Math.min(offset - sourceLine.span.start, sourceLine.span.end - sourceLine.span.start));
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
      if (diagnostics.some(({ line, code }) => line === issue.line && code.startsWith("SYNTAX_")))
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
  position: DocumentPosition,
): { readonly value: string; readonly range: DocumentRange } | undefined {
  const contains = (range: DocumentRange) =>
    position.line === range.start.line &&
    position.character >= range.start.character &&
    position.character < range.end.character;
  const declaration = declarations.find(({ range }) => contains(range));
  if (declaration) return { value: declaration.id, range: declaration.range };
  const reference = references.find(({ range }) => contains(range));
  return reference
    ? { value: reference.value, range: reference.range }
    : undefined;
}

function createDocumentAnalysis(
  input: DocumentAnalysisInput,
  observer?: DocumentAnalysisObserver,
): DocumentAnalysis {
  const artifact = analyzeArtifact(input.path, input.source, observer);
  const declarations = declarationsFor(artifact);
  const references = referencesFor(artifact);
  const semanticTokens: DocumentSemanticToken[] = [
    ...declarations.map(({ range }) => ({
      line: range.start.line,
      character: range.start.character,
      length: range.end.character - range.start.character,
      type: "type" as const,
      modifier: "declaration" as const,
    })),
    ...references.map(({ range }) => ({
      line: range.start.line,
      character: range.start.character,
      length: range.end.character - range.start.character,
      type: "variable" as const,
      modifier: "readonly" as const,
    })),
  ].sort((left, right) => left.line - right.line || left.character - right.character);
  const diagnostics = diagnosticsFor(artifact, input.path);
  const analysis = {
    ...input,
    artifactKind: artifact.artifactKind,
    model: artifact.model,
    layout: artifact.layout,
    declarations,
    references,
    semanticTokens,
    diagnostics,
    hoverAt: (position: DocumentPosition) =>
      hoverAt(declarations, references, position),
  } as DocumentAnalysis;
  observer?.onAnalysis?.(analysis);
  return analysis;
}

/** Owns the single T2D artifact-codec analysis reused by server-side editor features. */
export class WorkflowDocumentAnalysisService {
  private readonly byUri = new Map<
    string,
    { readonly path: string; readonly version: number | undefined; readonly source: string; readonly analysis: DocumentAnalysis }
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
