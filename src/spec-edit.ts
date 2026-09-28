import type {
  SpecArtifactAnalysis,
  SpecDocumentAnalysis,
} from "./formatter.js";
import type { SpecModel, SpecLineNode } from "./spec-model.js";
import type { SourceEdit } from "./source-edits.js";
import { applySourceEdits } from "./source-edits.js";
import { parseQualifiedReference } from "./spec-references.js";
import type { WorkflowArtifactCodecAnalysis } from "./workflow-codec-analysis.js";

export interface SpecMetadataEdit {
  readonly status?: string;
  readonly basis?: string;
  readonly location?: string;
  readonly realizedBy?: string;
  readonly derivesFrom?: readonly string[];
  readonly provides?: string;
}

export interface SpecEditDiagnostic {
  readonly code: string;
  readonly line: number;
  readonly message: string;
}

export interface ProposedSpecMetadataEdit {
  readonly kind: "proposed";
  /** Complete proposed document bytes, including a Markdown fence when present. */
  readonly content: string;
  /** Source edits are relative to the complete source document. */
  readonly sourceEdits: readonly SourceEdit[];
  readonly diagnostics: readonly [];
}

export interface RefusedSpecMetadataEdit {
  readonly kind: "refused";
  /** Refusals deliberately contain no source edits or proposed content. */
  readonly sourceEdits: readonly [];
  readonly diagnostics: readonly SpecEditDiagnostic[];
}

export type SpecMetadataEditProposal =
  | ProposedSpecMetadataEdit
  | RefusedSpecMetadataEdit;

export type SpecMetadataEditAnalysis =
  | SpecArtifactAnalysis
  | SpecDocumentAnalysis
  | WorkflowArtifactCodecAnalysis;

const metadataKeys = {
  status: "status",
  basis: "basis",
  location: "location",
  realizedBy: "realized_by",
  derivesFrom: "derives_from",
  provides: "provides",
} as const;

type MetadataEditKey = keyof typeof metadataKeys;

function isMetadataEditKey(value: string): value is MetadataEditKey {
  return Object.hasOwn(metadataKeys, value);
}

function documentSource(analysis: SpecMetadataEditAnalysis): string {
  return "document" in analysis
    ? analysis.document.source
    : analysis.layout.source;
}

function specModel(analysis: SpecMetadataEditAnalysis): SpecModel | undefined {
  if ("artifactKind" in analysis) {
    if (analysis.artifactKind !== "spec" || !("header" in analysis.model))
      return undefined;
    return analysis.model as SpecModel;
  }
  return analysis.model;
}

function nodeField(node: SpecLineNode): string | undefined {
  return /^([A-Za-z][A-Za-z0-9_-]*)(?:\s|$)/.exec(node.content)?.[1];
}

function lineEnd(source: string, offset: number): string {
  if (source.startsWith("\r\n", offset)) return "\r\n";
  if (source.startsWith("\n", offset)) return "\n";
  const newline = /\r\n|\n/.exec(source);
  return newline?.[0] ?? "\n";
}

function lastLineEnd(node: SpecLineNode): number | undefined {
  const lastChild = node.children.at(-1);
  if (lastChild) return lastLineEnd(lastChild);
  return node.span?.end;
}

function refused(
  diagnostics: readonly SpecEditDiagnostic[],
): RefusedSpecMetadataEdit {
  return { kind: "refused", sourceEdits: [], diagnostics };
}

function currentAnalysisDiagnostics(
  analysis: SpecMetadataEditAnalysis,
): SpecEditDiagnostic[] {
  const diagnostics = analysis.diagnostics.map(({ code, line, message }) => ({
    code,
    line,
    message,
  }));
  for (const issue of analysis.layout.syntaxIssues) {
    if (
      !diagnostics.some(
        (item) =>
          item.line === issue.line &&
          item.message === issue.message &&
          item.code ===
            (issue.kind === "lexer" ? "SYNTAX_LEXER" : "SYNTAX_PARSER"),
      )
    ) {
      diagnostics.push({
        code: issue.kind === "lexer" ? "SYNTAX_LEXER" : "SYNTAX_PARSER",
        line: issue.line,
        message: issue.message,
      });
    }
  }
  return diagnostics;
}

function scalarValue(
  key: MetadataEditKey,
  value: string,
): SpecEditDiagnostic | undefined {
  if (!value.trim() || /[\r\n]/.test(value)) {
    return {
      code: "SPEC_EDIT_VALUE",
      line: 1,
      message: `${metadataKeys[key]} must be a non-empty single-line value.`,
    };
  }
  if (
    key === "status" &&
    !["proposed", "accepted", "superseded"].includes(value)
  ) {
    return {
      code: "SPEC_EDIT_VALUE",
      line: 1,
      message: "status must be proposed, accepted, or superseded.",
    };
  }
  return undefined;
}

function derivesFromValue(values: readonly string[]): {
  readonly value: string;
  readonly diagnostic?: SpecEditDiagnostic;
} {
  for (const target of values) {
    if (typeof target !== "string") {
      return {
        value: "",
        diagnostic: {
          code: "SPEC_EDIT_REFERENCE",
          line: 1,
          message: "derives_from entries must be strings.",
        },
      };
    }
    const reference = parseQualifiedReference(target);
    if (
      !reference ||
      (reference.artifactKind !== "plan" && reference.artifactKind !== "task")
    ) {
      return {
        value: "",
        diagnostic: {
          code: "SPEC_EDIT_REFERENCE",
          line: 1,
          message: `derives_from target ${target} must be a qualified @plan or @task reference.`,
        },
      };
    }
  }
  return { value: `[${values.join(", ")}]` };
}

function contentEdit(
  source: string,
  node: SpecLineNode,
  key: MetadataEditKey,
  value: string,
): SourceEdit | SpecEditDiagnostic | undefined {
  const span = node.span;
  const contentSpan = node.contentSpan;
  if (
    !span ||
    !contentSpan ||
    span.start < 0 ||
    contentSpan.start < span.start ||
    contentSpan.end > span.end ||
    span.end > source.length
  ) {
    return {
      code: "SPEC_EDIT_SOURCE_SPAN",
      line: node.line,
      message: `T2D source span is unavailable for ${metadataKeys[key]}.`,
    };
  }

  const authoredLine = source.slice(contentSpan.start, contentSpan.end);
  const prefix = /^([A-Za-z][A-Za-z0-9_-]*[ \t]+)/.exec(authoredLine)?.[1];
  if (!prefix) {
    return {
      code: "SPEC_EDIT_SOURCE_SPAN",
      line: node.line,
      message: `Cannot locate the authored value span for ${metadataKeys[key]}.`,
    };
  }
  const indentation = source.slice(span.start, contentSpan.start);
  const finalChildEnd = lastLineEnd(node);
  const end = finalChildEnd ?? span.end;
  const replacement = `${indentation}${prefix}${value}`;
  if (source.slice(span.start, end) === replacement) return undefined;
  return { start: span.start, end, replacement };
}

/**
 * Build a source-only proposal for editing top-level Spec metadata. The caller owns
 * repository admission, graph validation, locking, and writing; this function consumes
 * the existing T2D analysis and its original-source spans.
 */
export function proposeSpecMetadataEdit(
  analysis: SpecMetadataEditAnalysis,
  patch: SpecMetadataEdit,
): SpecMetadataEditProposal {
  const model = specModel(analysis);
  if (!model) {
    return refused([
      {
        code: "SPEC_EDIT_ARTIFACT",
        line: 1,
        message: "Spec metadata edits require a T2D Spec artifact analysis.",
      },
    ]);
  }
  const analysisErrors = currentAnalysisDiagnostics(analysis);
  if (analysisErrors.length) return refused(analysisErrors);

  const patchKeys = Object.keys(patch);
  const invalidKeys = patchKeys.filter((key) => !isMetadataEditKey(key));
  if (invalidKeys.length) {
    return refused(
      invalidKeys.map((key) => ({
        code: "SPEC_EDIT_FIELD",
        line: 1,
        message: `Unsupported Spec metadata field ${key}.`,
      })),
    );
  }
  if (patchKeys.length === 0) {
    return refused([
      {
        code: "SPEC_EDIT_EMPTY",
        line: 1,
        message: "Provide at least one Spec metadata field to edit.",
      },
    ]);
  }

  const source = documentSource(analysis);
  const values = new Map<MetadataEditKey, string>();
  const valueDiagnostics: SpecEditDiagnostic[] = [];
  for (const [unknownKey, unknownValue] of Object.entries(patch)) {
    if (unknownValue === undefined) continue;
    if (!isMetadataEditKey(unknownKey)) continue;
    if (unknownKey === "derivesFrom") {
      if (!Array.isArray(unknownValue)) {
        valueDiagnostics.push({
          code: "SPEC_EDIT_VALUE",
          line: 1,
          message: "derivesFrom must be an ordered array of references.",
        });
        continue;
      }
      const parsed = derivesFromValue(unknownValue);
      if (parsed.diagnostic) valueDiagnostics.push(parsed.diagnostic);
      else values.set(unknownKey, parsed.value);
      continue;
    }
    if (typeof unknownValue !== "string") {
      valueDiagnostics.push({
        code: "SPEC_EDIT_VALUE",
        line: 1,
        message: `${metadataKeys[unknownKey]} must be a string value.`,
      });
      continue;
    }
    const diagnostic = scalarValue(unknownKey, unknownValue);
    if (diagnostic) valueDiagnostics.push(diagnostic);
    else values.set(unknownKey, unknownValue);
  }
  if (valueDiagnostics.length) return refused(valueDiagnostics);
  if (values.size === 0) {
    return refused([
      {
        code: "SPEC_EDIT_EMPTY",
        line: 1,
        message: "Provide at least one Spec metadata field to edit.",
      },
    ]);
  }

  const edits: SourceEdit[] = [];
  const missing: { readonly key: MetadataEditKey; readonly value: string }[] =
    [];
  for (const [key, value] of values) {
    const field = metadataKeys[key];
    const nodes = model.roots.filter((root) => nodeField(root) === field);
    if (nodes.length > 1) {
      return refused([
        {
          code: "SPEC_EDIT_DUPLICATE_FIELD",
          line: nodes[1]!.line,
          message: `Cannot edit duplicate top-level ${field} fields.`,
        },
      ]);
    }
    const node = nodes[0];
    if (!node) {
      if (key === "status" || key === "basis" || key === "location") {
        return refused([
          {
            code: "SPEC_EDIT_MISSING_FIELD",
            line: 1,
            message: `Required top-level ${field} field is missing.`,
          },
        ]);
      }
      missing.push({ key, value });
      continue;
    }

    const edit = contentEdit(source, node, key, value);
    if (edit && "code" in edit) return refused([edit]);
    if (edit) edits.push(edit);
  }

  if (missing.length) {
    const metadataNames = new Set<string>(Object.values(metadataKeys));
    const metadataNodes = model.roots.filter((root) => {
      const field = nodeField(root);
      return field !== undefined && metadataNames.has(field);
    });
    const anchor = metadataNodes.at(-1);
    const anchorEnd = anchor ? lastLineEnd(anchor) : undefined;
    if (!anchor || anchorEnd === undefined || anchorEnd > source.length) {
      return refused([
        {
          code: "SPEC_EDIT_SOURCE_SPAN",
          line: anchor?.line ?? 1,
          message: "T2D source span is unavailable for metadata insertion.",
        },
      ]);
    }
    const ending = lineEnd(source, anchorEnd);
    const inserted = missing
      .map(({ key, value }) => `${metadataKeys[key]} ${value}`)
      .join(ending);
    edits.push({
      start: anchorEnd,
      end: anchorEnd,
      replacement: `${ending}${inserted}`,
    });
  }

  try {
    return {
      kind: "proposed",
      content: applySourceEdits(source, edits),
      sourceEdits: edits.sort((left, right) => left.start - right.start),
      diagnostics: [],
    };
  } catch (error) {
    return refused([
      {
        code: "SPEC_EDIT_SOURCE_SPAN",
        line: 1,
        message:
          error instanceof Error
            ? error.message
            : "Cannot apply Spec metadata source edits.",
      },
    ]);
  }
}
