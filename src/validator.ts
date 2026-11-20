import type { ParsedLayout } from "./parser.js";
import type { SpecLineNode, SpecModel } from "./spec-model.js";
import { compareRepositoryText } from "./repository-order.js";
import {
  buildSpecModelWithDiagnostics,
  coverageFieldNames,
  decodeSpecModelProjection,
  fieldValueColumn,
  foldArrayContinuations,
  foldSoftWrapContinuations,
  operationValueColumn,
  splitCoverageLine,
} from "./spec-model.js";
import {
  containsUnqualifiedStableId,
  parseReference,
  parseReferenceArray,
  parseReferenceArrayPrefix,
  type QualifiedReference,
  type SpecObjectKind,
} from "./spec-references.js";

export interface Diagnostic {
  readonly code: string;
  readonly severity: "error";
  readonly line: number;
  readonly message: string;
  readonly filePath?: string;
  readonly start?: number;
  readonly end?: number;
}

const metadataNames = [
  "status",
  "basis",
  "location",
  "realized_by",
  "derives_from",
  "provides",
  "superseded_by",
] as const;

const sectionOrder = [
  "requirements",
  "open",
  "model",
  "invariants",
  "owner",
  "operations",
  "algorithm",
  "composition",
  "rules",
  "realization",
  "coverage",
  "attacks",
  "tests",
];

function lineField(node: SpecLineNode): string | undefined {
  return /^([A-Za-z][A-Za-z0-9_-]*)(?:\s|$)/.exec(node.content)?.[1];
}

function validateRecordFields(
  node: SpecLineNode,
  allowed: readonly string[],
  diagnostics: Diagnostic[],
  context: string,
): void {
  const names = new Set(allowed);
  const seen = new Set<string>();
  const recordId = /^(?:R\d+|A\d+)\s{2}/.exec(node.content.trim());
  const titleWraps = recordId
    ? foldSoftWrapContinuations(
        node.content.trim(),
        node.children,
        node.indentation + recordId[0].trimEnd().length + 2,
        node.line,
      ).consumed
    : new Set<number>();
  for (const child of node.children) {
    if (titleWraps.has(child.line)) continue;
    if (
      context.startsWith("operation ") &&
      child.indentation === operationValueColumn(node)
    )
      continue;
    const field = lineField(child);
    if (!field || !names.has(field)) {
      push(
        diagnostics,
        "UNKNOWN_RECORD_FIELD",
        child.line,
        `Unrecognized direct field in ${context}: ${child.content}.`,
      );
    } else if (seen.has(field)) {
      push(
        diagnostics,
        "DUPLICATE_RECORD_FIELD",
        child.line,
        `Field ${field} appears more than once in ${context}.`,
      );
    } else {
      seen.add(field);
    }
  }
}

function push(
  diagnostics: Diagnostic[],
  code: string,
  line: number,
  message: string,
): void {
  diagnostics.push({ code, severity: "error", line, message });
}

function fieldValue(node: SpecLineNode): string {
  const field = lineField(node);
  return field ? node.content.slice(field.length).trim() : "";
}

function fieldValues(node: SpecLineNode, parent: SpecLineNode): string[] {
  const folded = foldArrayContinuations(
    fieldValue(node),
    node.children,
    fieldValueColumn(parent),
    node.line,
  );
  return [
    folded.value,
    ...node.children
      .filter((child) => !folded.consumed.has(child.line))
      .map((child) => child.content.trim()),
  ].filter(Boolean);
}

function metadataValueColumn(model: SpecModel): number {
  return (
    Math.max(
      0,
      ...model.roots.flatMap((root) => {
        const field = lineField(root);
        return metadataNames.includes(field as (typeof metadataNames)[number])
          ? [field!.length]
          : [];
      }),
    ) + 2
  );
}

function referenceSyntaxDiagnostic(
  diagnostics: Diagnostic[],
  line: number,
  field: string,
  value: string,
): void {
  if (containsUnqualifiedStableId(value)) {
    push(
      diagnostics,
      "UNQUALIFIED_REFERENCE",
      line,
      `${field} contains an unqualified legacy object ID.`,
    );
  } else {
    push(
      diagnostics,
      "REFERENCE_SYNTAX",
      line,
      `${field} must use qualified cross-file @ references or bare same-file @ IDs in the required array shape.`,
    );
  }
}

function validateLocalReferenceTarget(
  reference: QualifiedReference,
  expected: readonly SpecObjectKind[],
  specId: string,
  line: number,
  field: string,
  diagnostics: Diagnostic[],
): void {
  if (
    reference.artifactKind !== "spec" ||
    !reference.objectId ||
    !reference.specObjectKind
  ) {
    push(
      diagnostics,
      "REFERENCE_TARGET",
      line,
      `${field} accepts only local spec object references.`,
    );
    return;
  }
  if (reference.artifactId !== specId) {
    push(
      diagnostics,
      "REFERENCE_SCOPE",
      line,
      `${field} must target the current spec ${specId}.`,
    );
  }
  if (!expected.includes(reference.specObjectKind)) {
    push(
      diagnostics,
      "REFERENCE_TARGET",
      line,
      `${field} does not accept ${reference.specObjectKind} references.`,
    );
  }
}

function validateLocalArray(
  value: string,
  line: number,
  field: string,
  expected: readonly SpecObjectKind[],
  specId: string,
  diagnostics: Diagnostic[],
  allowSuffix = false,
  allowProse = false,
): void {
  const context = { artifactKind: "spec" as const, artifactId: specId };
  const parsed = allowSuffix
    ? parseReferenceArrayPrefix(value, context)
    : undefined;
  const references =
    parsed?.references ??
    (allowSuffix ? undefined : parseReferenceArray(value, context));
  if (!references) {
    const hasQualifiedGroupAttempt =
      /^\s*@(?:spec|plan|task)\.[A-Za-z][A-Za-z0-9_-]*\s*\.\s*\{/.test(value);
    if (
      allowProse &&
      !value.trim().startsWith("[") &&
      !hasQualifiedGroupAttempt &&
      !containsUnqualifiedStableId(value)
    )
      return;
    referenceSyntaxDiagnostic(diagnostics, line, field, value);
    return;
  }
  if (parsed && containsUnqualifiedStableId(parsed.suffix)) {
    push(
      diagnostics,
      "UNQUALIFIED_REFERENCE",
      line,
      `${field} suffix contains an unqualified legacy object ID.`,
    );
  }
  for (const reference of references) {
    validateLocalReferenceTarget(
      reference,
      expected,
      specId,
      line,
      field,
      diagnostics,
    );
  }
}

function validateReferenceSyntax(
  model: SpecModel,
  diagnostics: Diagnostic[],
): void {
  const specId = model.name;
  for (const node of model.roots.filter(
    (root) => lineField(root) === "derives_from",
  )) {
    const value = foldArrayContinuations(
      fieldValue(node),
      node.children,
      metadataValueColumn(model),
      node.line,
    ).value;
    const references = parseReferenceArray(value);
    if (!references) {
      referenceSyntaxDiagnostic(diagnostics, node.line, "derives_from", value);
      continue;
    }
    for (const reference of references) {
      if (
        reference.artifactKind !== "plan" &&
        reference.artifactKind !== "task"
      ) {
        push(
          diagnostics,
          "REFERENCE_TARGET",
          node.line,
          "derives_from accepts plan and task references.",
        );
      }
    }
  }

  const requirements = model.sections.find(
    (section) => section.kind === "requirements",
  );
  for (const requirement of requirements?.entries ?? []) {
    for (const field of requirement.children.filter(
      (child) => lineField(child) === "supersedes",
    )) {
      validateLocalArray(
        fieldValues(field, requirement)[0]!,
        field.line,
        "supersedes",
        ["R"],
        specId,
        diagnostics,
      );
    }
  }

  const moduleInvariants =
    model.sections.find((section) => section.kind === "invariants")?.entries ??
    [];
  const ownerInvariants = model.roots
    .filter((root) => lineField(root) === "owner")
    .flatMap((owner) =>
      owner.children
        .filter((child) => child.content.trim() === "invariants")
        .flatMap((group) => group.children),
    );
  for (const invariant of [...moduleInvariants, ...ownerInvariants]) {
    const citation = /\[[^\]]*\]\s*$/.exec(invariant.content.trim());
    if (!citation) continue;
    validateLocalArray(
      citation[0],
      invariant.line,
      "invariant citation",
      ["R"],
      specId,
      diagnostics,
    );
  }

  const coverage = model.sections.find(
    (section) => section.kind === "coverage",
  );
  for (const entry of coverage?.entries ?? []) {
    const value = entry.content.trim();
    const reference = parseReference(value.split(/\s+/, 1)[0]!, {
      artifactKind: "spec",
      artifactId: specId,
    });
    if (!reference) {
      if (containsUnqualifiedStableId(value)) {
        push(
          diagnostics,
          "UNQUALIFIED_REFERENCE",
          entry.line,
          "coverage contains an unqualified legacy requirement ID.",
        );
      } else if (value.startsWith("@")) {
        push(
          diagnostics,
          "REFERENCE_SYNTAX",
          entry.line,
          "coverage must use one qualified local requirement reference.",
        );
      }
      continue;
    }
    validateLocalReferenceTarget(
      reference,
      ["R"],
      specId,
      entry.line,
      "coverage",
      diagnostics,
    );
    const split = splitCoverageLine(value);
    if (
      !split.fields.length &&
      entry.children.some((child) =>
        (coverageFieldNames as readonly string[]).includes(
          lineField(child) ?? "",
        ),
      )
    ) {
      push(
        diagnostics,
        "COVERAGE_BLOCK_FORM",
        entry.line,
        "A coverage entry is one line: put each field after the requirement, as in " +
          `\`${value.split(/\s+/, 1)[0]}   enforced_by [@I1]   open_by [@Q1]\`, ` +
          "not on indented lines below it.",
      );
      continue;
    }
    if (split.head.split(/\s+/).length > 1) {
      push(
        diagnostics,
        "COVERAGE_ENTRY",
        entry.line,
        `Expected only the requirement reference before the first field in \`coverage\`, found \`${split.head}\`.`,
      );
    }
    for (const field of entry.children) {
      const name = lineField(field);
      if (name === "enforced_by") {
        for (const value of fieldValues(field, entry)) {
          if (parseReferenceArrayPrefix(value)?.references.length === 0) {
            push(
              diagnostics,
              "COVERAGE_ENFORCED_IDS",
              field.line,
              "enforced_by must contain at least one local spec invariant reference.",
            );
          }
          validateLocalArray(
            value,
            field.line,
            "enforced_by",
            ["I"],
            specId,
            diagnostics,
            true,
            true,
          );
        }
      } else if (name === "proven_by") {
        for (const value of fieldValues(field, entry)) {
          validateLocalArray(
            value,
            field.line,
            "proven_by",
            ["T"],
            specId,
            diagnostics,
          );
          if (parseReferenceArray(value)?.length === 0) {
            push(
              diagnostics,
              "COVERAGE_TEST_IDS",
              field.line,
              "proven_by must contain at least one local spec test reference.",
            );
          }
        }
      } else if (name === "open_by") {
        for (const value of fieldValues(field, entry)) {
          validateLocalArray(
            value,
            field.line,
            "open_by",
            ["Q", "FB", "RK"],
            specId,
            diagnostics,
          );
          if (parseReferenceArray(value)?.length === 0) {
            push(
              diagnostics,
              "COVERAGE_OPEN_IDS",
              field.line,
              "open_by must contain at least one local Q, FB, or RK reference.",
            );
          }
        }
      }
    }
  }
}

function validateLayout(
  layout: ParsedLayout,
  model: SpecModel,
  diagnostics: Diagnostic[],
) {
  for (const issue of layout.syntaxIssues) {
    push(
      diagnostics,
      issue.kind === "lexer" ? "SYNTAX_LEXER" : "SYNTAX_PARSER",
      issue.line,
      issue.message,
    );
  }

  const specHeaders = model.roots.filter((node) =>
    /^spec\s+\S+\s*$/.test(node.content),
  );
  if (specHeaders.length !== 1 || specHeaders[0] !== model.roots[0]) {
    push(
      diagnostics,
      "SPEC_HEADER",
      specHeaders[0]?.line ?? 1,
      "Expected one `spec <Name>` header as the first line.",
    );
  }

  for (const name of ["status", "basis", "location"] as const) {
    const count = model.roots.filter((node) => lineField(node) === name).length;
    if (count !== 1) {
      push(
        diagnostics,
        "METADATA_CARDINALITY",
        model.roots[0]?.line ?? 1,
        `Expected exactly one ${name} field.`,
      );
    }
    if (!model.header[name].length) {
      push(
        diagnostics,
        "METADATA_VALUE",
        model.roots.find((node) => lineField(node) === name)?.line ?? 1,
        `Metadata field ${name} must have a value.`,
      );
    }
  }
  if (
    model.header.status.length === 1 &&
    !["proposed", "accepted", "superseded"].includes(model.header.status[0]!)
  ) {
    push(
      diagnostics,
      "SPEC_STATUS",
      model.roots.find((node) => lineField(node) === "status")?.line ?? 1,
      "Status must be proposed, accepted, or superseded.",
    );
  }
  for (const name of metadataNames) {
    const occurrences = model.roots.filter((node) => lineField(node) === name);
    if (occurrences.length > 1) {
      push(
        diagnostics,
        "DUPLICATE_METADATA",
        occurrences[1]!.line,
        `Metadata field ${name} appears more than once.`,
      );
    }
  }

  const recognizedRoots = new Set<SpecLineNode>(specHeaders);
  for (const root of model.roots) {
    if (
      metadataNames.includes(lineField(root) as (typeof metadataNames)[number])
    ) {
      recognizedRoots.add(root);
    }
  }
  for (const section of model.sections) {
    const root = model.roots.find((node) => node.line === section.line);
    if (root) recognizedRoots.add(root);
  }
  for (const root of model.roots) {
    if (!recognizedRoots.has(root)) {
      push(
        diagnostics,
        "UNKNOWN_TOP_LEVEL",
        root.line,
        `Unrecognized top-level line: ${root.content}.`,
      );
    }
  }

  const seenKinds = new Map<string, SpecModel["sections"][number]>();
  let previousOrder = -1;
  for (const section of model.sections) {
    const earlier = seenKinds.get(section.kind);
    if (earlier && section.kind !== "owner") {
      push(
        diagnostics,
        "DUPLICATE_SECTION",
        section.line,
        `Section ${section.kind} appears more than once.`,
      );
    } else if (!earlier) {
      seenKinds.set(section.kind, section);
    }
    const order = sectionOrder.indexOf(section.kind);
    if (order < previousOrder) {
      push(
        diagnostics,
        "SECTION_ORDER",
        section.line,
        `Section ${section.kind} is out of canonical order.`,
      );
    }
    previousOrder = Math.max(previousOrder, order);
  }

  const firstSectionLine = model.sections[0]?.line ?? Number.POSITIVE_INFINITY;
  const lateMetadata = model.roots.find(
    (node) =>
      metadataNames.includes(
        lineField(node) as (typeof metadataNames)[number],
      ) && node.line > firstSectionLine,
  );
  if (lateMetadata) {
    push(
      diagnostics,
      "METADATA_ORDER",
      lateMetadata.line,
      "Header metadata must appear before the first section.",
    );
  }
}

function validateRecordSyntax(model: SpecModel, diagnostics: Diagnostic[]) {
  const moduleInvariants = model.sections.find(
    (section) => section.kind === "invariants",
  );
  for (const entry of moduleInvariants?.entries ?? []) {
    const declaration = /^I\d+\s+(.+)$/.exec(entry.content.trim());
    const statement = declaration?.[1]?.replace(/\s*\[[^\]]*\]\s*$/, "").trim();
    if (!statement) {
      push(
        diagnostics,
        "INVARIANT_ENTRY",
        entry.line,
        "Expected a module invariant with an I ID and non-empty statement.",
      );
    }
  }

  const requirements = model.sections.find(
    (section) => section.kind === "requirements",
  );
  for (const entry of requirements?.entries ?? []) {
    if (!/^R\d+(?:\s+.*)?$/.test(entry.content.trim())) {
      push(
        diagnostics,
        "REQUIREMENT_ENTRY",
        entry.line,
        "Expected a requirement heading such as `R1`.",
      );
    }
  }
  for (const requirement of model.requirements) {
    const node = model.roots
      .flatMap((root) => root.children)
      .find((entry) => entry.line === requirement.line);
    if (node)
      validateRecordFields(
        node,
        ["source", "must", "supersedes", "reason"],
        diagnostics,
        requirement.id,
      );
    if (
      requirement.sourceFieldCount !== 1 ||
      requirement.mustFieldCount !== 1 ||
      !requirement.source.length ||
      !requirement.must.length
    ) {
      push(
        diagnostics,
        "REQUIREMENT_FIELDS",
        requirement.line,
        `${requirement.id} must have one non-empty source field and one non-empty must field.`,
      );
    }
  }

  const open = model.sections.find((section) => section.kind === "open");
  for (const entry of open?.entries ?? []) {
    if (!/^(?:Q|FB|RK)\d+(?:\s+.*)?$/.test(entry.content.trim())) {
      push(
        diagnostics,
        "OPEN_ENTRY",
        entry.line,
        "Expected an open item such as `Q1`, `FB1`, or `RK1`.",
      );
    }
  }

  const coverage = model.sections.find(
    (section) => section.kind === "coverage",
  );
  for (const entry of coverage?.entries ?? []) {
    if (
      !/^@(?:spec\.[^\s]+\.[A-Za-z0-9]+|(?:FB|RK|ST|R|Q|I|A|T)\d+)(?:\s+.*)?$/.test(
        entry.content.trim(),
      )
    ) {
      push(
        diagnostics,
        "COVERAGE_ENTRY",
        entry.line,
        "Expected a qualified cross-file reference or bare same-file requirement ID in `coverage`.",
      );
    }
  }
  for (const row of model.coverage) {
    if (!row.enforcedByText.length) {
      push(
        diagnostics,
        "COVERAGE_ENFORCEMENT",
        row.line,
        `${row.requirementId} needs at least one enforced_by mechanism.`,
      );
    }
    const hasProof = row.provenByText.length > 0;
    const hasOpenObligation = row.openByText.length > 0;
    if (hasProof === hasOpenObligation) {
      push(
        diagnostics,
        "COVERAGE_EVIDENCE",
        row.line,
        `${row.requirementId} needs exactly one evidence lane: proven_by or open_by.`,
      );
    }
    if (
      hasOpenObligation &&
      !["proposed", "superseded"].includes(model.header.status[0]!)
    ) {
      push(
        diagnostics,
        "COVERAGE_OPEN_STATUS",
        row.line,
        "open_by evidence is permitted only while the Spec is proposed or superseded.",
      );
    }
  }

  const attacks = model.sections.find((section) => section.kind === "attacks");
  for (const entry of attacks?.entries ?? []) {
    if (!/^A\d+\s+.+$/.test(entry.content.trim())) {
      push(
        diagnostics,
        "ATTACK_ENTRY",
        entry.line,
        "Expected an attack heading with an ID and scenario.",
      );
    }
  }
  for (const attack of model.attacks) {
    const node = attacks?.entries.find((entry) => entry.line === attack.line);
    if (node)
      validateRecordFields(
        node,
        ["blocked_by", "outcome"],
        diagnostics,
        attack.id,
      );
    if (attack.dispositions.length !== 1) {
      push(
        diagnostics,
        "ATTACK_DISPOSITION",
        attack.line,
        `${attack.id} must have exactly one blocked_by or outcome disposition.`,
      );
    } else if (!attack.dispositionText[0]?.text.length) {
      push(
        diagnostics,
        "ATTACK_DISPOSITION_VALUE",
        attack.line,
        `${attack.id} disposition must explain its blocker or outcome.`,
      );
    }
  }

  const tests = model.sections.find((section) => section.kind === "tests");
  for (const entry of tests?.entries ?? []) {
    if (!/^T\d+\s+.+$/.test(entry.content.trim())) {
      push(
        diagnostics,
        "TEST_ENTRY",
        entry.line,
        "Expected a test heading with an ID and description.",
      );
    }
  }

  for (const operation of model.operations) {
    const node = model.sections
      .find((section) => section.kind === "operations")
      ?.entries.find((entry) => entry.line === operation.line);
    if (node)
      validateRecordFields(
        node,
        [
          "argument",
          "fails",
          "requires",
          "ensures",
          "publishes",
          "completes",
          "interruption",
        ],
        diagnostics,
        `operation ${operation.name}`,
      );
    if (!operation.fields.get("ensures")?.length) {
      push(
        diagnostics,
        "OPERATION_CONTRACT",
        operation.line,
        `Operation ${operation.name} needs an ensures clause.`,
      );
    }
  }
  const operationNames = new Map<string, number>();
  for (const operation of model.operations) {
    const previous = operationNames.get(operation.name);
    if (previous !== undefined) {
      push(
        diagnostics,
        "DUPLICATE_OPERATION",
        operation.line,
        `Operation ${operation.name} is already declared on line ${previous}.`,
      );
    } else {
      operationNames.set(operation.name, operation.line);
    }
  }

  const modelNames = new Map<string, number>();
  for (const declaration of model.modelDefinitions) {
    const previous = modelNames.get(declaration.name);
    if (previous !== undefined) {
      push(
        diagnostics,
        "DUPLICATE_MODEL_NAME",
        declaration.line,
        `Model name ${declaration.name} is already declared on line ${previous}.`,
      );
    } else {
      modelNames.set(declaration.name, declaration.line);
    }
  }
  const modelSection = model.sections.find((entry) => entry.kind === "model");
  for (const entry of modelSection?.entries ?? []) {
    if (
      entry.content.trim() !== "transitions" &&
      !/^([A-Za-z][A-Za-z0-9_]*)\s*=/.test(entry.content.trim())
    ) {
      push(
        diagnostics,
        "MODEL_DECLARATION",
        entry.line,
        "Expected a named model declaration or `transitions` block.",
      );
    }
    if (entry.content.trim() === "transitions") {
      for (const transition of entry.children) {
        if (!/^ST\d+\b/.test(transition.content.trim())) {
          push(
            diagnostics,
            "MODEL_TRANSITION",
            transition.line,
            "Expected a transition entry with an ST ID.",
          );
        }
      }
    }
    const assignment = /^([A-Za-z][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(
      entry.content.trim(),
    );
    const hasAlternativeMarker = entry.children.some((child) =>
      /^\|(?:\s|$)/.test(child.content.trim()),
    );
    if (
      assignment &&
      hasAlternativeMarker &&
      !entry.children.every((child) => {
        const value = child.content.trim().replace(/^\|\s*/, "");
        return /^[A-Z][A-Za-z0-9_]*(?:\{.*\})?$/.test(value);
      })
    ) {
      push(
        diagnostics,
        "MODEL_UNION_SHAPE",
        entry.line,
        `Union ${assignment[1]} contains a child that is not a named variant; refusing to infer formatter structure.`,
      );
    }
  }

  for (const row of model.coverage) {
    const node = model.sections
      .find((section) => section.kind === "coverage")
      ?.entries.find((entry) => entry.line === row.line);
    if (node)
      validateRecordFields(
        node,
        ["enforced_by", "proven_by", "open_by"],
        diagnostics,
        `coverage row ${row.requirementId}`,
      );
  }

  const ownerSections = model.sections.filter(
    (section) => section.kind === "owner",
  );
  for (const owner of ownerSections) {
    const node = model.roots.find((root) => root.line === owner.line);
    if (node)
      validateRecordFields(
        node,
        ["lifetime", "state", "derived", "invariants"],
        diagnostics,
        `owner ${owner.target ?? ""}`,
      );
  }

  if (model.composition) {
    const compositionNode = model.roots.find(
      (root) => root.content.trim() === "composition",
    );
    for (const group of compositionNode?.children ?? []) {
      if (!["flow", "uses", "boundaries"].includes(group.content.trim())) {
        push(
          diagnostics,
          "COMPOSITION_GROUP",
          group.line,
          `Unrecognized composition group: ${group.content}.`,
        );
      }
    }
    for (const use of model.composition.uses) {
      const node = compositionNode?.children
        .find((group) => group.content.trim() === "uses")
        ?.children.find((entry) => entry.line === use.line);
      if (node)
        validateRecordFields(
          node,
          [
            "kind",
            "found_in",
            "role",
            "reuse",
            "input",
            "returns",
            "fails",
            "needs",
            "policy",
          ],
          diagnostics,
          `composition use ${use.name}`,
        );
      for (const key of ["role", "reuse"] as const) {
        if (!use.fields.get(key)?.length) {
          push(
            diagnostics,
            "COMPOSITION_USE_FIELD",
            use.line,
            `Composition use ${use.name} needs a non-empty ${key} field.`,
          );
        }
      }
    }
    for (const boundary of model.composition.boundaries) {
      const node = compositionNode?.children
        .find((group) => group.content.trim() === "boundaries")
        ?.children.find((entry) => entry.line === boundary.line);
      if (node)
        validateRecordFields(
          node,
          ["protocol", "facts", "hides"],
          diagnostics,
          `boundary ${boundary.from} -> ${boundary.to}`,
        );
      for (const key of ["protocol", "facts", "hides"] as const) {
        if (!boundary.fields.get(key)?.length) {
          push(
            diagnostics,
            "COMPOSITION_BOUNDARY_FIELD",
            boundary.line,
            `Boundary ${boundary.from} -> ${boundary.to} needs a non-empty ${key} field.`,
          );
        }
      }
    }
  }
  const operationsSection = model.sections.find(
    (section) => section.kind === "operations",
  );
  for (const entry of operationsSection?.entries ?? []) {
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*\s*\(/.test(entry.content.trim())) {
      push(
        diagnostics,
        "OPERATION_ENTRY",
        entry.line,
        "Expected an operation signature.",
      );
    }
  }
}

function validateReferences(model: SpecModel, diagnostics: Diagnostic[]) {
  const declarations = new Map<string, number[]>();
  for (const declaration of model.declarations) {
    const key = `${declaration.kind}:${declaration.id}`;
    declarations.set(key, [...(declarations.get(key) ?? []), declaration.line]);
  }

  for (const declaration of model.declarations) {
    const lines = declarations.get(`${declaration.kind}:${declaration.id}`)!;
    if (lines.length > 1 && declaration.line !== lines[0]) {
      push(
        diagnostics,
        "DUPLICATE_ID",
        declaration.line,
        `${declaration.id} is declared more than once in the ${declaration.kind} namespace.`,
      );
    }
  }
  for (const reference of model.references) {
    if (!declarations.has(`${reference.kind}:${reference.id}`)) {
      push(
        diagnostics,
        "UNRESOLVED_REFERENCE",
        reference.line,
        `${reference.field} refers to undefined ${reference.id}.`,
      );
    }
  }

  const coverageCounts = new Map<string, number>();
  for (const row of model.coverage) {
    coverageCounts.set(
      row.requirementId,
      (coverageCounts.get(row.requirementId) ?? 0) + 1,
    );
  }
  for (const requirement of model.requirements) {
    const count = coverageCounts.get(requirement.id) ?? 0;
    if (count === 0) {
      push(
        diagnostics,
        "REQUIREMENT_COVERAGE_MISSING",
        requirement.line,
        `${requirement.id} has no coverage row.`,
      );
    } else if (count > 1) {
      push(
        diagnostics,
        "REQUIREMENT_COVERAGE_DUPLICATE",
        requirement.line,
        `${requirement.id} has more than one coverage row.`,
      );
    }
  }
}

function sortDiagnostics(diagnostics: Diagnostic[]): Diagnostic[] {
  return diagnostics.sort(
    (left, right) =>
      left.line - right.line || compareRepositoryText(left.code, right.code),
  );
}

function validateSpecWithAdmission(
  layout: ParsedLayout,
  admitted: ReturnType<typeof buildSpecModelWithDiagnostics>,
): {
  model: SpecModel;
  diagnostics: Diagnostic[];
} {
  const model = admitted.model;
  const diagnostics: Diagnostic[] = admitted.diagnostics.map(
    ({ code, line, message }) => ({
      code,
      severity: "error",
      line,
      message,
    }),
  );
  if (!admitted.admitted)
    return { model, diagnostics: sortDiagnostics(diagnostics) };

  validateLayout(layout, model, diagnostics);
  validateRecordSyntax(model, diagnostics);
  validateReferenceSyntax(model, diagnostics);
  validateReferences(model, diagnostics);
  return { model, diagnostics: sortDiagnostics(diagnostics) };
}

export function validateSpecProjection(
  layout: ParsedLayout,
  projection: unknown,
  onSchemaDecode?: (kind: "spec") => void,
): {
  model: SpecModel;
  diagnostics: Diagnostic[];
} {
  return validateSpecWithAdmission(
    layout,
    decodeSpecModelProjection(projection, onSchemaDecode),
  );
}

export function validateSpec(
  layout: ParsedLayout,
  onSchemaDecode?: (kind: "spec") => void,
): {
  model: SpecModel;
  diagnostics: Diagnostic[];
} {
  return validateSpecWithAdmission(
    layout,
    buildSpecModelWithDiagnostics(layout, onSchemaDecode),
  );
}
