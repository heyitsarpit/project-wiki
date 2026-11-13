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

/** One physical line as the grammar reports it: its indentation, its content, and its extent. */
interface TokenizedLine {
  readonly indentation?: string;
  readonly content?: string;
  readonly start: number;
  readonly end: number;
}

interface TokenizedLayout {
  readonly lines: readonly TokenizedLine[];
  readonly syntaxIssues: SyntaxIssue[];
}

// Created on first use: text with no tab and no carriage return never needs the grammar.
let services: ReturnType<typeof createCodeSpecServices> | undefined;

function grammarLayout(parseInput: string): TokenizedLayout {
  services ??= createCodeSpecServices();
  const result = services.parser.LangiumParser.parse<SpecFile>(parseInput);
  return {
    lines: result.value.lines.map((line) => ({
      indentation: line.indentation,
      content: line.content,
      start: line.$cstNode?.offset ?? 0,
      end: line.$cstNode?.end ?? line.$cstNode?.offset ?? 0,
    })),
    syntaxIssues: [
      ...result.lexerErrors.map((error) => ({
        kind: "lexer" as const,
        line: error.line ?? 1,
        message: error.message,
      })),
      ...result.parserErrors.map((error) => ({
        kind: "parser" as const,
        line: error.token.startLine ?? 1,
        message: error.message,
      })),
    ],
  };
}

/**
 * The layout of text with no tab and no carriage return, without the grammar. Such text tokenizes
 * exactly into one indentation run (spaces), one content run (the rest of the line), and one
 * newline per line, so the grammar's result is known: no issues, and each line spans from its
 * first character through its newline. The input always ends with a newline. Other text goes to
 * the grammar, which owns every issue report.
 */
function cleanLayout(parseInput: string): TokenizedLayout | undefined {
  if (parseInput.includes("\t") || parseInput.includes("\r")) return undefined;
  const lines: TokenizedLine[] = [];
  let start = 0;
  while (start < parseInput.length) {
    const newline = parseInput.indexOf("\n", start);
    let indentation = start;
    while (indentation < newline && parseInput.charCodeAt(indentation) === 32)
      indentation += 1;
    lines.push({
      indentation: parseInput.slice(start, indentation),
      content: parseInput.slice(indentation, newline),
      start,
      end: newline + 1,
    });
    start = newline + 1;
  }
  return { lines, syntaxIssues: [] };
}

export function parseLayout(
  source: string,
  lineOffset = 0,
  sourceOffset = 0,
): ParsedLayout {
  const parseInput = source.endsWith("\n") ? source : `${source}\n`;
  const { lines: tokenized, syntaxIssues } =
    cleanLayout(parseInput) ?? grammarLayout(parseInput);
  const lines = tokenized.map((line, index) => {
    const indentation = line.indentation ?? "";
    const start = line.start;
    let end = Math.min(line.end, source.length);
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
  return {
    source,
    sourceOffset,
    lines,
    syntaxIssues: syntaxIssues.map((issue) => ({ ...issue, line: issue.line + lineOffset })),
  };
}

/** @internal The grammar's own layout for any text, for differential tests of the fast path. */
export function parseLayoutWithGrammar(source: string): ParsedLayout {
  const parseInput = source.endsWith("\n") ? source : `${source}\n`;
  const { lines: tokenized, syntaxIssues } = grammarLayout(parseInput);
  return {
    source,
    sourceOffset: 0,
    lines: tokenized.map((line, index) => {
      const indentation = line.indentation ?? "";
      let end = Math.min(line.end, source.length);
      while (end > line.start && /[\r\n]/.test(source[end - 1]!)) end -= 1;
      return {
        number: index + 1,
        indentation,
        content: line.content ?? "",
        span: { start: line.start, end },
        contentSpan: { start: line.start + indentation.length, end },
      };
    }),
    syntaxIssues,
  };
}
