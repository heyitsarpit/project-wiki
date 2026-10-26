interface MarkdownLine {
  readonly content: string;
  readonly ending: string;
}

interface TableCells {
  readonly cells: readonly string[];
  readonly indentation: string;
  readonly hasPipe: boolean;
}

export interface MarkdownTableRow {
  readonly line: number;
  readonly text: string;
  /** Trimmed cell contents; empty for the delimiter row. */
  readonly cells: readonly string[];
}

function splitLines(source: string): MarkdownLine[] {
  const lines: MarkdownLine[] = [];
  let start = 0;
  while (start < source.length) {
    let end = start;
    while (end < source.length && source[end] !== "\n" && source[end] !== "\r")
      end += 1;
    const ending =
      source[end] === "\r" && source[end + 1] === "\n"
        ? "\r\n"
        : (source[end] ?? "");
    lines.push({ content: source.slice(start, end), ending });
    start = end + ending.length;
  }
  return lines;
}

function backtickRunEnd(value: string, start: number): number {
  let end = start + 1;
  while (value[end] === "`") end += 1;
  return end;
}

function matchingBacktickRun(
  value: string,
  start: number,
  length: number,
): number | undefined {
  let index = start + length;
  while (index < value.length) {
    if (value[index] !== "`") {
      index += 1;
      continue;
    }
    const end = backtickRunEnd(value, index);
    if (end - index === length) return index;
    index = end;
  }
  return undefined;
}

function parseTableCells(line: string): TableCells | undefined {
  const indentation = /^ */.exec(line)![0];
  if (indentation.length > 3) return undefined;
  const content = line.slice(indentation.length).trimEnd();
  if (!content) return undefined;

  const cells: string[] = [];
  const pipePositions: number[] = [];
  let cell = "";
  let index = 0;
  while (index < content.length) {
    const character = content[index]!;
    if (character === "\\") {
      cell += character;
      if (index + 1 < content.length) cell += content[index + 1]!;
      index += 2;
      continue;
    }
    if (character === "`") {
      const end = backtickRunEnd(content, index);
      const closing = matchingBacktickRun(content, index, end - index);
      if (closing !== undefined) {
        const closingEnd = backtickRunEnd(content, closing);
        cell += content.slice(index, closingEnd);
        index = closingEnd;
        continue;
      }
      cell += content.slice(index, end);
      index = end;
      continue;
    }
    if (character === "|") {
      cells.push(cell.trim());
      cell = "";
      pipePositions.push(index);
      index += 1;
      continue;
    }
    cell += character;
    index += 1;
  }
  cells.push(cell.trim());
  if (pipePositions[0] === 0) cells.shift();
  if (pipePositions.at(-1) === content.length - 1) cells.pop();
  if (cells.length === 0) return undefined;
  return { cells, indentation, hasPipe: pipePositions.length > 0 };
}

function separatorAlignment(
  cell: string,
): "left" | "center" | "right" | "none" | undefined {
  const trimmed = cell.trim();
  const match = /^(:)?-+(:)?$/.exec(trimmed);
  if (!match) return undefined;
  if (match[1] && match[2]) return "center";
  if (match[1]) return "left";
  if (match[2]) return "right";
  return "none";
}

function codeLines(lines: readonly MarkdownLine[]): readonly boolean[] {
  const inside = Array<boolean>(lines.length).fill(false);
  let fence:
    | { readonly character: string; readonly length: number }
    | undefined;
  let indentedCode = false;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!.content;
    if (fence) {
      inside[index] = true;
      const closing = new RegExp(
        `^ {0,3}${fence.character}{${fence.length},}[\\t ]*$`,
      );
      if (closing.test(line)) fence = undefined;
      continue;
    }

    if (indentedCode) {
      if (!line.trim()) {
        inside[index] = true;
        continue;
      }
      if (/^(?: {4}|\t)/.test(line)) {
        inside[index] = true;
        continue;
      }
      indentedCode = false;
    }
    if (/^(?: {4}|\t)/.test(line)) {
      inside[index] = true;
      indentedCode = true;
      continue;
    }

    const opening = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!opening) continue;
    const marker = opening[1]!;
    if (marker[0] === "`" && opening[2]!.includes("`")) continue;
    inside[index] = true;
    fence = { character: marker[0]!, length: marker.length };
  }

  return inside;
}

function tableAt(
  lines: readonly MarkdownLine[],
  code: readonly boolean[],
  start: number,
):
  | {
      readonly end: number;
      readonly widths: readonly number[];
      readonly alignments: readonly ("left" | "center" | "right" | "none")[];
    }
  | undefined {
  const header = parseTableCells(lines[start]!.content);
  const separator = lines[start + 1];
  if (!header || !separator || code[start] || code[start + 1]) return undefined;
  const delimiter = parseTableCells(separator.content);
  if (
    !delimiter ||
    (!header.hasPipe && !delimiter.hasPipe) ||
    header.cells.length !== delimiter.cells.length
  )
    return undefined;

  const alignments = delimiter.cells.map(separatorAlignment);
  if (alignments.some((alignment) => alignment === undefined)) return undefined;
  const rows: TableCells[] = [header, delimiter];
  let end = start + 2;
  while (end < lines.length && !code[end] && lines[end]!.content.trim()) {
    const row = parseTableCells(lines[end]!.content);
    if (!row?.hasPipe || row.cells.length !== header.cells.length) break;
    rows.push(row);
    end += 1;
  }

  const widths = header.cells.map((_, column) => {
    const marker = delimiter.cells[column]!.trim();
    const colonCount =
      Number(marker.startsWith(":")) + Number(marker.endsWith(":"));
    const contentWidth = Math.max(
      0,
      ...rows
        .filter((_row, index) => index !== 1)
        .map((row) => row.cells[column]!.length),
    );
    return Math.max(contentWidth, 3 + colonCount);
  });
  return {
    end,
    widths,
    alignments: alignments as ("left" | "center" | "right" | "none")[],
  };
}

function formatCells(
  cells: readonly string[],
  widths: readonly number[],
  indentation: string,
): string {
  return `${indentation}| ${widths
    .map((width, index) => (cells[index] ?? "").padEnd(width))
    .join(" | ")} |`;
}

function formatSeparator(
  widths: readonly number[],
  alignments: readonly ("left" | "center" | "right" | "none")[],
  indentation: string,
): string {
  const cells = widths.map((width, index) => {
    const alignment = alignments[index]!;
    const left = alignment === "left" || alignment === "center" ? ":" : "";
    const right = alignment === "right" || alignment === "center" ? ":" : "";
    return `${left}${"-".repeat(Math.max(3, width - left.length - right.length))}${right}`;
  });
  return `${indentation}| ${cells
    .map((cell, index) => cell.padEnd(widths[index]!))
    .join(" | ")} |`;
}

/** Return the source rows that form GitHub-flavored Markdown tables. */
export function markdownTableRows(source: string): readonly MarkdownTableRow[] {
  const lines = splitLines(source);
  const code = codeLines(lines);
  const rows: MarkdownTableRow[] = [];
  for (let index = 0; index < lines.length;) {
    const table = tableAt(lines, code, index);
    if (!table) {
      index += 1;
      continue;
    }
    for (let row = index; row < table.end; row += 1) {
      const content = lines[row]!.content;
      const cells =
        row === index + 1 ? [] : (parseTableCells(content)?.cells ?? []);
      rows.push({ line: row + 1, text: content, cells });
    }
    index = table.end;
  }
  return rows;
}

/** Align GitHub-flavored Markdown tables while preserving all non-table source text. */
export function formatMarkdownTables(source: string): string {
  const lines = splitLines(source);
  const code = codeLines(lines);
  const formatted = [...lines];

  for (let index = 0; index < lines.length;) {
    const table = tableAt(lines, code, index);
    if (!table) {
      index += 1;
      continue;
    }
    for (let rowIndex = index; rowIndex < table.end; rowIndex += 1) {
      const row = parseTableCells(lines[rowIndex]!.content)!;
      const content =
        rowIndex === index + 1
          ? formatSeparator(table.widths, table.alignments, row.indentation)
          : formatCells(row.cells, table.widths, row.indentation);
      formatted[rowIndex] = { ...lines[rowIndex]!, content };
    }
    index = table.end;
  }

  return formatted.map(({ content, ending }) => `${content}${ending}`).join("");
}
