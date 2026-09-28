import type { SpecFile } from "./language/generated/ast.js";
import { createCodeSpecServices } from "./language/code-spec-module.js";

export interface SourceLine {
  readonly number: number;
  readonly indentation: string;
  readonly content: string;
  readonly span: SourceSpan;
  readonly contentSpan: SourceSpan;
}

export interface SourceSpan {
  readonly start: number;
  readonly end: number;
}

export interface SyntaxIssue {
  readonly kind: "lexer" | "parser";
  readonly line: number;
  readonly message: string;
}

export interface ParsedLayout {
  readonly source: string;
  readonly sourceOffset: number;
  readonly lines: readonly SourceLine[];
  readonly syntaxIssues: readonly SyntaxIssue[];
}

const services = createCodeSpecServices();

export function parseLayout(
  source: string,
  lineOffset = 0,
  sourceOffset = 0,
): ParsedLayout {
  const parseInput = source.endsWith("\n") ? source : `${source}\n`;
  const result = services.parser.LangiumParser.parse<SpecFile>(parseInput);
  const lines = result.value.lines.map((line, index) => {
    const indentation = line.indentation ?? "";
    const start = line.$cstNode?.offset ?? 0;
    let end = Math.min(line.$cstNode?.end ?? start, source.length);
    while (end > start && /[\r\n]/.test(source[end - 1]!)) end -= 1;
    return {
      number: index + 1 + lineOffset,
      indentation,
      content: line.content ?? "",
      span: { start: sourceOffset + start, end: sourceOffset + end },
      contentSpan: {
        start: sourceOffset + start + indentation.length,
        end: sourceOffset + end,
      },
    };
  });
  const syntaxIssues: SyntaxIssue[] = [
    ...result.lexerErrors.map((error) => ({
      kind: "lexer" as const,
      line: (error.line ?? 1) + lineOffset,
      message: error.message,
    })),
    ...result.parserErrors.map((error) => ({
      kind: "parser" as const,
      line: (error.token.startLine ?? 1) + lineOffset,
      message: error.message,
    })),
  ];

  return { source, sourceOffset, lines, syntaxIssues };
}
