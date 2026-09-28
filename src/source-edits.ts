export interface SourceSpan {
  readonly start: number;
  readonly end: number;
}

export interface SourceEdit extends SourceSpan {
  readonly replacement: string;
}

/** Return the content span of a one-based physical line, excluding its line ending. */
export function sourceLineSpan(
  source: string,
  lineNumber: number,
): SourceSpan | undefined {
  if (!Number.isInteger(lineNumber) || lineNumber < 1) return undefined;
  let start = 0;
  for (let currentLine = 1; currentLine < lineNumber; currentLine += 1) {
    const newline = source.indexOf("\n", start);
    if (newline < 0) return undefined;
    start = newline + 1;
  }
  if (start > source.length) return undefined;
  const newline = source.indexOf("\n", start);
  let end = newline < 0 ? source.length : newline;
  if (end > start && source[end - 1] === "\r") end -= 1;
  return { start, end };
}

/** Apply validated, non-overlapping edits from right to left so earlier offsets remain stable. */
export function applySourceEdits(
  source: string,
  edits: readonly SourceEdit[],
): string {
  const ordered = [...edits].sort(
    (left, right) => left.start - right.start || left.end - right.end,
  );
  for (let index = 0; index < ordered.length; index += 1) {
    const edit = ordered[index]!;
    if (
      !Number.isInteger(edit.start) ||
      !Number.isInteger(edit.end) ||
      edit.start < 0 ||
      edit.end < edit.start ||
      edit.end > source.length
    ) {
      throw new RangeError(
        `Source edit is outside source bounds: ${edit.start}-${edit.end}.`,
      );
    }
    const previous = ordered[index - 1];
    if (
      previous &&
      (previous.end > edit.start ||
        (previous.start === edit.start && previous.end === edit.end))
    ) {
      throw new RangeError(`Source edits overlap at offset ${edit.start}.`);
    }
  }
  let result = source;
  for (const edit of ordered.reverse()) {
    result = `${result.slice(0, edit.start)}${edit.replacement}${result.slice(edit.end)}`;
  }
  return result;
}
