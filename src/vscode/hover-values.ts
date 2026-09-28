import type {
  DocumentAnalysis,
  DocumentPosition,
  DocumentRange,
} from "./document-analysis.js";

export const openEndedStatusHoverConstraint =
  "Status is non-empty text. The model does not define a finite list of status values.";

export interface OpenEndedStatusHoverField {
  readonly artifact: "Plan" | "Epic";
  readonly value: string;
  readonly range: DocumentRange;
}

/** Locate a free-form Plan or Epic status field in the shared document analysis. */
export function openEndedStatusHoverFieldAt(
  analysis: DocumentAnalysis,
  position: DocumentPosition,
): OpenEndedStatusHoverField | undefined {
  if (analysis.artifactKind !== "plan" && analysis.artifactKind !== "epic")
    return undefined;

  const line = analysis.layout.lines[position.line];
  if (!line || line.indentation.length !== 4) return undefined;
  const match = /^status(?:([ \t]+)(.*))?$/.exec(line.content);
  if (!match) return undefined;

  const keyStart = line.indentation.length;
  const value = match[2] ?? "";
  const valueStart = keyStart + "status".length + (match[1]?.length ?? 0);
  const endCharacter = valueStart + value.length;
  if (position.character < keyStart || position.character > endCharacter)
    return undefined;

  return {
    artifact: analysis.artifactKind === "plan" ? "Plan" : "Epic",
    value,
    range: {
      start: { line: position.line, character: keyStart },
      end: { line: position.line, character: endCharacter },
    },
  };
}

/** Render free-form text without allowing embedded backticks to close its code span. */
export function markdownCodeSpan(value: string): string {
  const longestBacktickRun = Array.from(
    value.matchAll(/`+/g),
    ([run]) => run.length,
  ).reduce((longest, match) => Math.max(longest, match), 0);
  const delimiter = "`".repeat(longestBacktickRun + 1);
  const padding = value.startsWith(" ") || value.endsWith(" ") ? " " : "";
  return `${delimiter}${padding}${value}${padding}${delimiter}`;
}

export function formatOpenEndedStatusHover(
  artifact: "Plan" | "Epic",
  value: string,
): string {
  return `**${artifact} status**\n\n${openEndedStatusHoverConstraint}\n\nCurrent value: ${markdownCodeSpan(value || "(empty)")}.`;
}
