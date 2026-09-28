import type { ParsedLayout } from "../parser.js";
import {
  parseQualifiedReference,
  type QualifiedReference,
} from "../spec-references.js";

export interface QualifiedReferenceToken {
  readonly reference: QualifiedReference;
  /** One-based line number. */
  readonly line: number;
  readonly startCharacter: number;
  readonly endCharacter: number;
}

/** Find validated @references within the existing parser's physical-line model. */
export function qualifiedReferenceTokens(
  layout: ParsedLayout,
): QualifiedReferenceToken[] {
  const result: QualifiedReferenceToken[] = [];
  const pattern = /@[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z][A-Za-z0-9_-]*)*/g;

  for (const line of layout.lines) {
    for (const match of line.content.matchAll(pattern)) {
      const value = match[0];
      const nextCharacter = line.content[match.index + value.length];
      if (nextCharacter && /[A-Za-z0-9_.-]/.test(nextCharacter)) continue;

      const reference = parseQualifiedReference(value);
      if (!reference) continue;
      const startCharacter = line.indentation.length + match.index;
      result.push({
        reference,
        line: line.number,
        startCharacter,
        endCharacter: startCharacter + value.length,
      });
    }
  }

  return result;
}
