import type { ParsedLayout, SourceLine } from "./parser.js";
import { Result, Schema, SchemaIssue } from "effect";
import { SpecModelSchema } from "./spec-schema.js";
import type {
  Attack,
  CompositionModel,
  CoverageRow,
  Invariant,
  ModelDeclaration,
  OpenItem,
  Operation,
  Requirement,
  SpecHeader,
  SpecLineNode,
  SpecModel,
  SpecSection,
  SpecTest,
  StableDeclaration,
  StableReference,
} from "./spec-schema.js";

export { SpecModelSchema } from "./spec-schema.js";
export type {
  Attack,
  AttackDisposition,
  CompositionBoundary,
  CompositionModel,
  CompositionUse,
  CoverageRow,
  Invariant,
  ModelDeclaration,
  OpenItem,
  Operation,
  ReferenceKind,
  Requirement,
  SpecHeader,
  SpecLineNode,
  SpecModel,
  SpecSection,
  SpecTest,
  StableDeclaration,
  StableKind,
  StableReference,
} from "./spec-schema.js";

import {
  parseReference,
  parseReferenceArray,
  parseReferenceArrayPrefix,
} from "./spec-references.js";

const sectionNames = new Set([
  "requirements",
  "open",
  "model",
  "operations",
  "algorithm",
  "composition",
  "rules",
  "coverage",
  "attacks",
  "tests",
]);

const metadataNames = [
  "status",
  "basis",
  "location",
  "realized_by",
  "derives_from",
  "provides",
] as const;

type MetadataName = (typeof metadataNames)[number];

interface MutableLineNode {
  content: string;
  line: number;
  indentation: number;
  span: SourceLine["span"];
  contentSpan: SourceLine["contentSpan"];
  children: MutableLineNode[];
}

interface ParsedField {
  key: string;
  value: string;
}

const alignedOperationFieldNames = [
  "fails",
  "requires",
  "ensures",
  "publishes",
  "completes",
  "interruption",
] as const;

const canonicalFieldNames = new Set([
  ...metadataNames,
  "source",
  "must",
  "supersedes",
  "reason",
  "assume",
  "outcome",
  "blocked_by",
  "enforced_by",
  "proven_by",
  "open_by",
  "argument",
  ...alignedOperationFieldNames,
  "lifetime",
  "state",
  "derived",
  "kind",
  "found_in",
  "role",
  "reuse",
  "input",
  "returns",
  "needs",
  "policy",
  "protocol",
  "facts",
  "hides",
]);

function lineTree(lines: readonly SourceLine[]): SpecLineNode[] {
  const roots: MutableLineNode[] = [];
  const stack: MutableLineNode[] = [];

  for (const sourceLine of lines) {
    const content = sourceLine.content.trimEnd();
    if (!content) continue;

    const node: MutableLineNode = {
      content,
      line: sourceLine.number,
      indentation: sourceLine.indentation.length,
      span: sourceLine.span,
      contentSpan: sourceLine.contentSpan,
      children: [],
    };
    while (stack.at(-1) && stack.at(-1)!.indentation >= node.indentation) {
      stack.pop();
    }
    const parent = stack.at(-1);
    if (parent) parent.children.push(node);
    else roots.push(node);
    stack.push(node);
  }

  return roots;
}

function parseField(content: string): ParsedField | undefined {
  const match = /^([A-Za-z][A-Za-z0-9_-]*)(?:\s+(.*))?$/.exec(content);
  if (!match) return undefined;
  return { key: match[1]!, value: match[2] ?? "" };
}

export function fieldValueColumn(parent: SpecLineNode): number {
  const width = Math.max(
    0,
    ...parent.children.flatMap((child) => {
      const field = parseField(child.content);
      return field && canonicalFieldNames.has(field.key)
        ? [field.key.length]
        : [];
    }),
  );
  return parent.indentation + 4 + width + 2;
}

export function foldArrayContinuations(
  value: string,
  children: readonly SpecLineNode[],
  column: number,
  startLine: number,
): { readonly value: string; readonly consumed: ReadonlySet<number> } {
  if (!value.trimStart().startsWith("[") || value.includes("]"))
    return { value, consumed: new Set() };
  let folded = value.trimEnd();
  let itemContinuation = false;
  const consumed = new Set<number>();
  let previousLine = startLine;
  for (const child of children) {
    if (child.line !== previousLine + 1 || child.indentation !== column)
      return { value, consumed: new Set() };
    const part = child.content.trim();
    const chunk = softWrapChunk(part);
    folded += itemContinuation ? chunk.value : ` ${chunk.value}`;
    itemContinuation = chunk.marked;
    consumed.add(child.line);
    previousLine = child.line;
    if (!itemContinuation && part.includes("]"))
      return { value: folded, consumed };
  }
  return { value, consumed: new Set() };
}

function softWrapChunk(
  value: string,
):
  | { readonly marked: false; readonly value: string }
  | { readonly marked: true; readonly value: string } {
  const trailingSlashes = /(\\+)$/.exec(value)?.[1];
  if (!trailingSlashes) return { marked: false, value };

  if (trailingSlashes.length % 2 === 0) {
    return {
      marked: false,
      value: `${value.slice(0, -trailingSlashes.length)}${"\\".repeat(trailingSlashes.length / 2)}`,
    };
  }

  const withoutMarker = value.slice(0, -1);
  const escapedSlashes = /(\\+)$/.exec(withoutMarker)?.[1];
  if (!escapedSlashes) return { marked: true, value: withoutMarker };
  return {
    marked: true,
    value: `${withoutMarker.slice(0, -escapedSlashes.length)}${"\\".repeat(escapedSlashes.length / 2)}`,
  };
}

/** Fold only explicitly marked, value-column-aligned physical soft wraps. */
export function foldSoftWrapContinuations(
  value: string,
  children: readonly SpecLineNode[],
  column: number,
  startLine: number,
): { readonly value: string; readonly consumed: ReadonlySet<number> } {
  const first = softWrapChunk(value);
  if (!first.marked) return { value: first.value, consumed: new Set() };

  const nextAt = (line: number) =>
    children.find(
      (child) => child.line === line + 1 && child.indentation === column,
    );
  if (!nextAt(startLine)) return { value, consumed: new Set() };

  let folded = first.value;
  let previousLine = startLine;
  const consumed = new Set<number>();
  while (true) {
    const child = nextAt(previousLine);
    if (!child) break;
    const chunk = softWrapChunk(child.content);
    consumed.add(child.line);
    if (!chunk.marked) {
      folded += child.content;
      break;
    }

    if (!nextAt(child.line)) {
      folded += child.content;
      break;
    }
    folded += chunk.value;
    previousLine = child.line;
  }
  return { value: folded, consumed };
}

export function foldSoftWrapValues(
  value: string,
  children: readonly SpecLineNode[],
  column: number,
  startLine: number,
): {
  readonly values: readonly string[];
  readonly consumed: ReadonlySet<number>;
} {
  const consumed = new Set<number>();
  const initial = foldSoftWrapContinuations(value, children, column, startLine);
  const values: string[] = [];
  if (value.trim() || initial.consumed.size) values.push(initial.value);
  for (const line of initial.consumed) consumed.add(line);

  for (const child of children) {
    if (consumed.has(child.line)) continue;
    const folded =
      child.indentation === column
        ? foldSoftWrapContinuations(child.content, children, column, child.line)
        : { value: child.content, consumed: new Set<number>() };
    values.push(folded.value);
    for (const line of folded.consumed) consumed.add(line);
  }
  return { values, consumed };
}

/** Canonical value column used by operation fields and wrapped signatures. */
export function operationValueColumn(node: SpecLineNode): number {
  const fields = node.children.flatMap((child) => {
    const field = parseField(child.content);
    return field &&
      alignedOperationFieldNames.includes(
        field.key as (typeof alignedOperationFieldNames)[number],
      )
      ? [field]
      : [];
  });
  const width = Math.max(0, ...fields.map(({ key }) => key.length));
  return node.indentation + 4 + width + 2;
}

function isOperationSignatureContinuation(
  node: SpecLineNode,
  child: SpecLineNode,
): boolean {
  return (
    /^[A-Za-z_$][A-Za-z0-9_$]*\s*\(/.test(node.content.trim()) &&
    child.indentation === operationValueColumn(node)
  );
}

function childFields(
  node: SpecLineNode,
  excludeOperationSignatureContinuations = false,
): Map<string, string[]> {
  const fields = new Map<string, string[]>();
  for (const child of node.children) {
    if (
      excludeOperationSignatureContinuations &&
      isOperationSignatureContinuation(node, child)
    )
      continue;
    const field = parseField(child.content);
    if (!field) continue;
    const valueColumn =
      field.key === "argument"
        ? child.indentation + field.key.length + 2
        : fieldValueColumn(node);
    const folded = foldSoftWrapValues(
      field.value,
      child.children,
      valueColumn,
      child.line,
    );
    const values = folded.values.map((value) => value.trim()).filter(Boolean);
    fields.set(field.key, [...(fields.get(field.key) ?? []), ...values]);
  }
  return fields;
}

function topFieldNodes(
  roots: readonly SpecLineNode[],
  name: MetadataName,
): SpecLineNode[] {
  return roots.filter((node) => parseField(node.content)?.key === name);
}

function valuesFor(
  nodes: readonly SpecLineNode[],
  valueColumn?: number,
): string[] {
  return nodes.flatMap((node) => {
    const field = parseField(node.content);
    if (!field) return [];
    if (field.value.trimStart().startsWith("[")) {
      const array = foldArrayContinuations(
        field.value,
        node.children,
        valueColumn ?? field.key.length + 2,
        node.line,
      );
      if (array.consumed.size)
        return [
          array.value,
          ...foldSoftWrapValues(
            "",
            node.children.filter((child) => !array.consumed.has(child.line)),
            valueColumn ?? field.key.length + 2,
            node.line,
          ).values,
        ].filter(Boolean);
    }
    const folded = foldSoftWrapValues(
      field.value,
      node.children,
      valueColumn ?? field.key.length + 2,
      node.line,
    );
    return folded.values.map((value) => value.trim()).filter(Boolean);
  });
}

function targetsFromArray(
  value: string,
  context: { readonly artifactKind: "spec"; readonly artifactId: string },
  allowSuffix = false,
): string[] {
  const references = allowSuffix
    ? parseReferenceArrayPrefix(value, context)?.references
    : parseReferenceArray(value, context);
  return references?.map((reference) => reference.target) ?? [];
}

function localStableReference(
  target: string,
  line: number,
  field: string,
  context: { readonly artifactKind: "spec"; readonly artifactId: string },
): StableReference | undefined {
  const reference = parseReference(target, context);
  if (
    reference?.artifactKind !== "spec" ||
    !reference.objectId ||
    !reference.specObjectKind
  )
    return undefined;
  return {
    target: reference.target,
    kind: reference.specObjectKind,
    id: reference.objectId,
    line,
    field,
  };
}

function localStableReferences(
  targets: readonly string[],
  line: number,
  field: string,
  context: { readonly artifactKind: "spec"; readonly artifactId: string },
): StableReference[] {
  return targets.flatMap((target) => {
    const reference = localStableReference(target, line, field, context);
    return reference ? [reference] : [];
  });
}

function sectionFor(node: SpecLineNode): SpecSection | undefined {
  const simple = node.content.trim();
  if (sectionNames.has(simple)) {
    return {
      kind: simple as SpecSection["kind"],
      title: simple,
      line: node.line,
      entries: node.children,
    };
  }
  const realization = /^realization\s+(\S+)\s*$/.exec(simple);
  if (realization) {
    return {
      kind: "realization",
      title: simple,
      target: realization[1],
      line: node.line,
      entries: node.children,
    };
  }
  const owner = /^owner\s+(.+?)\s*$/.exec(simple);
  if (owner) {
    return {
      kind: "owner",
      title: simple,
      target: owner[1],
      line: node.line,
      entries: node.children,
    };
  }
  return undefined;
}

function fieldText(node: SpecLineNode, fieldName: string): string[] {
  const result: string[] = [];
  const column = fieldValueColumn(node);
  for (const child of node.children) {
    const field = parseField(child.content);
    if (field?.key !== fieldName) continue;
    if (field.value.trimStart().startsWith("[")) {
      const array = foldArrayContinuations(
        field.value,
        child.children,
        column,
        child.line,
      );
      if (array.consumed.size) {
        result.push(array.value);
        result.push(
          ...foldSoftWrapValues(
            "",
            child.children.filter(
              (continuation) => !array.consumed.has(continuation.line),
            ),
            column,
            child.line,
          ).values,
        );
        continue;
      }
    }
    result.push(
      ...foldSoftWrapValues(field.value, child.children, column, child.line)
        .values,
    );
  }
  return result.map((value) => value.trim()).filter(Boolean);
}

function matches(nodes: readonly SpecLineNode[], pattern: RegExp) {
  return nodes.flatMap((node) => {
    const match = pattern.exec(node.content.trim());
    return match ? [{ node, match }] : [];
  });
}

function flattenNode(node: SpecLineNode): string[] {
  const content = node.content.trim();
  const recordHeader = /^(?:R\d+|Q\d+|FB\d+|RK\d+|I\d+|A\d+|T\d+) {2}/.exec(
    content,
  );
  const continuationColumn = recordHeader
    ? node.indentation + recordHeader[0].length
    : node.indentation + 4;
  const folded = foldSoftWrapContinuations(
    content,
    node.children,
    continuationColumn,
    node.line,
  );
  return [
    folded.value.trim(),
    ...node.children
      .filter((child) => !folded.consumed.has(child.line))
      .flatMap(flattenNode),
  ];
}

function projectSpecModel(layout: ParsedLayout): unknown {
  const roots = lineTree(layout.lines);
  const specHeaders = matches(roots, /^spec\s+([A-Za-z][A-Za-z0-9_-]*)\s*$/);
  const name = specHeaders[0]?.match[1] ?? "";
  const referenceContext = { artifactKind: "spec" as const, artifactId: name };
  const sections = roots.flatMap((root) => {
    const section = sectionFor(root);
    return section ? [section] : [];
  });
  const section = (kind: SpecSection["kind"]) =>
    sections.find((entry) => entry.kind === kind);
  const metadataWidth = Math.max(
    0,
    ...roots.flatMap((node) => {
      const field = parseField(node.content);
      return field && metadataNames.includes(field.key as MetadataName)
        ? [field.key.length]
        : [];
    }),
  );
  const headerValues = (name: MetadataName) =>
    valuesFor(topFieldNodes(roots, name), metadataWidth + 2);
  const header: SpecHeader = {
    status: headerValues("status"),
    basis: headerValues("basis"),
    location: headerValues("location"),
    realizedBy: headerValues("realized_by"),
    derivesFrom: valuesFor(
      topFieldNodes(roots, "derives_from"),
      metadataWidth + 2,
    ).flatMap(
      (value) =>
        parseReferenceArray(value)?.map((reference) => reference.target) ?? [],
    ),
    provides: headerValues("provides"),
  };

  const requirementEntries = matches(
    section("requirements")?.entries ?? [],
    /^R\d+(?:\s+.*)?$/,
  );
  const requirements: Requirement[] = requirementEntries.map(({ node }) => {
    const id = /^R\d+/.exec(node.content.trim())![0];
    return {
      id,
      line: node.line,
      source: fieldText(node, "source"),
      must: fieldText(node, "must"),
      sourceFieldCount: node.children.filter(
        (child) => parseField(child.content)?.key === "source",
      ).length,
      mustFieldCount: node.children.filter(
        (child) => parseField(child.content)?.key === "must",
      ).length,
      supersedes: fieldText(node, "supersedes").flatMap((value) =>
        targetsFromArray(value, referenceContext),
      ),
    };
  });

  const openEntries = matches(
    section("open")?.entries ?? [],
    /^(Q|FB|RK)\d+(?:\s+.*)?$/,
  );
  const openItems: OpenItem[] = openEntries.map(({ node, match }) => {
    const kind = match[1] as OpenItem["kind"];
    const id = /^(?:Q|FB|RK)\d+/.exec(node.content.trim())![0];
    const folded = foldSoftWrapContinuations(
      node.content.trim(),
      node.children,
      node.indentation + id.length + 2,
      node.line,
    );
    const description = folded.value.trim().slice(id.length).trim();
    return {
      kind,
      id,
      line: node.line,
      description,
      descriptionContinuations: node.children
        .filter(
          (child) =>
            !folded.consumed.has(child.line) &&
            !["assume", "outcome"].includes(
              parseField(child.content)?.key ?? "",
            ),
        )
        .flatMap(flattenNode),
      assumes: fieldText(node, "assume"),
      outcomes: fieldText(node, "outcome"),
    };
  });

  const modelDefinitions: ModelDeclaration[] = (
    section("model")?.entries ?? []
  ).flatMap((node) => {
    const match = /^([A-Za-z][A-Za-z0-9_]*)\s*=/.exec(node.content.trim());
    return match
      ? [
          {
            name: match[1]!,
            line: node.line,
            expressionLines: flattenNode(node),
          },
        ]
      : [];
  });

  const modelTransitions = (section("model")?.entries ?? [])
    .filter((node) => node.content.trim() === "transitions")
    .flatMap((node) => node.children);
  const transitions = matches(modelTransitions, /^ST\d+\b/).map(({ node }) => ({
    kind: "ST" as const,
    id: /^ST\d+/.exec(node.content.trim())![0],
    line: node.line,
    context: "model.transitions",
  }));

  const owners = sections
    .filter((entry) => entry.kind === "owner")
    .map((entry) => ({ name: entry.target!, line: entry.line }));
  const invariantNodes = owners.flatMap((owner) => {
    const ownerNode = roots.find((root) => root.line === owner.line);
    return (ownerNode?.children ?? [])
      .filter((node) => node.content.trim() === "invariants")
      .flatMap((node) => node.children);
  });
  const invariantEntries = matches(invariantNodes, /^I\d+\b/);
  const invariants: Invariant[] = invariantEntries.map(({ node }) => {
    const id = /^I\d+/.exec(node.content.trim())![0];
    const folded = foldSoftWrapContinuations(
      node.content.trim(),
      node.children,
      node.indentation + id.length + 2,
      node.line,
    );
    const text = folded.value.trim();
    const citation = /\[[^\]]*\]\s*$/.exec(text);
    const citationReferences = citation
      ? (parseReferenceArray(citation[0], referenceContext) ?? [])
      : [];
    return {
      id,
      line: node.line,
      statement: citation
        ? text.slice(id.length, text.length - citation[0].length).trim()
        : text.slice(id.length).trim(),
      requirementRefs: citationReferences.map((reference) => reference.target),
    };
  });

  const operationEntries = (section("operations")?.entries ?? []).flatMap(
    (node) => {
      const match = /^([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/.exec(
        node.content.trim(),
      );
      return match ? [{ node, match }] : [];
    },
  );
  const operations: Operation[] = operationEntries.map(({ node, match }) => {
    const continuations = node.children.filter((child) =>
      isOperationSignatureContinuation(node, child),
    );
    const folded = foldSoftWrapContinuations(
      node.content.trim(),
      continuations,
      operationValueColumn(node),
      node.line,
    );
    return {
      name: match[1]!,
      signature: [
        folded.value.trim(),
        ...continuations
          .filter((child) => !folded.consumed.has(child.line))
          .map((child) => child.content.trim()),
      ].join(" "),
      line: node.line,
      fields: childFields(node, true),
    };
  });

  const coverageNodes = section("coverage")?.entries ?? [];
  const coverage: CoverageRow[] = matches(
    coverageNodes,
    /^@(?:spec\.[A-Za-z][A-Za-z0-9_-]*\.(?:FB|RK|ST|R|Q|I|A|T)\d+|(?:FB|RK|ST|R|Q|I|A|T)\d+)(?:\s|$)/,
  ).map(({ node }) => {
    const requirementRef = node.content.trim().split(/\s+/, 1)[0]!;
    const id =
      parseReference(requirementRef, referenceContext)?.objectId ??
      requirementRef;
    const enforcedByText = fieldText(node, "enforced_by");
    const provenByText = fieldText(node, "proven_by");
    const openByText = fieldText(node, "open_by");
    return {
      requirementId: id,
      requirementRef,
      line: node.line,
      enforcedByText,
      enforcedBy: enforcedByText.flatMap((value) =>
        targetsFromArray(value, referenceContext, true),
      ),
      provenByText,
      provenBy: provenByText.flatMap((value) =>
        targetsFromArray(value, referenceContext),
      ),
      openByText,
      openBy: openByText.flatMap((value) =>
        targetsFromArray(value, referenceContext),
      ),
    };
  });

  const attackEntries = matches(
    section("attacks")?.entries ?? [],
    /^A\d+\s+(.+)$/,
  );
  const attacks: Attack[] = attackEntries.map(({ node }) => {
    const id = /^A\d+/.exec(node.content.trim())![0];
    const folded = foldSoftWrapContinuations(
      node.content.trim(),
      node.children,
      node.indentation + id.length + 2,
      node.line,
    );
    return {
      id,
      line: node.line,
      scenario: folded.value.trim().slice(id.length).trim(),
      dispositions: node.children.flatMap((child) => {
        const field = parseField(child.content);
        return field?.key === "blocked_by" || field?.key === "outcome"
          ? [field.key]
          : [];
      }),
      dispositionText: node.children.flatMap((child) => {
        const field = parseField(child.content);
        return field?.key === "blocked_by" || field?.key === "outcome"
          ? [
              {
                kind: field.key,
                text: foldSoftWrapValues(
                  field.value,
                  child.children,
                  fieldValueColumn(node),
                  child.line,
                )
                  .values.map((value) => value.trim())
                  .filter(Boolean),
              },
            ]
          : [];
      }),
    };
  });

  const testEntries = matches(section("tests")?.entries ?? [], /^T\d+\s+(.+)$/);
  const tests: SpecTest[] = testEntries.map(({ node }) => {
    const id = /^T\d+/.exec(node.content.trim())![0];
    const folded = foldSoftWrapContinuations(
      node.content.trim(),
      node.children,
      node.indentation + id.length + 2,
      node.line,
    );
    return {
      id,
      line: node.line,
      description: folded.value.trim().slice(id.length).trim(),
    };
  });

  const declarations: StableDeclaration[] = [
    ...requirements.map((entry) => ({
      kind: "R" as const,
      id: entry.id,
      line: entry.line,
      context: "requirements",
    })),
    ...openItems.map((entry) => ({
      kind: entry.kind,
      id: entry.id,
      line: entry.line,
      context: "open",
    })),
    ...transitions,
    ...invariants.map((entry) => ({
      kind: "I" as const,
      id: entry.id,
      line: entry.line,
      context: "owner.invariants",
    })),
    ...attacks.map((entry) => ({
      kind: "A" as const,
      id: entry.id,
      line: entry.line,
      context: "attacks",
    })),
    ...tests.map((entry) => ({
      kind: "T" as const,
      id: entry.id,
      line: entry.line,
      context: "tests",
    })),
  ];

  const compositionNode = roots.find(
    (node) => node.content.trim() === "composition",
  );
  const compositionGroup = (name: string) =>
    compositionNode?.children.find((node) => node.content.trim() === name);
  const flowNode = compositionGroup("flow");
  const usesNode = compositionGroup("uses");
  const boundariesNode = compositionGroup("boundaries");
  const composition: CompositionModel | undefined = compositionNode
    ? {
        flow: flowNode?.children.flatMap(flattenNode) ?? [],
        uses: (usesNode?.children ?? []).map((node) => ({
          name: node.content.trim(),
          line: node.line,
          fields: childFields(node),
        })),
        boundaries: (boundariesNode?.children ?? []).flatMap((node) => {
          const match = /^(.+?)\s*->\s*(.+?)$/.exec(node.content.trim());
          return match
            ? [
                {
                  from: match[1]!.trim(),
                  to: match[2]!.trim(),
                  line: node.line,
                  fields: childFields(node),
                },
              ]
            : [];
        }),
      }
    : undefined;

  const references: StableReference[] = [
    ...requirements.flatMap((requirement) => {
      const record = section("requirements")?.entries.find(
        (entry) => entry.line === requirement.line,
      );
      if (!record) return [];
      return record.children.flatMap((node) => {
        const field = parseField(node.content);
        if (field?.key !== "supersedes") return [];
        const array = foldArrayContinuations(
          field.value,
          node.children,
          fieldValueColumn(record),
          node.line,
        );
        return localStableReferences(
          targetsFromArray(array.value, referenceContext),
          node.line,
          "supersedes",
          referenceContext,
        );
      });
    }),
    ...invariants.flatMap((invariant) =>
      localStableReferences(
        invariant.requirementRefs,
        invariant.line,
        "invariant citation",
        referenceContext,
      ),
    ),
    ...coverage.flatMap((row) => [
      ...localStableReferences(
        [row.requirementRef],
        row.line,
        "coverage",
        referenceContext,
      ),
      ...localStableReferences(
        row.enforcedBy,
        row.line,
        "enforced_by",
        referenceContext,
      ),
      ...localStableReferences(
        row.provenBy,
        row.line,
        "proven_by",
        referenceContext,
      ),
      ...localStableReferences(
        row.openBy,
        row.line,
        "open_by",
        referenceContext,
      ),
    ]),
  ];

  return {
    name,
    header,
    sections,
    lines: layout.lines,
    roots,
    declarations,
    references,
    requirements,
    openItems,
    modelDefinitions,
    invariants,
    operations,
    ...(composition ? { composition } : {}),
    coverage,
    attacks,
    tests,
    owners,
  };
}

export interface SpecModelSchemaDiagnostic {
  readonly code: "SPEC_MODEL_SCHEMA";
  readonly line: number;
  readonly message: string;
}

export interface SpecModelBuildResult {
  readonly model: SpecModel;
  readonly diagnostics: readonly SpecModelSchemaDiagnostic[];
  readonly admitted: boolean;
}

interface FormattedSchemaIssue {
  readonly path: readonly PropertyKey[];
  readonly message: string;
}

function formattedSchemaIssues(
  issue: SchemaIssue.Issue,
  path: readonly PropertyKey[] = [],
): FormattedSchemaIssue[] {
  switch (issue._tag) {
    case "Pointer":
      return formattedSchemaIssues(issue.issue, [...path, ...issue.path]);
    case "Composite":
    case "AnyOf":
      return issue.issues.flatMap((child) =>
        formattedSchemaIssues(child, path),
      );
    case "Filter":
    case "Encoding":
      return formattedSchemaIssues(issue.issue, path);
    default:
      return [{ path, message: SchemaIssue.makeFormatterDefault()(issue) }];
  }
}

function diagnosticLine(
  projection: unknown,
  path: readonly PropertyKey[],
): number {
  if (typeof projection !== "object" || projection === null) return 1;

  let current: unknown = projection;
  let line = 1;
  const lines = "lines" in projection ? projection.lines : undefined;
  if (Array.isArray(lines) && typeof lines[0]?.number === "number")
    line = lines[0].number;

  for (const part of path) {
    if (
      typeof current !== "object" ||
      current === null ||
      !Reflect.has(current, part)
    )
      break;
    current = Reflect.get(current, part);
    if (typeof current !== "object" || current === null) continue;
    const sourceLine = "line" in current ? current.line : undefined;
    const physicalLine = "number" in current ? current.number : undefined;
    if (typeof sourceLine === "number" && Number.isFinite(sourceLine))
      line = sourceLine;
    else if (typeof physicalLine === "number" && Number.isFinite(physicalLine))
      line = physicalLine;
  }
  return line;
}

function displaySchemaPath(path: readonly PropertyKey[]): string {
  return path.reduce<string>(
    (formatted, part) =>
      typeof part === "number"
        ? `${formatted}[${part}]`
        : `${formatted}.${String(part)}`,
    "model",
  );
}

function emptySpecModel(name: string): SpecModel {
  return {
    name,
    header: {
      status: [],
      basis: [],
      location: [],
      realizedBy: [],
      derivesFrom: [],
      provides: [],
    },
    sections: [],
    lines: [],
    roots: [],
    declarations: [],
    references: [],
    requirements: [],
    openItems: [],
    modelDefinitions: [],
    invariants: [],
    operations: [],
    coverage: [],
    attacks: [],
    tests: [],
    owners: [],
  };
}

function projectionName(projection: unknown): string {
  if (
    typeof projection !== "object" ||
    projection === null ||
    !("name" in projection)
  ) {
    return "";
  }
  return typeof projection.name === "string" ? projection.name : "";
}

export function decodeSpecModelProjection(
  projection: unknown,
  onSchemaDecode?: (kind: "spec") => void,
): SpecModelBuildResult {
  onSchemaDecode?.("spec");
  const decoded = Schema.decodeUnknownResult(SpecModelSchema, {
    errors: "all",
  })(projection);
  if (Result.isSuccess(decoded)) {
    return { model: decoded.success, diagnostics: [], admitted: true };
  }

  const diagnostics = formattedSchemaIssues(decoded.failure.issue).map(
    ({ path, message }) => ({
      code: "SPEC_MODEL_SCHEMA" as const,
      line: diagnosticLine(projection, path),
      message: `${message} at ${displaySchemaPath(path)}.`,
    }),
  );
  return {
    model: emptySpecModel(projectionName(projection)),
    diagnostics,
    admitted: false,
  };
}

export function buildSpecModelWithDiagnostics(
  layout: ParsedLayout,
  onSchemaDecode?: (kind: "spec") => void,
): SpecModelBuildResult {
  return decodeSpecModelProjection(projectSpecModel(layout), onSchemaDecode);
}

export function buildSpecModel(layout: ParsedLayout): SpecModel {
  return buildSpecModelWithDiagnostics(layout).model;
}
