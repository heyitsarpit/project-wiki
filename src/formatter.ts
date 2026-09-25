import { parseLayout, type ParsedLayout } from "./parser.js";

export class SpecSyntaxError extends Error {
  constructor(readonly issues: ParsedLayout["syntaxIssues"]) {
    super("Cannot format a Spec with lexer or parser errors.");
    this.name = "SpecSyntaxError";
  }
}

export function formatLayout(layout: ParsedLayout): string {
  const lines = layout.lines.map((line) => `${line.indentation}${line.content.trimEnd()}`.trimEnd());
  while (lines.length && !lines[0]!.trim()) lines.shift();
  while (lines.length && !lines.at(-1)!.trim()) lines.pop();
  return `${lines.join("\n")}\n`;
}

export function formatSpec(source: string): string {
  const layout = parseLayout(source);
  if (layout.syntaxIssues.length) throw new SpecSyntaxError(layout.syntaxIssues);
  return formatLayout(layout);
}
