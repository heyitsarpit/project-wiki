import type { ParsedLayout, SourceLine } from "./parser.js";
import {
  parseQualifiedReference,
  parseReferenceArray,
  parseReferenceArrayPrefix,
} from "./spec-references.js";

export type StableKind = "R" | "Q" | "FB" | "RK" | "ST" | "I" | "A" | "T";
export type ReferenceKind = StableKind;

export interface StableDeclaration {
  readonly kind: StableKind;
  readonly id: string;
  readonly line: number;
  readonly context: string;
}

export interface StableReference {
  readonly target: string;
  readonly kind: ReferenceKind;
  readonly id: string;
  readonly line: number;
  readonly field: string;
}

export interface SpecLineNode {
  readonly content: string;
  readonly line: number;
  readonly indentation: number;
  readonly children: readonly SpecLineNode[];
}

export interface SpecHeader {
  readonly status: string[];
  readonly basis: string[];
  readonly location: string[];
  readonly realizedBy: string[];
  readonly derivesFrom: string[];
  readonly provides: string[];
}

export interface Requirement {
  readonly id: string;
  readonly line: number;
  readonly source: string[];
  readonly must: string[];
  readonly sourceFieldCount: number;
  readonly mustFieldCount: number;
  readonly supersedes: string[];
}

export interface OpenItem {
  readonly kind: "Q" | "FB" | "RK";
  readonly id: string;
  readonly line: number;
  readonly description: string;
  readonly descriptionContinuations: string[];
  readonly assumes: string[];
  readonly outcomes: string[];
}

export interface Invariant {
  readonly id: string;
  readonly line: number;
  readonly statement: string;
  readonly requirementRefs: string[];
}

export interface Operation {
  readonly name: string;
  readonly signature: string;
  readonly line: number;
  readonly fields: ReadonlyMap<string, string[]>;
}

export interface CoverageRow {
  readonly requirementId: string;
  readonly requirementRef: string;
  readonly line: number;
  readonly enforcedByText: string[];
  readonly enforcedBy: string[];
  readonly provenByText: string[];
  readonly provenBy: string[];
  readonly openByText: string[];
  readonly openBy: string[];
}

export interface Attack {
  readonly id: string;
  readonly line: number;
  readonly scenario: string;
  readonly dispositions: readonly ("blocked-by" | "outcome")[];
  readonly dispositionText: readonly AttackDisposition[];
}

export interface AttackDisposition {
  readonly kind: "blocked-by" | "outcome";
  readonly text: readonly string[];
}

export interface SpecTest {
  readonly id: string;
  readonly line: number;
  readonly description: string;
}

export interface SpecSection {
  readonly kind:
    | "requirements"
    | "open"
    | "model"
    | "owner"
    | "operations"
    | "algorithm"
    | "composition"
    | "rules"
    | "realization"
    | "coverage"
    | "attacks"
    | "tests";
  readonly title: string;
  readonly target?: string;
  readonly line: number;
  readonly entries: readonly SpecLineNode[];
}

export interface ModelDeclaration {
  readonly name: string;
  readonly line: number;
  readonly expressionLines: readonly string[];
}

export interface CompositionUse {
  readonly name: string;
  readonly line: number;
  readonly fields: ReadonlyMap<string, string[]>;
}

export interface CompositionBoundary {
  readonly from: string;
  readonly to: string;
  readonly line: number;
  readonly fields: ReadonlyMap<string, string[]>;
}

export interface CompositionModel {
  readonly flow: readonly string[];
  readonly uses: readonly CompositionUse[];
  readonly boundaries: readonly CompositionBoundary[];
}

export interface SpecModel {
  readonly name: string;
  readonly header: SpecHeader;
  readonly sections: readonly SpecSection[];
  readonly lines: readonly SourceLine[];
  readonly roots: readonly SpecLineNode[];
  readonly declarations: readonly StableDeclaration[];
  readonly references: readonly StableReference[];
  readonly requirements: readonly Requirement[];
  readonly openItems: readonly OpenItem[];
  readonly modelDefinitions: readonly ModelDeclaration[];
  readonly invariants: readonly Invariant[];
  readonly operations: readonly Operation[];
  readonly composition?: CompositionModel;
  readonly coverage: readonly CoverageRow[];
  readonly attacks: readonly Attack[];
  readonly tests: readonly SpecTest[];
  readonly owners: readonly { readonly name: string; readonly line: number }[];
}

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
  "realized-by",
  "DERIVES_FROM",
  "provides",
] as const;

type MetadataName = (typeof metadataNames)[number];

interface MutableLineNode {
  content: string;
  line: number;
  indentation: number;
  children: MutableLineNode[];
}

interface ParsedField {
  key: string;
  value: string;
}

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

function childFields(node: SpecLineNode): Map<string, string[]> {
  const fields = new Map<string, string[]>();
  for (const child of node.children) {
    const field = parseField(child.content);
    if (!field) continue;
    const values = [
      field.value,
      ...child.children.map((continuation) => continuation.content.trim()),
    ].filter(Boolean);
    fields.set(field.key, [...(fields.get(field.key) ?? []), ...values]);
  }
  return fields;
}

function topFieldNodes(roots: readonly SpecLineNode[], name: MetadataName): SpecLineNode[] {
  return roots.filter((node) => parseField(node.content)?.key === name);
}

function valuesFor(nodes: readonly SpecLineNode[]): string[] {
  return nodes.flatMap((node) => {
    const field = parseField(node.content);
    if (!field) return [];
    return [field.value, ...node.children.map((child) => child.content.trim())].filter(Boolean);
  });
}

function targetsFromArray(value: string, allowSuffix = false): string[] {
  const references = allowSuffix
    ? parseReferenceArrayPrefix(value)?.references
    : parseReferenceArray(value);
  return references?.map((reference) => reference.target) ?? [];
}

function localStableReference(
  target: string,
  line: number,
  field: string,
): StableReference | undefined {
  const reference = parseQualifiedReference(target);
  if (reference?.artifactKind !== "spec" || !reference.objectId || !reference.specObjectKind)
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
): StableReference[] {
  return targets.flatMap((target) => {
    const reference = localStableReference(target, line, field);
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
  for (const child of node.children) {
    const field = parseField(child.content);
    if (field?.key !== fieldName) continue;
    result.push(field.value, ...child.children.map((continuation) => continuation.content.trim()));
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
  return [node.content.trim(), ...node.children.flatMap(flattenNode)];
}

export function buildSpecModel(layout: ParsedLayout): SpecModel {
  const roots = lineTree(layout.lines);
  const specHeaders = matches(roots, /^spec\s+([A-Za-z][A-Za-z0-9_-]*)\s*$/);
  const sections = roots.flatMap((root) => {
    const section = sectionFor(root);
    return section ? [section] : [];
  });
  const section = (kind: SpecSection["kind"]) => sections.find((entry) => entry.kind === kind);
  const headerValues = (name: MetadataName) => valuesFor(topFieldNodes(roots, name));
  const header: SpecHeader = {
    status: headerValues("status"),
    basis: headerValues("basis"),
    location: headerValues("location"),
    realizedBy: headerValues("realized-by"),
    derivesFrom: headerValues("DERIVES_FROM").flatMap(
      (value) => parseReferenceArray(value)?.map((reference) => reference.target) ?? [],
    ),
    provides: headerValues("provides"),
  };

  const requirementEntries = matches(section("requirements")?.entries ?? [], /^R\d+(?:\s+.*)?$/);
  const requirements: Requirement[] = requirementEntries.map(({ node }) => {
    const id = /^R\d+/.exec(node.content.trim())![0];
    return {
      id,
      line: node.line,
      source: fieldText(node, "source"),
      must: fieldText(node, "must"),
      sourceFieldCount: node.children.filter((child) => parseField(child.content)?.key === "source")
        .length,
      mustFieldCount: node.children.filter((child) => parseField(child.content)?.key === "must")
        .length,
      supersedes: fieldText(node, "supersedes").flatMap((value) => targetsFromArray(value)),
    };
  });

  const openEntries = matches(section("open")?.entries ?? [], /^(Q|FB|RK)\d+(?:\s+.*)?$/);
  const openItems: OpenItem[] = openEntries.map(({ node, match }) => {
    const kind = match[1] as OpenItem["kind"];
    const id = /^(?:Q|FB|RK)\d+/.exec(node.content.trim())![0];
    const description = node.content.trim().slice(id.length).trim();
    return {
      kind,
      id,
      line: node.line,
      description,
      descriptionContinuations: node.children
        .filter((child) => !["assume", "outcome"].includes(parseField(child.content)?.key ?? ""))
        .flatMap(flattenNode),
      assumes: fieldText(node, "assume"),
      outcomes: fieldText(node, "outcome"),
    };
  });

  const modelDefinitions: ModelDeclaration[] = (section("model")?.entries ?? []).flatMap((node) => {
    const match = /^([A-Za-z][A-Za-z0-9_]*)\s*=/.exec(node.content.trim());
    return match ? [{ name: match[1]!, line: node.line, expressionLines: flattenNode(node) }] : [];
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
    const text = node.content.trim();
    const id = /^I\d+/.exec(text)![0];
    const citation = /\[[^\]]*\]\s*$/.exec(text);
    const citationReferences = citation ? (parseReferenceArray(citation[0]) ?? []) : [];
    return {
      id,
      line: node.line,
      statement: citation
        ? text.slice(id.length, text.length - citation[0].length).trim()
        : text.slice(id.length).trim(),
      requirementRefs: citationReferences.map((reference) => reference.target),
    };
  });

  const operationEntries = (section("operations")?.entries ?? []).flatMap((node) => {
    const match = /^([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/.exec(node.content.trim());
    return match ? [{ node, match }] : [];
  });
  const operations: Operation[] = operationEntries.map(({ node, match }) => ({
    name: match[1]!,
    signature: node.content.trim(),
    line: node.line,
    fields: childFields(node),
  }));

  const coverageNodes = section("coverage")?.entries ?? [];
  const coverage: CoverageRow[] = matches(coverageNodes, /^@spec\.[^\s]+(?:\s|$)/).map(
    ({ node }) => {
      const requirementRef = node.content.trim().split(/\s+/, 1)[0]!;
      const id = parseQualifiedReference(requirementRef)?.objectId ?? requirementRef;
      const enforcedByText = fieldText(node, "enforced-by");
      const provenByText = fieldText(node, "proven-by");
      const openByText = fieldText(node, "open-by");
      return {
        requirementId: id,
        requirementRef,
        line: node.line,
        enforcedByText,
        enforcedBy: enforcedByText.flatMap((value) => targetsFromArray(value, true)),
        provenByText,
        provenBy: provenByText.flatMap((value) => targetsFromArray(value)),
        openByText,
        openBy: openByText.flatMap((value) => targetsFromArray(value)),
      };
    },
  );

  const attackEntries = matches(section("attacks")?.entries ?? [], /^A\d+\s+(.+)$/);
  const attacks: Attack[] = attackEntries.map(({ node, match }) => ({
    id: /^A\d+/.exec(node.content.trim())![0],
    line: node.line,
    scenario: match[1]!.trim(),
    dispositions: node.children.flatMap((child) => {
      const field = parseField(child.content);
      return field?.key === "blocked-by" || field?.key === "outcome" ? [field.key] : [];
    }),
    dispositionText: node.children.flatMap((child) => {
      const field = parseField(child.content);
      return field?.key === "blocked-by" || field?.key === "outcome"
        ? [
            {
              kind: field.key,
              text: [field.value, ...child.children.map((line) => line.content.trim())].filter(
                Boolean,
              ),
            },
          ]
        : [];
    }),
  }));

  const testEntries = matches(section("tests")?.entries ?? [], /^T\d+\s+(.+)$/);
  const tests: SpecTest[] = testEntries.map(({ node, match }) => ({
    id: /^T\d+/.exec(node.content.trim())![0],
    line: node.line,
    description: match[1]!.trim(),
  }));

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

  const compositionNode = roots.find((node) => node.content.trim() === "composition");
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
    ...requirements.flatMap((requirement) =>
      localStableReferences(requirement.supersedes, requirement.line, "supersedes"),
    ),
    ...invariants.flatMap((invariant) =>
      localStableReferences(invariant.requirementRefs, invariant.line, "invariant citation"),
    ),
    ...coverage.flatMap((row) => [
      ...localStableReferences([row.requirementRef], row.line, "coverage"),
      ...localStableReferences(row.enforcedBy, row.line, "enforced-by"),
      ...localStableReferences(row.provenBy, row.line, "proven-by"),
      ...localStableReferences(row.openBy, row.line, "open-by"),
    ]),
  ];

  const name = specHeaders[0]?.match[1] ?? "";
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
