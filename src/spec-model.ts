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

function topFieldNodes(
  roots: readonly SpecLineNode[],
  name: MetadataName,
): SpecLineNode[] {
  return roots.filter((node) => parseField(node.content)?.key === name);
}

function valuesFor(nodes: readonly SpecLineNode[]): string[] {
  return nodes.flatMap((node) => {
    const field = parseField(node.content);
    if (!field) return [];
    return [
      field.value,
      ...node.children.map((child) => child.content.trim()),
    ].filter(Boolean);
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
  for (const child of node.children) {
    const field = parseField(child.content);
    if (field?.key !== fieldName) continue;
    result.push(
      field.value,
      ...child.children.map((continuation) => continuation.content.trim()),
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
  return [node.content.trim(), ...node.children.flatMap(flattenNode)];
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
  const headerValues = (name: MetadataName) =>
    valuesFor(topFieldNodes(roots, name));
  const header: SpecHeader = {
    status: headerValues("status"),
    basis: headerValues("basis"),
    location: headerValues("location"),
    realizedBy: headerValues("realized_by"),
    derivesFrom: headerValues("derives_from").flatMap(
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
    const description = node.content.trim().slice(id.length).trim();
    return {
      kind,
      id,
      line: node.line,
      description,
      descriptionContinuations: node.children
        .filter(
          (child) =>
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
    const text = node.content.trim();
    const id = /^I\d+/.exec(text)![0];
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
  const operations: Operation[] = operationEntries.map(({ node, match }) => ({
    name: match[1]!,
    signature: node.content.trim(),
    line: node.line,
    fields: childFields(node),
  }));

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
  const attacks: Attack[] = attackEntries.map(({ node, match }) => ({
    id: /^A\d+/.exec(node.content.trim())![0],
    line: node.line,
    scenario: match[1]!.trim(),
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
              text: [
                field.value,
                ...child.children.map((line) => line.content.trim()),
              ].filter(Boolean),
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
      return (record?.children ?? []).flatMap((node) => {
        const field = parseField(node.content);
        return field?.key === "supersedes"
          ? localStableReferences(
              targetsFromArray(field.value, referenceContext),
              node.line,
              "supersedes",
              referenceContext,
            )
          : [];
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
