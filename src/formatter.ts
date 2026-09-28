import { parseLayout, type ParsedLayout } from "./parser.js";
import {
  foldSoftWrapContinuations,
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
}

interface Field {
  readonly key: string;
  readonly value: string;
}

function parseField(content: string): Field | undefined {
  const match = /^([A-Za-z][A-Za-z0-9_-]*)(?:\s+(.*))?$/.exec(
    content.trimEnd(),
  );
  return match ? { key: match[1]!, value: match[2] ?? "" } : undefined;
}

function matching(
  nodes: readonly SpecLineNode[],
  pattern: RegExp,
): SpecLineNode[] {
  return nodes.filter((node) => pattern.test(node.content.trim()));
}

function titledId(content: string, pattern: RegExp): string {
  const match = pattern.exec(content.trim());
  if (!match) return content.trimEnd();
  return match[2] ? `${match[1]}  ${match[2].trim()}` : match[1]!;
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

const maximumSpecLineLength = 100;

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
    const chunkCapacity = maximumSpecLineLength - valueColumn - 1;
    if (finalCapacity <= 0 || chunkCapacity <= 0)
      throw new Error(
        "Cannot wrap a Spec array item within the 100-column limit.",
      );

    const lines: string[] = [];
    let remaining = item;
    while (remaining.length > finalCapacity) {
      lines.push(`${continuation}${remaining.slice(0, chunkCapacity)}\\`);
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

function escapeTrailingSlashes(value: string): string {
  const slashes = /(\\+)$/.exec(value)?.[1];
  if (!slashes) return value;
  return `${value.slice(0, -slashes.length)}${"\\".repeat(slashes.length * 2)}`;
}

function markSoftWrap(value: string, preserveTrailingSlash = false): string {
  const content = preserveTrailingSlash ? escapeTrailingSlashes(value) : value;
  return `${content}\\`;
}

function wrapWords(
  value: string,
  firstPrefix: string,
  continuationPrefix: string,
  preserveFinalWrapMarker = false,
): string[] {
  const trimmed = value.trim();
  const words = Array.from(trimmed.matchAll(/\S+/g));
  if (!words.length) return [`${firstPrefix}${value}`];

  const result: string[] = [];
  let current = firstPrefix;
  let hasWord = false;
  let previousEnd = 0;
  for (const [index, match] of words.entries()) {
    const word = match[0];
    const separator =
      index === 0 ? "" : trimmed.slice(previousEnd, match.index);
    const next = `${current}${separator}${word}`;
    if (next.length <= maximumSpecLineLength - 2) {
      current = next;
      hasWord = true;
      previousEnd = match.index + word.length;
      continue;
    }
    if (hasWord) {
      const wrapped = `${current}${separator}`;
      if (wrapped.length + 1 > maximumSpecLineLength)
        throw new Error("Cannot wrap a Spec line within the 100-column limit.");
      result.push(markSoftWrap(wrapped));
      current = continuationPrefix;
      hasWord = false;
    }

    const availableWithMarker = maximumSpecLineLength - current.length - 1;
    if (availableWithMarker <= 0)
      throw new Error("Cannot wrap a Spec line within the 100-column limit.");
    if (word.length > availableWithMarker) {
      let remaining = word;
      const escapedRemainderLength = (chunk: string) => {
        const trailingSlashes = /(\\+)$/.exec(chunk)?.[1];
        const escapedWidth =
          index === words.length - 1 &&
          !preserveFinalWrapMarker &&
          trailingSlashes !== undefined &&
          trailingSlashes.length % 2 === 1
            ? trailingSlashes.length
            : 0;
        return chunk.length + escapedWidth;
      };
      while (
        escapedRemainderLength(remaining) >
        maximumSpecLineLength - current.length
      ) {
        let capacity = maximumSpecLineLength - current.length - 1;
        if (capacity <= 0)
          throw new Error(
            "Cannot wrap a Spec line within the 100-column limit.",
          );
        let chunk = remaining.slice(0, capacity);
        if (chunk.length && /[\uD800-\uDBFF]$/.test(chunk))
          chunk = chunk.slice(0, -1);
        while (chunk.length > 0) {
          const trailingSlashes = /(\\+)$/.exec(chunk)?.[1]?.length ?? 0;
          if (
            current.length + chunk.length + trailingSlashes + 1 <=
            maximumSpecLineLength
          )
            break;
          chunk = chunk.slice(0, -1);
          if (/[\uD800-\uDBFF]$/.test(chunk)) chunk = chunk.slice(0, -1);
        }
        if (!chunk)
          throw new Error(
            "Cannot wrap a Spec line within the 100-column limit.",
          );
        result.push(markSoftWrap(`${current}${chunk}`, true));
        remaining = remaining.slice(chunk.length);
        current = continuationPrefix;
      }
      current += remaining;
      hasWord = true;
    } else {
      current += word;
      hasWord = true;
    }
    previousEnd = match.index + word.length;
  }
  if (current.length) {
    const trailingSlashes = /(\\+)$/.exec(current)?.[1];
    const finalLine =
      !preserveFinalWrapMarker &&
      trailingSlashes !== undefined &&
      trailingSlashes.length % 2 === 1
        ? escapeTrailingSlashes(current)
        : current;
    if (finalLine.length > maximumSpecLineLength)
      throw new Error(
        "Cannot escape a Spec prose line within the 100-column limit.",
      );
    result.push(finalLine);
  }
  return result;
}

function wrapLongLine(
  line: string,
  valueColumn?: number,
  continuationColumn?: number,
  indentationWidth = 4,
  preserveFinalWrapMarker = false,
): string[] {
  if (line.length <= maximumSpecLineLength) return [line];

  if (valueColumn !== undefined) {
    const arrayLines = wrapReferenceArray(line, valueColumn);
    if (arrayLines) return arrayLines;
    return wrapWords(
      line.slice(valueColumn),
      line.slice(0, valueColumn),
      " ".repeat(valueColumn),
      preserveFinalWrapMarker,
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
      preserveFinalWrapMarker,
    );
  if (/^[A-Za-z_$][A-Za-z0-9_$]*\s*\(/.test(body))
    return wrapWords(
      body,
      line.slice(0, indentation),
      " ".repeat(indentation + indentationWidth),
      preserveFinalWrapMarker,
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
    preserveFinalWrapMarker,
  );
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
  const separators = new Set<number>();
  const compactBefore = new Set<number>();

  const setLine = (
    node: SpecLineNode,
    spaces: number,
    text = node.content.trimEnd(),
  ) => {
    indentation.set(node.line, spaces);
    content.set(node.line, text);
  };
  const generic = (node: SpecLineNode, spaces: number) => {
    setLine(node, spaces);
    for (const child of node.children)
      generic(child, spaces + indentationWidth);
  };
  const separate = (nodes: readonly SpecLineNode[]) => {
    for (const node of nodes.slice(1)) separators.add(node.line);
  };
  const compact = (nodes: readonly SpecLineNode[]) => {
    for (const node of nodes.slice(1)) compactBefore.add(node.line);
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
    for (const { node, field } of fields) {
      setLine(
        node,
        fieldIndent,
        `${field.key}${" ".repeat(width - field.key.length + 2)}${field.value}`.trimEnd(),
      );
      valueColumn.set(node.line, valueIndent);
      for (const continuation of node.children) {
        generic(continuation, valueIndent);
        valueColumn.set(continuation.line, valueIndent);
      }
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

  for (const root of model.roots) {
    const field = parseField(root.content);
    if (/^spec\s+[A-Za-z][A-Za-z0-9_-]*$/.test(root.content.trim())) {
      setLine(root, 0);
    } else if (field && metadataNames.has(field.key)) {
      setLine(
        root,
        0,
        `${field.key}${" ".repeat(metadataWidth - field.key.length + 2)}${field.value}`.trimEnd(),
      );
      for (const child of root.children) generic(child, metadataValueIndent);
      valueColumn.set(root.line, metadataValueIndent);
      for (const child of root.children)
        valueColumn.set(child.line, metadataValueIndent);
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
          const wrappedTitle = foldSoftWrapContinuations(
            record.content.trim(),
            record.children,
            sourceTitleColumn,
            record.line,
          );
          setLine(
            record,
            indentationWidth,
            titledId(record.content, /^(R\d+)(?:\s+(.*))?$/),
          );
          alignFields(
            record,
            indentationWidth,
            ["source", "must", "supersedes", "reason"],
            undefined,
            wrappedTitle.consumed,
          );
          for (const child of record.children)
            if (wrappedTitle.consumed.has(child.line))
              generic(child, titleColumn);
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
          const wrappedTitle = foldSoftWrapContinuations(
            record.content.trim(),
            record.children,
            sourceTitleColumn,
            record.line,
          );
          setLine(
            record,
            indentationWidth,
            titledId(record.content, /^(Q\d+|FB\d+|RK\d+)(?:\s+(.*))?$/),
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
              generic(child, titleColumn);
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
              setLine(
                invariant,
                indentationWidth * 2,
                titledId(invariant.content, /^(I\d+)(?:\s+(.*))?$/),
              );
              for (const child of invariant.children)
                generic(child, indentationWidth * 3);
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
            for (const child of argument.children) {
              generic(child, argumentValueColumn);
              valueColumn.set(child.line, argumentValueColumn);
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
            `${item.key}${" ".repeat(width - item.key.length + 2)}${item.value}`.trimEnd(),
          );
          valueColumn.set(entry.line, valueIndent);
          for (const continuation of entry.children) {
            generic(continuation, valueIndent);
            valueColumn.set(continuation.line, valueIndent);
          }
        }
        break;
      }
      case "realization": {
        const renderRows = (rows: readonly SpecLineNode[], spaces: number) => {
          const onlySoftWraps = (node: SpecLineNode) => {
            const folded = foldSoftWrapContinuations(
              node.content.trim(),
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
        separate(rows);
        for (const row of rows) {
          setLine(row, indentationWidth);
          alignFields(row, indentationWidth, [
            "enforced_by",
            "proven_by",
            "open_by",
          ]);
        }
        break;
      }
      case "attacks": {
        const records = matching(entries, /^A\d+\s+/);
        separate(records);
        for (const attack of records) {
          const id = /^A\d+/.exec(attack.content.trim())![0];
          const titleColumn = indentationWidth + id.length + 2;
          const sourceTitleColumn = attack.indentation + id.length + 2;
          const wrappedTitle = foldSoftWrapContinuations(
            attack.content.trim(),
            attack.children,
            sourceTitleColumn,
            attack.line,
          );
          setLine(
            attack,
            indentationWidth,
            titledId(attack.content, /^(A\d+)(?:\s+(.*))?$/),
          );
          alignFields(
            attack,
            indentationWidth,
            ["blocked_by", "outcome"],
            indentationWidth * 2,
            wrappedTitle.consumed,
          );
          for (const child of attack.children)
            if (wrappedTitle.consumed.has(child.line))
              generic(child, titleColumn);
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
          const wrappedTitle = foldSoftWrapContinuations(
            specTest.content.trim(),
            specTest.children,
            sourceTitleColumn,
            specTest.line,
          );
          setLine(
            specTest,
            indentationWidth,
            titledId(specTest.content, /^(T\d+)(?:\s+(.*))?$/),
          );
          for (const child of specTest.children)
            generic(
              child,
              wrappedTitle.consumed.has(child.line)
                ? titleColumn
                : indentationWidth * 2,
            );
        }
        break;
      }
    }
  }

  const rendered: string[] = [];
  const renderedLineNumbers: number[] = [];
  const sourceLines = layout.source.replace(/\r\n?/g, "\n").split("\n");
  const lineOffset = (layout.lines[0]?.number ?? 1) - 1;
  for (let index = 0; index < sourceLines.length; index += 1) {
    const lineNumber = index + 1 + lineOffset;
    const original = canonicalLocalReferences(
      sourceLines[index]!.trimEnd(),
      model,
      lineNumber,
    );
    if (!original.trim()) {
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
    const text = canonicalLocalReferences(
      content.get(lineNumber) ?? original.trimStart(),
      model,
      lineNumber,
    );
    rendered.push(`${" ".repeat(indent ?? 0)}${text}`);
    renderedLineNumbers.push(lineNumber);
  }
  while (rendered.length && rendered[0] === "") rendered.shift();
  while (rendered.length && rendered.at(-1) === "") rendered.pop();
  const physicalLineByNumber = new Map(
    layout.lines.map((sourceLine) => [sourceLine.number, sourceLine]),
  );
  return `${rendered
    .flatMap((line, index) => {
      const lineNumber = renderedLineNumbers[index]!;
      const headingPrefixLength =
        /^(?:\s*)(?:R\d+|Q\d+|FB\d+|RK\d+|I\d+|A\d+|T\d+) {2}/.exec(line)?.[0]
          .length;
      const valueIndent =
        valueColumn.get(lineNumber) ??
        continuationColumn.get(lineNumber) ??
        headingPrefixLength;
      const hasFollowingWrap =
        valueIndent !== undefined &&
        physicalLineByNumber.get(lineNumber + 1)?.indentation.length ===
          valueIndent;
      return wrapLongLine(
        line,
        valueColumn.get(lineNumber),
        continuationColumn.get(lineNumber),
        indentationWidth,
        hasFollowingWrap,
      );
    })
    .join("\n")}\n`;
}

function analyzeSpecLayout(
  layout: ParsedLayout,
  observer?: SpecArtifactCodecObserver,
  options?: FormattingOptions,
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
  const formatted =
    layout.syntaxIssues.length === 0 && locatedDiagnostics.length === 0
      ? canonicalize(layout, model, indentationWidth)
      : undefined;
  return { layout, model, diagnostics: locatedDiagnostics, formatted };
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

/** Analyze a Spec document by reusing its existing Langium layout and Markdown envelope. */
export function analyzeSpecDocument(
  document: SpecDocument,
  observer?: SpecArtifactCodecObserver,
  options?: FormattingOptions,
): SpecDocumentAnalysis {
  const spec = analyzeSpecLayout(document.layout, observer, options);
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
  const formatted =
    documentDiagnostics.length === 0 && spec.formatted !== undefined
      ? `${document.prefix}${spec.formatted}${document.suffix}`
      : undefined;
  return {
    ...spec,
    document,
    diagnostics,
    formatted,
  };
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
