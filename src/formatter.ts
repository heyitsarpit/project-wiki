import { parseLayout, type ParsedLayout } from "./parser.js";
import {
  coverageFieldNames,
  foldSoftWrapContinuations,
  readsAsCanonicalField,
  type CoverageFieldName,
  type SpecLineNode,
  type SpecModel,
} from "./spec-model.js";
import type { SpecDocument } from "./document.js";
import type { Diagnostic } from "./validator.js";
import { validateSpec } from "./validator.js";
import {
  resolveIndentationWidth,
  type FormattingOptions,
} from "./formatting-options.js";
import { atomicTagRanges, splitsAtomicRange } from "./record-tags.js";

export class SpecSyntaxError extends Error {
  constructor(readonly issues: ParsedLayout["syntaxIssues"]) {
    super("Cannot format a Spec with lexer or parser errors.");
    this.name = "SpecSyntaxError";
  }
}

export class SpecValidationError extends Error {
  constructor(readonly diagnostics: readonly Diagnostic[]) {
    super("Cannot format a Spec with semantic errors.");
    this.name = "SpecValidationError";
  }
}

export class SpecDocumentError extends Error {
  constructor(readonly issues: SpecDocument["documentIssues"]) {
    super(
      "Cannot format a Markdown document without exactly one closed Spec fence.",
    );
    this.name = "SpecDocumentError";
  }
}

export interface SpecArtifactAnalysis {
  readonly layout: ParsedLayout;
  readonly model: SpecModel;
  readonly diagnostics: readonly Diagnostic[];
  readonly formatted: string | undefined;
}

/** Admission, source mapping, and canonical formatting for a parsed .spec/.md document. */
export interface SpecDocumentAnalysis extends SpecArtifactAnalysis {
  readonly document: SpecDocument;
}

export interface SpecArtifactCodecObserver {
  readonly filePath?: string;
  readonly onLayoutParse?: (kind: "spec") => void;
  readonly onSchemaDecode?: (kind: "spec") => void;
  readonly onFormat?: (kind: "spec") => void;
}

interface Field {
  readonly key: string;
  readonly value: string;
}

function parseField(content: string): Field | undefined {
  const match = /^([A-Za-z][A-Za-z0-9_-]*)(?:\s+(.*))?$/.exec(content);
  return match ? { key: match[1]!, value: match[2] ?? "" } : undefined;
}

function matching(
  nodes: readonly SpecLineNode[],
  pattern: RegExp,
): SpecLineNode[] {
  return nodes.filter((node) => pattern.test(node.content.trim()));
}

function legacyWrapValue(value: string): string {
  const trailing = /(\\+)([\t ]*)$/.exec(value);
  if (!trailing) return value;
  const slashes = trailing[1]!;
  const suffix = trailing[2]!;
  const prefix = value.slice(0, -trailing[0].length);
  if (slashes.length % 2 === 0)
    return `${prefix}${"\\".repeat(slashes.length / 2)}${suffix}`;
  return `${prefix}${"\\".repeat((slashes.length - 1) / 2)}`;
}

function titledId(content: string, pattern: RegExp): string {
  const match = pattern.exec(content.trimStart());
  if (!match) return content.trimEnd();
  return match[2]
    ? `${match[1]}  ${match[2].trimStart().trimEnd()}`
    : match[1]!;
}

function expandSharedPrefixGroups(value: string): string {
  return value.replace(
    /(@(?:spec|plan|task)\.[A-Za-z][A-Za-z0-9_-]*)\.\{([^{}]*)\}/g,
    (_group, prefix: string, members: string) =>
      members
        .split(",")
        .map((member) => `${prefix}.${member.trim()}`)
        .join(", "),
  );
}

function canonicalLocalReferences(
  value: string,
  model: SpecModel,
  line: number,
): string {
  if (!model.name) return value;
  const declarations = new Set(model.declarations.map(({ id }) => id));
  const references = model.references.filter(
    (reference) =>
      reference.target.startsWith(`@spec.${model.name}.`) &&
      declarations.has(reference.id),
  );
  const shorten = (text: string) =>
    references.reduce((current, { target, id }) => {
      const escapedTarget = target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return current.replace(
        new RegExp(`${escapedTarget}(?![A-Za-z0-9_-])`, "g"),
        `@${id}`,
      );
    }, text);

  const arrayField =
    /^(\s*(?:supersedes|enforced_by|proven_by|open_by)\s+)(\[[^\]]*\])(.*)$/.exec(
      value,
    );
  if (arrayField)
    return `${arrayField[1]}${shorten(expandSharedPrefixGroups(arrayField[2]!))}${arrayField[3]}`;

  const localGroupField = new RegExp(
    `^(\\s*(?:supersedes|enforced_by|proven_by|open_by)\\s+)(@spec\\.${model.name}\\.\\{[^{}]*\\})(.*)$`,
  ).exec(value);
  if (localGroupField)
    return `${localGroupField[1]}[${shorten(expandSharedPrefixGroups(localGroupField[2]!))}]${localGroupField[3]}`;

  const qualifiedCoverage = new RegExp(
    `^(\\s*)@spec\\.${model.name}\\.(R\\d+)(?=\\s|$)`,
  ).exec(value);
  if (qualifiedCoverage)
    return value.replace(
      qualifiedCoverage[0],
      `${qualifiedCoverage[1]}@${qualifiedCoverage[2]}`,
    );

  if (model.invariants.some((invariant) => invariant.line === line)) {
    const citation = /(\[[^\]]*\]\s*)$/.exec(value);
    if (citation)
      return `${value.slice(0, citation.index)}${shorten(expandSharedPrefixGroups(citation[1]!))}`;
  }
  return value;
}

const maximumSpecLineLength = 120;

function wrapReferenceArray(
  line: string,
  valueColumn: number,
): string[] | undefined {
  if (line.length <= maximumSpecLineLength) return undefined;

  const prefix = line.slice(0, valueColumn);
  const match = /^(\[[^\]]*\])(.*)$/.exec(line.slice(valueColumn));
  if (!match) return undefined;
  const array = match[1]!;
  const suffix = match[2]!;
  const items = array
    .slice(1, -1)
    .split(",")
    .map((item) => item.trim());
  if (items.length === 0 || items.some((item) => !item)) return undefined;

  const continuation = " ".repeat(valueColumn);
  const wrapItem = (item: string, comma: boolean): string[] => {
    const finalCapacity = maximumSpecLineLength - valueColumn - Number(comma);
    const chunkCapacity = maximumSpecLineLength - valueColumn;
    if (finalCapacity <= 0 || chunkCapacity <= 0)
      throw new Error(
        "Cannot wrap a Spec array item within the 120-column limit.",
      );

    const lines: string[] = [];
    let remaining = item;
    while (remaining.length > finalCapacity) {
      lines.push(`${continuation}${remaining.slice(0, chunkCapacity)}`);
      remaining = remaining.slice(chunkCapacity);
    }
    lines.push(`${continuation}${remaining}${comma ? "," : ""}`);
    return lines;
  };
  return [
    `${prefix}[`,
    ...items.flatMap((item, index) => wrapItem(item, index < items.length - 1)),
    `${continuation}]${suffix}`,
  ];
}

/**
 * Move a wrap point back to an earlier word boundary when the continuation
 * would start with a Spec field name, which would end the value there.
 */
function breakBeforeNonField(
  characters: readonly string[],
  lastWhitespace: number,
  insideAtomic: (index: number) => boolean,
): number {
  const isSpace = (index: number) => /\s/u.test(characters[index] ?? "");
  const startsField = (at: number) => {
    let start = at + 1;
    while (start < characters.length && isSpace(start)) start += 1;
    return readsAsCanonicalField(characters.slice(start).join(""));
  };
  if (lastWhitespace < 0 || !startsField(lastWhitespace)) return lastWhitespace;
  let runStart = lastWhitespace;
  while (runStart > 0 && isSpace(runStart - 1)) runStart -= 1;
  for (let index = runStart - 1; index > 0; index -= 1)
    if (
      isSpace(index) &&
      !isSpace(index + 1) &&
      !insideAtomic(index) &&
      !startsField(index)
    )
      return index;
  return lastWhitespace;
}

function wrapWords(
  value: string,
  firstPrefix: string,
  continuationPrefix: string,
): string[] {
  const result: string[] = [];
  let remaining = Array.from(value);
  let prefix = firstPrefix;
  const tokenContinuationPrefix = `${continuationPrefix} `;
  const length = (characters: readonly string[]) =>
    characters.reduce((total, character) => total + character.length, 0);

  while (prefix.length + length(remaining) > maximumSpecLineLength) {
    const capacity = maximumSpecLineLength - prefix.length;
    if (capacity <= 0)
      throw new Error("Cannot wrap a Spec line within the 120-column limit.");

    let fittingCharacters = 0;
    let fittingLength = 0;
    for (const character of remaining) {
      if (fittingLength + character.length > capacity) break;
      fittingCharacters += 1;
      fittingLength += character.length;
    }
    if (!fittingCharacters)
      throw new Error("Cannot wrap a Spec line within the 120-column limit.");

    const atomicRanges = atomicTagRanges(remaining.join(""));
    let insideAtomic = (_index: number) => false;
    if (atomicRanges.length > 0) {
      const offsets: number[] = [];
      let pos = 0;
      for (const character of remaining) {
        offsets.push(pos);
        pos += character.length;
      }
      insideAtomic = (index: number) =>
        splitsAtomicRange(atomicRanges, offsets[index]!);
    }

    let lastWhitespace = -1;
    let lastAnyWhitespace = -1;
    for (let index = 0; index < fittingCharacters; index += 1) {
      if (!/\s/u.test(remaining[index]!)) continue;
      lastAnyWhitespace = index;
      if (!insideAtomic(index)) lastWhitespace = index;
    }
    if (lastWhitespace < 0) lastWhitespace = lastAnyWhitespace;
    lastWhitespace = breakBeforeNonField(
      remaining,
      lastWhitespace,
      insideAtomic,
    );
    let whitespaceRunEnd = lastWhitespace + 1;
    while (
      whitespaceRunEnd < remaining.length &&
      /\s/u.test(remaining[whitespaceRunEnd]!)
    )
      whitespaceRunEnd += 1;
    if (lastWhitespace >= 0 && whitespaceRunEnd > fittingCharacters) {
      result.push(`${prefix}${remaining.slice(0, fittingCharacters).join("")}`);
      let overflowSpaces = whitespaceRunEnd - fittingCharacters;
      const whitespaceRowCapacity =
        maximumSpecLineLength - continuationPrefix.length;
      if (whitespaceRowCapacity <= 0)
        throw new Error("Cannot wrap a Spec line within the 120-column limit.");
      while (overflowSpaces > whitespaceRowCapacity) {
        result.push(
          `${continuationPrefix}${" ".repeat(whitespaceRowCapacity)}`,
        );
        overflowSpaces -= whitespaceRowCapacity;
      }
      if (overflowSpaces > 0)
        result.push(`${continuationPrefix}${" ".repeat(overflowSpaces)}`);
      remaining = remaining.slice(whitespaceRunEnd);
      prefix = continuationPrefix;
      continue;
    }
    const splitAt = lastWhitespace < 0 ? fittingCharacters : whitespaceRunEnd;
    if (lastWhitespace < 0) {
      const boundarySeparator = /\s/u.test(remaining[splitAt] ?? "");
      const chunkLength = boundarySeparator ? splitAt - 1 : splitAt;
      const chunk = remaining.slice(0, chunkLength);
      const padding = capacity - length(chunk);
      result.push(`${prefix}${chunk.join("")}${" ".repeat(padding)}`);
      prefix = tokenContinuationPrefix;
      remaining = remaining.slice(chunkLength);
    } else result.push(`${prefix}${remaining.slice(0, splitAt).join("")}`);
    if (lastWhitespace >= 0) remaining = remaining.slice(splitAt);
    if (lastWhitespace >= 0) prefix = continuationPrefix;
  }
  result.push(`${prefix}${remaining.join("")}`);
  return result;
}

function wrapLongLine(
  line: string,
  valueColumn?: number,
  continuationColumn?: number,
  indentationWidth = 4,
): string[] {
  if (line.length <= maximumSpecLineLength) return [line];

  if (valueColumn !== undefined) {
    const arrayLines = wrapReferenceArray(line, valueColumn);
    if (arrayLines) return arrayLines;
    return wrapWords(
      line.slice(valueColumn),
      line.slice(0, valueColumn),
      " ".repeat(valueColumn),
    );
  }

  const indentation = /^\s*/.exec(line)![0]!.length;
  const body = line.slice(indentation);
  if (
    continuationColumn !== undefined &&
    /^[A-Za-z_$][A-Za-z0-9_$]*\s*\(/.test(body)
  )
    return wrapWords(
      body,
      line.slice(0, indentation),
      " ".repeat(continuationColumn),
    );
  if (/^[A-Za-z_$][A-Za-z0-9_$]*\s*\(/.test(body))
    return wrapWords(
      body,
      line.slice(0, indentation),
      " ".repeat(indentation + indentationWidth),
    );

  const recordHeader =
    /^(\s*(?:R\d+|Q\d+|FB\d+|RK\d+|I\d+|A\d+|T\d+) {2})(.*)$/.exec(line);
  const genericPair = recordHeader
    ? undefined
    : /^(.+?)( {2,})(.*)$/.exec(body);
  const firstPrefix = recordHeader?.[1] ?? line.slice(0, indentation);
  return wrapWords(
    recordHeader
      ? recordHeader[2]!
      : genericPair
        ? `${genericPair[1]} ${genericPair[3]}`
        : body,
    firstPrefix,
    " ".repeat(
      recordHeader ? firstPrefix.length : indentation + indentationWidth,
    ),
  );
}

interface CoverageRowSource {
  readonly id: string;
  readonly cells: readonly {
    readonly key: CoverageFieldName;
    readonly text: string;
  }[];
}

const lastColumnIndex = (
  cells: readonly { readonly key: CoverageFieldName }[],
  columns: readonly { readonly key: CoverageFieldName }[],
): number =>
  columns.reduce(
    (last, column, index) =>
      cells.some((cell) => cell.key === column.key) ? index : last,
    -1,
  );

/**
 * The text of each coverage entry, one entry per line with the fields in
 * aligned columns. An entry too long for a line, alone or because it widens the
 * columns past it, is left out of the alignment and wraps onto indented
 * continuation lines under its first field; no other entry changes.
 */
function renderCoverageRows(
  rows: readonly CoverageRowSource[],
  indentationWidth: number,
): string[] {
  const idWidth = Math.max(0, ...rows.map((row) => row.id.length));
  const idGap = 3;
  const columnGap = 4;
  const firstColumn = indentationWidth + idWidth + idGap;
  const ordered = rows.map((row) =>
    coverageFieldNames.flatMap((key) => {
      const cell = row.cells.find((candidate) => candidate.key === key);
      return cell ? [cell] : [];
    }),
  );
  const compactWidth = (cells: readonly { text: string }[]) =>
    firstColumn +
    cells.reduce((sum, cell) => sum + cell.text.length, 0) +
    columnGap * Math.max(0, cells.length - 1);
  const wrapped = new Set<number>();
  const layout = () => {
    const widths = new Map<CoverageFieldName, number>();
    ordered.forEach((cells, index) => {
      if (wrapped.has(index)) return;
      for (const cell of cells)
        widths.set(
          cell.key,
          Math.max(widths.get(cell.key) ?? 0, cell.text.length),
        );
    });
    return coverageFieldNames.flatMap((key) =>
      widths.has(key) ? [{ key, width: widths.get(key)! }] : [],
    );
  };
  const alignedWidth = (
    cells: readonly { key: CoverageFieldName }[],
    columns: ReturnType<typeof layout>,
  ) => {
    const last = lastColumnIndex(cells, columns);
    return (
      firstColumn +
      columns
        .slice(0, last + 1)
        .reduce((sum, column) => sum + column.width, 0) +
      columnGap * Math.max(0, last)
    );
  };
  for (;;) {
    const columns = layout();
    const overflowing = ordered.flatMap((cells, index) =>
      !wrapped.has(index) &&
      (compactWidth(cells) > maximumSpecLineLength ||
        alignedWidth(cells, columns) > maximumSpecLineLength)
        ? [index]
        : [],
    );
    if (!overflowing.length) break;
    const widest = overflowing.reduce((best, index) =>
      compactWidth(ordered[index]!) > compactWidth(ordered[best]!)
        ? index
        : best,
    );
    wrapped.add(widest);
  }
  const columns = layout();
  return rows.map((row, index) => {
    const cells = ordered[index]!;
    const head = `${row.id.padEnd(idWidth)}${" ".repeat(idGap)}`;
    if (!wrapped.has(index)) {
      const last = lastColumnIndex(cells, columns);
      return `${head}${columns
        .slice(0, last + 1)
        .map((column, position) => {
          const text =
            cells.find((cell) => cell.key === column.key)?.text ?? "";
          return position === last
            ? text
            : text.padEnd(column.width + columnGap);
        })
        .join("")}`;
    }
    const lines: string[] = [];
    let current = head;
    let fresh = true;
    for (const cell of cells) {
      if (
        !fresh &&
        current.length + columnGap + cell.text.length >
          maximumSpecLineLength - indentationWidth
      ) {
        lines.push(current);
        current = " ".repeat(idWidth + idGap);
        fresh = true;
      }
      current += `${fresh ? "" : " ".repeat(columnGap)}${cell.text}`;
      fresh = false;
    }
    lines.push(current);
    return lines
      .map((line, position) =>
        position === 0 ? line : `${" ".repeat(indentationWidth)}${line}`,
      )
      .join("\n");
  });
}

function canonicalize(
  layout: ParsedLayout,
  model: SpecModel,
  indentationWidth: number,
): string {
  const indentation = new Map<number, number>();
  const content = new Map<number, string>();
  const valueColumn = new Map<number, number>();
  const continuationColumn = new Map<number, number>();
  const sourceContinuationColumn = new Map<number, number>();
  const separators = new Set<number>();
  const compactBefore = new Set<number>();
  const legacyWrapLines = new Set<number>();
  const markerlessSeparatorLines = new Set<number>();
  const consumedSoftWrapBlankRows = new Set<number>();
  const consumedTitleLines = new Set<number>();
  const foldedTitleLines = new Set<number>();
  const preWrapped = new Set<number>();

  const setLine = (
    node: SpecLineNode,
    spaces: number,
    text = node.content.trimEnd(),
  ) => {
    indentation.set(node.line, spaces);
    content.set(node.line, text);
  };
  const hasTokenSplitSuccessor = (
    node: SpecLineNode,
    continuationColumn: number,
  ) => {
    const next = node.children.find((child) => child.line === node.line + 1);
    return (
      next?.indentation === continuationColumn + 1 &&
      node.indentation + node.content.length === maximumSpecLineLength
    );
  };
  const generic = (node: SpecLineNode, spaces: number) => {
    const preserveTokenPadding =
      hasTokenSplitSuccessor(node, node.indentation) &&
      spaces + node.content.length === maximumSpecLineLength;
    setLine(node, spaces, preserveTokenPadding ? node.content : undefined);
    const next = node.children.find((child) => child.line === node.line + 1);
    if (next) sourceContinuationColumn.set(node.line, next.indentation);
    const childIndentation =
      preserveTokenPadding && next ? spaces + 1 : spaces + indentationWidth;
    for (const child of node.children) generic(child, childIndentation);
  };
  const separate = (nodes: readonly SpecLineNode[]) => {
    for (const node of nodes.slice(1)) separators.add(node.line);
  };
  const compact = (nodes: readonly SpecLineNode[]) => {
    for (const node of nodes.slice(1)) compactBefore.add(node.line);
  };
  const preserveTitleDescendants = (
    parent: SpecLineNode,
    consumed: ReadonlySet<number>,
    titleColumn: number,
  ) => {
    for (const child of parent.children) {
      if (!consumed.has(child.line)) continue;
      for (const descendant of child.children)
        generic(descendant, titleColumn + indentationWidth);
    }
  };
  const preserveHardValueBoundaries = (
    first: SpecLineNode,
    value: string,
    children: readonly SpecLineNode[],
    sourceColumn: number,
  ) => {
    if (value.trimStart().startsWith("[")) return;

    const consumed = new Set(
      foldSoftWrapContinuations(value, children, sourceColumn, first.line, true)
        .consumed,
    );
    const childByLine = new Map(children.map((child) => [child.line, child]));
    const lastInitialLine = Math.max(first.line, ...consumed);
    let previous = childByLine.get(lastInitialLine) ?? first;
    let hasPreviousValue = value.trim().length > 0 || consumed.size > 0;

    const isAmbiguousBoundary = (node: SpecLineNode) => {
      const text = content.get(node.line) ?? node.content.trimEnd();
      const spaces = indentation.get(node.line) ?? sourceColumn;
      const next = layout.lines.find((line) => line.number === node.line + 1);
      const continuation = sourceContinuationColumn.get(node.line);
      const hasAlignedContinuation =
        continuation !== undefined
          ? next?.indentation.length === continuation
          : next !== undefined && next.indentation.length > node.indentation;
      const trailingSeparator =
        hasAlignedContinuation && /[\t ]$/.test(node.content)
          ? /[\t ]+$/.exec(node.content)?.[0]
          : undefined;
      const renderedText =
        trailingSeparator && !text.endsWith(trailingSeparator)
          ? `${text}${trailingSeparator}`
          : text;
      const renderedLine = `${" ".repeat(spaces)}${renderedText}`;
      const wrapped = wrapLongLine(
        renderedLine,
        valueColumn.get(node.line),
        continuationColumn.get(node.line),
        indentationWidth,
      );
      const lastLine = wrapped.at(-1) ?? renderedLine;
      return /[\t ]$/.test(lastLine);
    };

    for (const child of children) {
      if (consumed.has(child.line)) continue;
      if (hasPreviousValue && isAmbiguousBoundary(previous))
        separators.add(child.line);

      const folded = foldSoftWrapContinuations(
        child.content,
        children,
        sourceColumn,
        child.line,
        true,
      );
      for (const line of folded.consumed) consumed.add(line);
      const lastGroupLine = Math.max(child.line, ...folded.consumed);
      previous = childByLine.get(lastGroupLine) ?? child;
      hasPreviousValue = true;
    }
  };

  const alignFields = (
    parent: SpecLineNode,
    parentIndent: number,
    names: readonly string[],
    unknownIndent?: number,
    excludedLines: ReadonlySet<number> = new Set(),
  ) => {
    const allowed = new Set(names);
    const fields = parent.children.flatMap((node) => {
      if (excludedLines.has(node.line)) return [];
      const field = parseField(node.content);
      return field && allowed.has(field.key) ? [{ node, field }] : [];
    });
    const width = Math.max(0, ...fields.map(({ field }) => field.key.length));
    const fieldIndent = parentIndent + indentationWidth;
    const valueIndent = fieldIndent + width + 2;
    const sourceValueIndent =
      (fields[0]?.node.indentation ?? fieldIndent) + width + 2;
    for (const { node, field } of fields) {
      const folded = foldSoftWrapContinuations(
        field.value,
        node.children,
        sourceValueIndent,
        node.line,
        true,
      );
      const preserveTokenPadding =
        hasTokenSplitSuccessor(node, sourceValueIndent) &&
        valueIndent + field.value.length === maximumSpecLineLength;
      const preserveSeparatorCue =
        folded.separatorCueLines?.has(node.line) ?? false;
      const value =
        preserveTokenPadding || preserveSeparatorCue
          ? field.value
          : field.value.trimEnd();
      setLine(
        node,
        fieldIndent,
        `${field.key}${" ".repeat(width - field.key.length + 2)}${value}`.trimEnd(),
      );
      valueColumn.set(node.line, valueIndent);
      sourceContinuationColumn.set(node.line, sourceValueIndent);
      let previous = node;
      for (const continuation of node.children) {
        const tokenContinuation =
          continuation.line === previous.line + 1 &&
          continuation.indentation === sourceValueIndent + 1 &&
          previous.indentation + previous.content.length ===
            maximumSpecLineLength;
        const continuationIndent = valueIndent + Number(tokenContinuation);
        const continuationSourceIndent =
          sourceValueIndent + Number(tokenContinuation);
        generic(continuation, continuationIndent);
        valueColumn.set(continuation.line, continuationIndent);
        sourceContinuationColumn.set(
          continuation.line,
          continuationSourceIndent,
        );
        previous = continuation;
      }
      preserveHardValueBoundaries(
        node,
        field.value,
        node.children,
        sourceValueIndent,
      );
    }
    for (const node of parent.children) {
      if (excludedLines.has(node.line)) continue;
      const field = parseField(node.content);
      if (field && allowed.has(field.key)) continue;
      if (unknownIndent !== undefined) generic(node, unknownIndent);
    }
    return { width, fieldIndent, valueIndent };
  };

  const rootByLine = new Map(model.roots.map((node) => [node.line, node]));
  const metadataNames = new Set([
    "status",
    "basis",
    "location",
    "realized_by",
    "derives_from",
    "provides",
    "superseded_by",
  ]);
  const metadata = model.roots.flatMap((node) => {
    const field = parseField(node.content);
    return field && metadataNames.has(field.key) ? [{ node, field }] : [];
  });
  const metadataWidth = Math.max(
    0,
    ...metadata.map(({ field }) => field.key.length),
  );
  const metadataValueIndent = metadataWidth + 2;
  const sourceMetadataValueIndent =
    (metadata[0]?.node.indentation ?? 0) + metadataWidth + 2;

  for (const root of model.roots) {
    const field = parseField(root.content);
    if (/^spec\s+[A-Za-z][A-Za-z0-9_-]*$/.test(root.content.trim())) {
      setLine(root, 0);
    } else if (field && metadataNames.has(field.key)) {
      const preserveTokenPadding =
        hasTokenSplitSuccessor(root, sourceMetadataValueIndent) &&
        metadataValueIndent + field.value.length === maximumSpecLineLength;
      const value = preserveTokenPadding ? field.value : field.value.trimEnd();
      setLine(
        root,
        0,
        `${field.key}${" ".repeat(metadataWidth - field.key.length + 2)}${value}`.trimEnd(),
      );
      let previous = root;
      for (const child of root.children) {
        const tokenContinuation =
          child.line === previous.line + 1 &&
          child.indentation === sourceMetadataValueIndent + 1 &&
          previous.indentation + previous.content.length ===
            maximumSpecLineLength;
        const childIndent = metadataValueIndent + Number(tokenContinuation);
        const childSourceIndent =
          sourceMetadataValueIndent + Number(tokenContinuation);
        generic(child, childIndent);
        valueColumn.set(child.line, childIndent);
        sourceContinuationColumn.set(child.line, childSourceIndent);
        previous = child;
      }
      valueColumn.set(root.line, metadataValueIndent);
      sourceContinuationColumn.set(root.line, sourceMetadataValueIndent);
      for (const child of root.children) {
        if (!valueColumn.has(child.line)) {
          valueColumn.set(child.line, metadataValueIndent);
          sourceContinuationColumn.set(child.line, sourceMetadataValueIndent);
        }
      }
      preserveHardValueBoundaries(
        root,
        field.value,
        root.children,
        sourceMetadataValueIndent,
      );
    }
  }

  const sections = model.sections
    .map((section) => ({ section, root: rootByLine.get(section.line) }))
    .filter(
      (
        item,
      ): item is {
        section: SpecModel["sections"][number];
        root: SpecLineNode;
      } => Boolean(item.root),
    );
  separate(sections.map(({ root }) => root));
  if (sections.length && metadata.length)
    separators.add(sections[0]!.root!.line);

  for (const { section, root } of sections) {
    setLine(root, 0);
    const entries = section.entries;
    switch (section.kind) {
      case "requirements": {
        const records = matching(entries, /^R\d+(?:\s|$)/);
        separate(records);
        for (const record of records) {
          const id = /^R\d+/.exec(record.content.trim())![0];
          const titleColumn = indentationWidth + id.length + 2;
          const sourceTitleColumn = record.indentation + id.length + 2;
          sourceContinuationColumn.set(record.line, sourceTitleColumn);
          const wrappedTitle = foldSoftWrapContinuations(
            record.content,
            record.children,
            sourceTitleColumn,
            record.line,
          );
          setLine(
            record,
            indentationWidth,
            titledId(wrappedTitle.value, /^(R\d+)(?:\s+(.*))?$/),
          );
          alignFields(
            record,
            indentationWidth,
            ["source", "must", "supersedes", "reason"],
            undefined,
            wrappedTitle.consumed,
          );
          if (wrappedTitle.consumed.size) foldedTitleLines.add(record.line);
          for (const line of wrappedTitle.consumed)
            consumedTitleLines.add(line);
          preserveTitleDescendants(record, wrappedTitle.consumed, titleColumn);
        }
        break;
      }
      case "open": {
        const records = matching(entries, /^(?:Q|FB|RK)\d+(?:\s|$)/);
        for (let index = 1; index < records.length; index += 1) {
          const previous = records[index - 1]!;
          const current = records[index]!;
          if (previous.children.length || current.children.length)
            separators.add(current.line);
          else compactBefore.add(current.line);
        }
        for (const record of records) {
          const id = /^(?:Q|FB|RK)\d+/.exec(record.content.trim())![0];
          const titleColumn = indentationWidth + id.length + 2;
          const sourceTitleColumn = record.indentation + id.length + 2;
          sourceContinuationColumn.set(record.line, sourceTitleColumn);
          const wrappedTitle = foldSoftWrapContinuations(
            record.content,
            record.children,
            sourceTitleColumn,
            record.line,
          );
          setLine(
            record,
            indentationWidth,
            titledId(wrappedTitle.value, /^(Q\d+|FB\d+|RK\d+)(?:\s+(.*))?$/),
          );
          alignFields(
            record,
            indentationWidth,
            ["assume", "outcome"],
            undefined,
            wrappedTitle.consumed,
          );
          for (const child of record.children) {
            if (wrappedTitle.consumed.has(child.line)) {
              consumedTitleLines.add(child.line);
              foldedTitleLines.add(record.line);
              for (const descendant of child.children)
                generic(descendant, titleColumn + indentationWidth);
              continue;
            }
            const field = parseField(child.content);
            if (field && ["assume", "outcome"].includes(field.key)) continue;
            generic(
              child,
              child.indentation === sourceTitleColumn
                ? titleColumn
                : indentationWidth * 2,
            );
          }
        }
        break;
      }
      case "model": {
        separate(entries);
        for (const entry of entries) {
          setLine(entry, indentationWidth);
          if (entry.content.trim() === "transitions") {
            compact(entry.children);
            for (const transition of entry.children)
              generic(transition, indentationWidth * 2);
            continue;
          }
          const hasUnionMarker = entry.children.some((child) =>
            /^\|(?:\s|$)/.test(child.content.trim()),
          );
          const assignment = /^([A-Za-z][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(
            entry.content.trim(),
          );
          const allNamedVariants =
            entry.children.length > 0 &&
            entry.children.every((child) => {
              const value = child.content.trim().replace(/^\|\s*/, "");
              return /^[A-Z][A-Za-z0-9_]*(?:\{.*\})?$/.test(value);
            });
          const union =
            allNamedVariants &&
            (hasUnionMarker || assignment?.[2]?.trim() === "");
          if (union) {
            for (const alternative of entry.children) {
              const text = alternative.content.trim().replace(/^\|\s*/, "");
              setLine(alternative, indentationWidth * 2, `| ${text}`.trimEnd());
              for (const child of alternative.children)
                generic(child, indentationWidth * 3);
            }
          } else {
            for (const child of entry.children)
              generic(child, indentationWidth * 2);
          }
        }
        break;
      }
      case "invariants": {
        const records = matching(entries, /^I\d+\b/);
        separate(records);
        for (const invariant of records) {
          const id = /^I\d+/.exec(invariant.content.trim())![0];
          const sourceTitleColumn = invariant.indentation + id.length + 2;
          const titleColumn = indentationWidth + id.length + 2;
          const wrappedTitle = foldSoftWrapContinuations(
            invariant.content,
            invariant.children,
            sourceTitleColumn,
            invariant.line,
          );
          setLine(
            invariant,
            indentationWidth,
            titledId(wrappedTitle.value, /^(I\d+)(?:\s+(.*))?$/),
          );
          for (const child of invariant.children)
            if (wrappedTitle.consumed.has(child.line)) {
              consumedTitleLines.add(child.line);
              for (const descendant of child.children)
                generic(descendant, titleColumn + indentationWidth);
            } else generic(child, indentationWidth * 2);
          if (wrappedTitle.consumed.size) foldedTitleLines.add(invariant.line);
        }
        break;
      }
      case "owner": {
        const invariantsGroups = entries.filter(
          (node) => node.content.trim() === "invariants",
        );
        separate(invariantsGroups);
        const ownerRoot = rootByLine.get(section.line);
        for (const entry of entries) {
          if (entry.content.trim() === "invariants") {
            const index =
              ownerRoot?.children.findIndex(
                (child) => child.line === entry.line,
              ) ?? -1;
            if (index > 0) separators.add(entry.line);
            setLine(entry, indentationWidth);
            compact(entry.children);
            for (const invariant of entry.children) {
              const id = /^I\d+/.exec(invariant.content.trim())![0];
              const sourceTitleColumn = invariant.indentation + id.length + 2;
              const titleColumn = indentationWidth * 2 + id.length + 2;
              const wrappedTitle = foldSoftWrapContinuations(
                invariant.content,
                invariant.children,
                sourceTitleColumn,
                invariant.line,
              );
              setLine(
                invariant,
                indentationWidth * 2,
                titledId(wrappedTitle.value, /^(I\d+)(?:\s+(.*))?$/),
              );
              for (const child of invariant.children)
                if (wrappedTitle.consumed.has(child.line)) {
                  consumedTitleLines.add(child.line);
                  for (const descendant of child.children)
                    generic(descendant, titleColumn + indentationWidth);
                } else generic(child, indentationWidth * 3);
              if (wrappedTitle.consumed.size)
                foldedTitleLines.add(invariant.line);
            }
          }
        }
        for (const entry of entries) {
          if (entry.content.trim() !== "invariants")
            generic(entry, indentationWidth);
        }
        alignFields(root, 0, ["lifetime", "state", "derived"]);
        break;
      }
      case "operations": {
        const declarations = matching(
          entries,
          /^[A-Za-z_$][A-Za-z0-9_$]*\s*\(/,
        );
        separate(declarations);
        for (const operation of declarations) {
          setLine(operation, indentationWidth);
          const fields = alignFields(operation, indentationWidth, [
            "fails",
            "requires",
            "ensures",
            "publishes",
            "completes",
            "interruption",
          ]);
          continuationColumn.set(operation.line, fields.valueIndent);
          for (const child of operation.children) {
            const field = parseField(child.content);
            if (
              field &&
              [
                "fails",
                "requires",
                "ensures",
                "publishes",
                "completes",
                "interruption",
                "argument",
              ].includes(field.key)
            )
              continue;
            generic(child, fields.valueIndent);
            valueColumn.set(child.line, fields.valueIndent);
          }
          for (const argument of operation.children.filter(
            (node) => parseField(node.content)?.key === "argument",
          )) {
            const value = parseField(argument.content)?.value;
            setLine(
              argument,
              indentationWidth * 2,
              value ? `argument  ${value}` : "argument",
            );
            const argumentValueColumn =
              indentationWidth * 2 + "argument".length + 2;
            valueColumn.set(argument.line, argumentValueColumn);
            sourceContinuationColumn.set(
              argument.line,
              argument.indentation + "argument".length + 2,
            );
            for (const child of argument.children) {
              generic(child, argumentValueColumn);
              valueColumn.set(child.line, argumentValueColumn);
              sourceContinuationColumn.set(child.line, child.indentation);
            }
          }
        }
        break;
      }
      case "algorithm": {
        separate(entries);
        for (const block of entries) generic(block, indentationWidth);
        break;
      }
      case "composition": {
        separate(entries);
        for (const group of entries) {
          setLine(group, indentationWidth);
          if (group.content.trim() === "uses") {
            separate(group.children);
            for (const use of group.children) {
              setLine(use, indentationWidth * 2);
              alignFields(use, indentationWidth * 2, [
                "kind",
                "found_in",
                "role",
                "reuse",
                "input",
                "returns",
                "fails",
                "needs",
                "policy",
              ]);
            }
          } else if (group.content.trim() === "boundaries") {
            separate(group.children);
            for (const boundary of group.children) {
              setLine(boundary, indentationWidth * 2);
              alignFields(boundary, indentationWidth * 2, [
                "protocol",
                "facts",
                "hides",
              ]);
            }
          } else {
            for (const flowLine of group.children)
              generic(flowLine, indentationWidth * 2);
          }
        }
        break;
      }
      case "rules": {
        compact(entries);
        const parsed = entries.flatMap((entry) => {
          const item = parseField(entry.content);
          return item ? [{ entry, item }] : [];
        });
        const width = Math.max(0, ...parsed.map(({ item }) => item.key.length));
        for (const { entry, item } of parsed) {
          const valueIndent = indentationWidth + width + 2;
          setLine(
            entry,
            indentationWidth,
            `${item.key}${" ".repeat(width - item.key.length + 2)}${item.value.trimEnd()}`.trimEnd(),
          );
          valueColumn.set(entry.line, valueIndent);
          sourceContinuationColumn.set(
            entry.line,
            entry.indentation + width + 2,
          );
          for (const continuation of entry.children) {
            generic(continuation, valueIndent);
            valueColumn.set(continuation.line, valueIndent);
            sourceContinuationColumn.set(
              continuation.line,
              entry.indentation + width + 2,
            );
          }
        }
        break;
      }
      case "realization": {
        const renderRows = (rows: readonly SpecLineNode[], spaces: number) => {
          const onlySoftWraps = (node: SpecLineNode) => {
            const folded = foldSoftWrapContinuations(
              node.content,
              node.children,
              node.indentation +
                (node.children[0]?.indentation === node.indentation + 2
                  ? 2
                  : 4),
              node.line,
            );
            return (
              folded.consumed.size > 0 &&
              folded.consumed.size === node.children.length
            );
          };
          const blockSiblings =
            rows.length > 1 &&
            rows.every(
              (node) => node.children.length > 0 && !onlySoftWraps(node),
            );
          if (blockSiblings) separate(rows);
          for (const row of rows) {
            setLine(row, spaces);
            if (row.children.length)
              renderRows(row.children, spaces + indentationWidth);
          }
        };
        renderRows(entries, indentationWidth);
        break;
      }
      case "coverage": {
        const rows = matching(
          entries,
          /^@(?:spec\.[A-Za-z][A-Za-z0-9_-]*\.(?:FB|RK|ST|R|Q|I|A|T)\d+|(?:FB|RK|ST|R|Q|I|A|T)\d+)(?:\s|$)/,
        );
        compact(rows);
        const coverageLines = renderCoverageRows(
          rows.map((row) => ({
            id: canonicalLocalReferences(
              row.content.trim().split(/\s+/, 1)[0]!,
              model,
              row.line,
            ),
            cells: row.children.flatMap((child) => {
              const field = parseField(child.content);
              if (!field) return [];
              const key = field.key as CoverageFieldName;
              const text = canonicalLocalReferences(
                `${key} ${field.value}`,
                model,
                child.line,
              );
              return [{ key, text: text.trim() }];
            }),
          })),
          indentationWidth,
        );
        rows.forEach((row, index) => {
          setLine(row, indentationWidth, coverageLines[index]!);
          preWrapped.add(row.line);
          for (const child of row.children)
            if (child.line !== row.line) consumedTitleLines.add(child.line);
        });
        break;
      }
      case "attacks": {
        const records = matching(entries, /^A\d+\s+/);
        separate(records);
        for (const attack of records) {
          const id = /^A\d+/.exec(attack.content.trim())![0];
          const titleColumn = indentationWidth + id.length + 2;
          const sourceTitleColumn = attack.indentation + id.length + 2;
          sourceContinuationColumn.set(attack.line, sourceTitleColumn);
          const wrappedTitle = foldSoftWrapContinuations(
            attack.content,
            attack.children,
            sourceTitleColumn,
            attack.line,
          );
          setLine(
            attack,
            indentationWidth,
            titledId(wrappedTitle.value, /^(A\d+)(?:\s+(.*))?$/),
          );
          alignFields(
            attack,
            indentationWidth,
            ["blocked_by", "outcome"],
            indentationWidth * 2,
            wrappedTitle.consumed,
          );
          if (wrappedTitle.consumed.size) foldedTitleLines.add(attack.line);
          for (const line of wrappedTitle.consumed)
            consumedTitleLines.add(line);
          preserveTitleDescendants(attack, wrappedTitle.consumed, titleColumn);
        }
        break;
      }
      case "tests": {
        const records = matching(entries, /^T\d+\s+/);
        compact(records);
        for (const specTest of records) {
          const id = /^T\d+/.exec(specTest.content.trim())![0];
          const titleColumn = indentationWidth + id.length + 2;
          const sourceTitleColumn = specTest.indentation + id.length + 2;
          sourceContinuationColumn.set(specTest.line, sourceTitleColumn);
          const wrappedTitle = foldSoftWrapContinuations(
            specTest.content,
            specTest.children,
            sourceTitleColumn,
            specTest.line,
          );
          setLine(
            specTest,
            indentationWidth,
            titledId(wrappedTitle.value, /^(T\d+)(?:\s+(.*))?$/),
          );
          for (const child of specTest.children) {
            if (wrappedTitle.consumed.has(child.line)) {
              consumedTitleLines.add(child.line);
              foldedTitleLines.add(specTest.line);
              for (const descendant of child.children)
                generic(descendant, titleColumn + indentationWidth);
            } else generic(child, indentationWidth * 3);
          }
        }
        break;
      }
    }
  }

  const sourceLineByNumber = new Map(
    layout.lines.map((line) => [line.number, line]),
  );
  const findLegacyWraps = (nodes: readonly SpecLineNode[]) => {
    for (const node of nodes) {
      const column = sourceContinuationColumn.get(node.line);
      const nextSourceLine = sourceLineByNumber.get(node.line + 1);
      const hasTokenSplitSuccessor = (
        current: SpecLineNode,
        continuationColumn: number,
      ) => {
        const next = sourceLineByNumber.get(current.line + 1);
        return (
          (next?.indentation.length === continuationColumn + 1 ||
            next?.indentation.length === current.indentation + 1) &&
          current.indentation + current.content.length === maximumSpecLineLength
        );
      };
      const tokenSplitSuccessor = hasTokenSplitSuccessor(
        node,
        column ?? node.indentation,
      );
      if (
        legacyWrapValue(node.content) !== node.content &&
        nextSourceLine &&
        nextSourceLine.indentation.length > node.indentation &&
        !tokenSplitSuccessor
      )
        legacyWrapLines.add(node.line);
      if (column !== undefined) {
        if (
          legacyWrapValue(node.content) !== node.content &&
          nextSourceLine?.indentation.length === column &&
          !tokenSplitSuccessor
        )
          legacyWrapLines.add(node.line);
        const folded = foldSoftWrapContinuations(
          parseField(node.content)?.value ?? node.content,
          node.children,
          column,
          node.line,
        );
        for (const line of folded.consumed) {
          if (!sourceLineByNumber.get(line)?.content.trim())
            consumedSoftWrapBlankRows.add(line);
        }
        for (const line of folded.separatorCueLines ?? [])
          markerlessSeparatorLines.add(line);
        if (
          legacyWrapValue(node.content) !== node.content &&
          folded.consumed.size > 0 &&
          !tokenSplitSuccessor
        )
          legacyWrapLines.add(node.line);
        for (const child of node.children) {
          if (!folded.consumed.has(child.line)) continue;
          const next = sourceLineByNumber.get(child.line + 1);
          const childColumn =
            sourceContinuationColumn.get(child.line) ?? column;
          if (
            legacyWrapValue(child.content) !== child.content &&
            next?.indentation.length === column &&
            folded.consumed.has(child.line + 1) &&
            !hasTokenSplitSuccessor(child, childColumn ?? child.indentation)
          )
            legacyWrapLines.add(child.line);
        }
      }
      findLegacyWraps(node.children);
    }
  };
  findLegacyWraps(model.roots);

  const rendered: string[] = [];
  const renderedLineNumbers: number[] = [];
  const sourceLines = layout.source.replace(/\r\n?/g, "\n").split("\n");
  const lineOffset = (layout.lines[0]?.number ?? 1) - 1;
  for (let index = 0; index < sourceLines.length; index += 1) {
    const lineNumber = index + 1 + lineOffset;
    if (consumedTitleLines.has(lineNumber)) continue;
    const sourceLine = sourceLineByNumber.get(lineNumber);
    const nextSourceLine = sourceLineByNumber.get(lineNumber + 1);
    const separatorSource =
      legacyWrapLines.has(lineNumber) && sourceLine
        ? legacyWrapValue(sourceLine.content)
        : sourceLine?.content;
    const continuationColumn = sourceContinuationColumn.get(lineNumber);
    const hasAlignedContinuation =
      markerlessSeparatorLines.has(lineNumber) ||
      (continuationColumn !== undefined &&
        nextSourceLine?.indentation.length === continuationColumn) ||
      (continuationColumn === undefined &&
        sourceLine !== undefined &&
        (nextSourceLine?.indentation.length ?? 0) >
          sourceLine.indentation.length);
    const preserveSeparator =
      hasAlignedContinuation && /[\\t ]$/.test(separatorSource ?? "");
    const rawSourceText =
      legacyWrapLines.has(lineNumber) && !foldedTitleLines.has(lineNumber)
        ? legacyWrapValue(sourceLines[index]!)
        : sourceLines[index]!;
    const sourceText = preserveSeparator
      ? rawSourceText
      : rawSourceText.trimEnd();
    const original = canonicalLocalReferences(sourceText, model, lineNumber);
    if (!original.trim()) {
      if (consumedSoftWrapBlankRows.has(lineNumber)) {
        const whitespaceWidth =
          (sourceLine?.indentation.length ?? 0) +
          (sourceLine?.content.length ?? sourceLines[index]!.length);
        rendered.push(" ".repeat(whitespaceWidth));
        renderedLineNumbers.push(lineNumber);
        continue;
      }
      if (rendered.length && rendered.at(-1) !== "") {
        rendered.push("");
        renderedLineNumbers.push(0);
      }
      continue;
    }
    if (compactBefore.has(lineNumber)) {
      while (rendered.at(-1) === "") {
        rendered.pop();
        renderedLineNumbers.pop();
      }
    }
    if (
      separators.has(lineNumber) &&
      rendered.length &&
      rendered.at(-1) !== ""
    ) {
      rendered.push("");
      renderedLineNumbers.push(0);
    }
    const indent = indentation.get(lineNumber);
    const unmarked = content.get(lineNumber) ?? original.trimStart();
    const trailingSeparator =
      preserveSeparator && !foldedTitleLines.has(lineNumber)
        ? /[ \t]+$/.exec(separatorSource ?? "")?.[0]
        : undefined;
    const preserved =
      trailingSeparator && !unmarked.endsWith(trailingSeparator)
        ? `${unmarked}${trailingSeparator}`
        : unmarked;
    const text = canonicalLocalReferences(
      legacyWrapLines.has(lineNumber) && !foldedTitleLines.has(lineNumber)
        ? legacyWrapValue(preserved)
        : preserved,
      model,
      lineNumber,
    );
    rendered.push(`${" ".repeat(indent ?? 0)}${text}`);
    renderedLineNumbers.push(lineNumber);
  }
  while (rendered.length && rendered[0] === "") rendered.shift();
  while (rendered.length && rendered.at(-1) === "") rendered.pop();
  return `${rendered
    .flatMap((line, index) => {
      const lineNumber = renderedLineNumbers[index]!;
      if (preWrapped.has(lineNumber)) return line.split("\n");
      return wrapLongLine(
        line,
        valueColumn.get(lineNumber),
        continuationColumn.get(lineNumber),
        indentationWidth,
      );
    })
    .join("\n")}\n`;
}

function analyzeSpecLayout(
  layout: ParsedLayout,
  observer?: SpecArtifactCodecObserver,
  options?: FormattingOptions,
  render = true,
): SpecArtifactAnalysis {
  const indentationWidth = resolveIndentationWidth(options);
  const { model, diagnostics } = validateSpec(layout, observer?.onSchemaDecode);
  const lineByNumber = new Map(layout.lines.map((line) => [line.number, line]));
  const locatedDiagnostics = diagnostics.map((diagnostic) => {
    const line = lineByNumber.get(diagnostic.line);
    return {
      ...diagnostic,
      ...(observer?.filePath ? { filePath: observer.filePath } : {}),
      ...(line ? { start: line.span.start, end: line.span.end } : {}),
    };
  });
  let formatted: string | undefined;
  let formattingAttempted = false;
  return {
    layout,
    model,
    diagnostics: locatedDiagnostics,
    get formatted() {
      if (!formattingAttempted) {
        if (
          render &&
          layout.syntaxIssues.length === 0 &&
          locatedDiagnostics.length === 0
        ) {
          observer?.onFormat?.("spec");
          formatted = canonicalize(layout, model, indentationWidth);
        }
        formattingAttempted = true;
      }
      return formatted;
    },
  };
}

function formattedSpec(analysis: SpecArtifactAnalysis): string {
  if (analysis.layout.syntaxIssues.length)
    throw new SpecSyntaxError(analysis.layout.syntaxIssues);
  if (analysis.diagnostics.length)
    throw new SpecValidationError(analysis.diagnostics);
  return analysis.formatted!;
}

export function analyzeSpecArtifact(
  source: string,
  observer?: SpecArtifactCodecObserver,
  options?: FormattingOptions,
): SpecArtifactAnalysis {
  observer?.onLayoutParse?.("spec");
  return analyzeSpecLayout(parseLayout(source), observer, options);
}

/** Validate one Spec artifact and retain its source model without rendering text. */
export function validateSpecArtifact(
  source: string,
  observer?: SpecArtifactCodecObserver,
): SpecArtifactAnalysis {
  observer?.onLayoutParse?.("spec");
  return analyzeSpecLayout(parseLayout(source), observer, undefined, false);
}

/** Analyze a Spec document by reusing its existing Langium layout and Markdown envelope. */
function analyzeSpecDocumentLayout(
  document: SpecDocument,
  observer?: SpecArtifactCodecObserver,
  options?: FormattingOptions,
  render = true,
): SpecDocumentAnalysis {
  const spec = analyzeSpecLayout(document.layout, observer, options, render);
  const documentDiagnostics: Diagnostic[] = document.documentIssues.map(
    ({ code, line, message }) => ({
      code,
      severity: "error",
      line,
      message,
      ...(observer?.filePath ? { filePath: observer.filePath } : {}),
    }),
  );
  const diagnostics = [...documentDiagnostics, ...spec.diagnostics];
  let formatted: string | undefined;
  let formattingAttempted = false;
  return {
    layout: spec.layout,
    model: spec.model,
    document,
    diagnostics,
    get formatted() {
      if (!formattingAttempted) {
        if (render && documentDiagnostics.length === 0) {
          const body = spec.formatted;
          if (body !== undefined)
            formatted = `${document.prefix}${body}${document.suffix}`;
        }
        formattingAttempted = true;
      }
      return formatted;
    },
  };
}

/** Analyze a Spec document by reusing its existing Langium layout and Markdown envelope. */
export function analyzeSpecDocument(
  document: SpecDocument,
  observer?: SpecArtifactCodecObserver,
  options?: FormattingOptions,
): SpecDocumentAnalysis {
  return analyzeSpecDocumentLayout(document, observer, options);
}

/** Validate a Spec document and retain its source model without rendering text. */
export function validateSpecDocument(
  document: SpecDocument,
  observer?: SpecArtifactCodecObserver,
): SpecDocumentAnalysis {
  return analyzeSpecDocumentLayout(document, observer, undefined, false);
}

export function formatLayout(
  layout: ParsedLayout,
  observer?: SpecArtifactCodecObserver,
  options?: FormattingOptions,
): string {
  return formattedSpec(analyzeSpecLayout(layout, observer, options));
}

export function formatSpec(
  source: string,
  observer?: SpecArtifactCodecObserver,
  options?: FormattingOptions,
): string {
  return formattedSpec(analyzeSpecArtifact(source, observer, options));
}

export function formatDocument(
  document: SpecDocument,
  observer?: SpecArtifactCodecObserver,
  options?: FormattingOptions,
): string {
  if (document.documentIssues.length)
    throw new SpecDocumentError(document.documentIssues);
  const analysis = analyzeSpecDocument(document, observer, options);
  if (analysis.layout.syntaxIssues.length)
    throw new SpecSyntaxError(analysis.layout.syntaxIssues);
  if (analysis.diagnostics.length)
    throw new SpecValidationError(analysis.diagnostics);
  return analysis.formatted!;
}
