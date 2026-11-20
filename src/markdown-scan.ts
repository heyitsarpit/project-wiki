/**
 * Line scanning shared by every reader of prose: fenced code, inline code spans and HTML comments.
 *
 * Details: prose links and tags are read only outside all three, by the same rules everywhere.
 */

/** The `[start, end)` columns of the inline code spans of one line. */
export function codeSpanRanges(text: string): [number, number][] {
  const ranges: [number, number][] = [];
  if (!text.includes("`")) return ranges;
  const runs = [...text.matchAll(/`+/g)];
  for (let index = 0; index < runs.length; index += 1) {
    const start = runs[index]!;
    if (text[start.index - 1] === "\\") continue;
    const endIndex = runs.findIndex(
      (run, candidate) => candidate > index && run[0] === start[0],
    );
    if (endIndex < 0) continue;
    const end = runs[endIndex]!;
    ranges.push([start.index, end.index + end[0].length]);
    index = endIndex;
  }
  return ranges;
}

/**
 * The `[start, end)` columns of one line that prose readers skip: inline code spans and HTML comments.
 *
 * Details: a comment that opens on the line and does not close runs to the end of the line. A `-->`
 * with no `<!--` before it is prose, unless `inComment` says an earlier line left a comment open:
 * then it closes that comment and hides what precedes it. {@link proseLines} tracks that state.
 */
export function hiddenRanges(
  text: string,
  inComment = false,
): [number, number][] {
  return scanHidden(text, inComment).ranges;
}

function scanHidden(
  text: string,
  inComment = false,
): {
  readonly ranges: [number, number][];
  readonly open: boolean;
} {
  const ranges = codeSpanRanges(text);
  let unclosed = false;
  let masked = text;
  for (const [start, end] of ranges)
    masked = masked.slice(0, start) + " ".repeat(end - start) + masked.slice(end);
  let at = 0;
  const close = masked.indexOf("-->");
  const open = masked.indexOf("<!--");
  if (inComment && close >= 0 && (open < 0 || close < open)) {
    ranges.push([0, close + 3]);
    at = close + 3;
  }
  while (at < masked.length) {
    const from = masked.indexOf("<!--", at);
    if (from < 0) break;
    const to = masked.indexOf("-->", from + 4);
    ranges.push([from, to < 0 ? masked.length : to + 3]);
    if (to < 0) {
      unclosed = true;
      break;
    }
    at = to + 3;
  }
  const merged: [number, number][] = [];
  for (const range of ranges.sort((left, right) => left[0] - right[0])) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([...range]);
  }
  return { ranges: merged, open: unclosed };
}

/** One line with its inline code spans and HTML comments blanked, so columns stay where they were. */
export function withoutCodeSpans(text: string, inComment = false): string {
  let prose = text;
  for (const [start, end] of hiddenRanges(text, inComment))
    prose = prose.slice(0, start) + " ".repeat(end - start) + prose.slice(end);
  return prose;
}

/**
 * Whether each line is inside a fence (or is one) or inside a multi-line HTML comment: backtick or
 * tilde fences, indented, any length of three or more. The lines a comment opens and closes on stay
 * unfenced; {@link maskedLines} blanks their commented part.
 */
export function fencedLines(lines: readonly string[]): boolean[] {
  return scanLines(lines).fenced;
}

/**
 * Each line with its inline code spans and HTML comments blanked, the way every prose reader sees it.
 *
 * Details: the comment state runs across lines, so a `-->` hides what precedes it only on the line
 * that closes a comment an earlier line opened; any other `-->` is prose.
 */
export function maskedLines(lines: readonly string[]): string[] {
  const closing = closingLines(lines);
  return lines.map((line, index) => withoutCodeSpans(line, closing[index]));
}

/** Whether each line closes a multi-line HTML comment that an earlier line opened. */
export function closingLines(lines: readonly string[]): boolean[] {
  return scanLines(lines).closing;
}

function scanLines(lines: readonly string[]): {
  readonly fenced: boolean[];
  readonly closing: boolean[];
} {
  let fence: string | undefined;
  let comment = false;
  const closing: boolean[] = [];
  const fenced = lines.map((line, index) => {
    closing[index] = false;
    if (comment) {
      const close = line.indexOf("-->");
      if (close < 0) return true;
      closing[index] = true;
      comment = opensComment(line.slice(close + 3));
      return false;
    }
    const fenceMatch = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (
        fenceMatch &&
        fenceMatch[1]!.startsWith(fence) &&
        !fenceMatch[2]!.trim()
      )
        fence = undefined;
      return true;
    }
    if (fenceMatch) {
      fence = fenceMatch[1]!;
      return true;
    }
    comment = opensComment(line);
    return false;
  });
  return { fenced, closing };
}

/** Whether a line leaves an HTML comment open: its last `<!--`, outside code spans, has no `-->` after it. */
function opensComment(line: string): boolean {
  // Called with no comment open, so a line without `<!--` cannot leave one open.
  if (!line.includes("<!--")) return false;
  return scanHidden(line).open;
}

/** The characters of a slug, as a regular-expression class body: Unicode letters, marks and digits, `_` and `-`. */
export const slugCharacters = String.raw`\p{L}\p{M}\p{N}_-`;

/** GitHub-style heading slug: lowercase, punctuation dropped, Unicode letters and digits kept, spaces to hyphens. */
export function headingSlug(heading: string): string {
  return heading
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}_\- ]/gu, "")
    .replace(/ /g, "-");
}
