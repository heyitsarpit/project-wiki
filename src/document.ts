import { parseLayout, type ParsedLayout } from "./parser.js";
import type { Diagnostic } from "./validator.js";
import { validateSpec } from "./validator.js";

export type SpecDocumentKind = "spec" | "markdown";

export interface DocumentIssue {
  readonly code:
    | "SPEC_FENCE_MISSING"
    | "SPEC_FENCE_MULTIPLE"
    | "SPEC_FENCE_UNCLOSED";
  readonly line: number;
  readonly message: string;
}

export interface SpecDocument {
  readonly kind: SpecDocumentKind;
  readonly source: string;
  readonly body: string;
  readonly prefix: string;
  readonly suffix: string;
  readonly layout: ParsedLayout;
  readonly documentIssues: readonly DocumentIssue[];
}

interface PhysicalLine {
  readonly text: string;
  readonly start: number;
  readonly next: number;
  readonly number: number;
}

function physicalLines(source: string): PhysicalLine[] {
  const lines: PhysicalLine[] = [];
  let start = 0;
  let number = 1;
  while (start < source.length) {
    const newline = source.indexOf("\n", start);
    const end = newline < 0 ? source.length : newline;
    const raw = source.slice(start, end);
    const text = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const next = newline < 0 ? source.length : newline + 1;
    lines.push({ text, start, next, number });
    start = next;
    number += 1;
  }
  if (source.length === 0 || source.endsWith("\n")) {
    lines.push({ text: "", start: source.length, next: source.length, number });
  }
  return lines;
}

function makeDocument(
  source: string,
  kind: SpecDocumentKind,
  body: string,
  prefix: string,
  suffix: string,
  lineOffset: number,
  documentIssues: readonly DocumentIssue[] = [],
  onLayoutParse?: () => void,
): SpecDocument {
  onLayoutParse?.();
  return {
    kind,
    source,
    body,
    prefix,
    suffix,
    layout: parseLayout(body, lineOffset, prefix.length),
    documentIssues,
  };
}

export function parseDocument(
  source: string,
  kind: SpecDocumentKind,
  onLayoutParse?: () => void,
): SpecDocument {
  if (kind === "spec")
    return makeDocument(source, kind, source, "", "", 0, [], onLayoutParse);

  const lines = physicalLines(source);
  const starts = lines.filter((line) => /^```spec[ \t]*$/.test(line.text));
  if (starts.length === 0) {
    return makeDocument(
      source,
      kind,
      "",
      "",
      source,
      0,
      [
        {
          code: "SPEC_FENCE_MISSING",
          line: 1,
          message: "Expected exactly one fenced `spec` block.",
        },
      ],
      onLayoutParse,
    );
  }
  if (starts.length > 1) {
    return makeDocument(
      source,
      kind,
      "",
      "",
      source,
      0,
      [
        {
          code: "SPEC_FENCE_MULTIPLE",
          line: starts[1]!.number,
          message: "Found more than one fenced `spec` block.",
        },
      ],
      onLayoutParse,
    );
  }

  const start = starts[0]!;
  const close = lines.find(
    (line) => line.start >= start.next && /^```[ \t]*$/.test(line.text),
  );
  if (!close) {
    return makeDocument(
      source,
      kind,
      "",
      "",
      source,
      start.number,
      [
        {
          code: "SPEC_FENCE_UNCLOSED",
          line: start.number,
          message: "The fenced `spec` block has no closing code fence.",
        },
      ],
      onLayoutParse,
    );
  }

  const prefix = source.slice(0, start.next);
  const suffix = source.slice(close.start);
  const body = source.slice(start.next, close.start);
  return makeDocument(
    source,
    kind,
    body,
    prefix,
    suffix,
    start.number,
    [],
    onLayoutParse,
  );
}

export function validateDocument(document: SpecDocument): {
  model: ReturnType<typeof validateSpec>["model"];
  diagnostics: Diagnostic[];
} {
  const result = validateSpec(document.layout);
  const documentDiagnostics: Diagnostic[] = document.documentIssues.map(
    (issue) => ({
      code: issue.code,
      severity: "error",
      line: issue.line,
      message: issue.message,
    }),
  );
  return {
    model: result.model,
    diagnostics: [...documentDiagnostics, ...result.diagnostics],
  };
}
