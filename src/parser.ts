import type { SpecFile } from "./language/generated/ast.js";
import { createCodeSpecServices } from "./language/code-spec-module.js";

export interface SourceLine {
  readonly number: number;
  readonly indentation: string;
  readonly content: string;
}

export interface SyntaxIssue {
  readonly kind: "lexer" | "parser";
  readonly line: number;
  readonly message: string;
}

export interface ParsedLayout {
  readonly source: string;
  readonly lines: readonly SourceLine[];
  readonly syntaxIssues: readonly SyntaxIssue[];
}

const services = createCodeSpecServices();

export function parseLayout(source: string, lineOffset = 0): ParsedLayout {
  const parseInput = source.endsWith("\n") ? source : `${source}\n`;
  const result = services.parser.LangiumParser.parse<SpecFile>(parseInput);
  const lines = result.value.lines.map((line, index) => ({
    number: index + 1 + lineOffset,
    indentation: line.indentation ?? "",
    content: line.content ?? "",
  }));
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

  return { source, lines, syntaxIssues };
}
