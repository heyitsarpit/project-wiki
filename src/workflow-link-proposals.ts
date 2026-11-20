import { applySourceEdits } from "./source-edits.js";
import { parseDocument } from "./document.js";
import { analyzeSpecArtifact, analyzeSpecDocument } from "./formatter.js";
import { parseReferenceArray } from "./spec-references.js";
import { validateRepository } from "./repository-graph.js";
import type { FileChange } from "./file-transaction.js";
import type {
  RepositoryDiscovery,
  RepositoryDiagnostic,
} from "./repository.js";
import type { SpecModel } from "./spec-model.js";
import {
  analyzeEpicArtifact,
  analyzePhaseTasksArtifact,
  type EpicModel,
  type PhaseTasksModel,
  type PlanModel,
  type WorkflowArtifactAnalysis,
  type WorkflowArtifactSourceField,
  type TaskModel,
} from "./workflow-artifacts.js";

export type WorkflowLinkProposalKind =
  | "parent"
  | "blocked-by"
  | "derives-from"
  | "satisfies"
  | "spec-trace";

export type WorkflowLinkEndpoint =
  | { readonly kind: "task"; readonly epicId: string; readonly taskId: string }
  | { readonly kind: "epic"; readonly epicId: string }
  | {
      readonly kind: "plan";
      readonly planId: string;
      readonly objectId?: string;
    }
  | { readonly kind: "spec"; readonly specId: string }
  /** A Markdown item, `@kind.name#slug`: only a Task's `blocked_by` names one. */
  | { readonly kind: "item"; readonly address: string };

export interface WorkflowLinkProposalRequest {
  readonly operation: "add" | "remove";
  readonly kind: WorkflowLinkProposalKind;
  readonly source: WorkflowLinkEndpoint;
  readonly target: WorkflowLinkEndpoint;
}

/** Immutable inputs needed by the pure proposal builder. */
export interface WorkflowLinkProposalContext {
  /** Projected from the mutation coordinator's checked repository snapshot. */
  readonly discovery: RepositoryDiscovery;
  /** Exact bytes from that same captured source snapshot. */
  readonly sources: ReadonlyMap<string, string>;
}

export interface WorkflowLinkProposalObserver {
  readonly onLayoutParse?: (
    kind: "spec" | "plan" | "epic" | "phase-tasks",
  ) => void;
  readonly onSchemaDecode?: (
    kind: "spec" | "plan" | "epic" | "phase-tasks",
  ) => void;
  readonly onCandidateGraphValidation?: () => void;
}

export interface WorkflowLinkProposalOptions {
  /**
   * Disable the intermediate graph pass when a caller validates the complete final
   * proposed repository before commit. Standalone proposal building validates by default.
   */
  readonly validateCandidateGraph?: boolean;
}

export interface WorkflowLinkProposalDiagnostic {
  readonly code: string;
  readonly filePath: string;
  readonly line: number;
  readonly message: string;
}

export type WorkflowLinkProposalResult =
  | {
      readonly kind: "proposed";
      readonly changes: readonly [FileChange];
      readonly diagnostics: readonly [];
    }
  | {
      readonly kind: "refused";
      readonly changes: readonly [];
      readonly diagnostics: readonly WorkflowLinkProposalDiagnostic[];
    };

interface TaskSource {
  readonly artifact: RepositoryDiscovery["phases"][number];
  readonly task: TaskModel;
}

type Relation = "parent" | "blocked_by" | "derives_from" | "satisfies";

function refusal(
  _request: WorkflowLinkProposalRequest,
  code: string,
  message: string,
  filePath = "",
  line = 1,
): WorkflowLinkProposalResult {
  return {
    kind: "refused",
    changes: [],
    diagnostics: [{ code, filePath, line, message }],
  };
}

function taskSource(
  discovery: RepositoryDiscovery,
  epicId: string,
  taskId: string,
): TaskSource | undefined {
  for (const artifact of discovery.phases) {
    if (artifact.model.epicId !== epicId) continue;
    const task = artifact.model.tasks.find(({ id }) => id === taskId);
    if (task) return { artifact, task };
  }
  return undefined;
}

function endpointLabel(endpoint: WorkflowLinkEndpoint): string {
  switch (endpoint.kind) {
    case "task":
      return `@task.${endpoint.epicId}.${endpoint.taskId}`;
    case "epic":
      return `@epic.${endpoint.epicId}`;
    case "plan":
      return `@plan.${endpoint.planId}${endpoint.objectId ? `.${endpoint.objectId}` : ""}`;
    case "spec":
      return `@spec.${endpoint.specId}`;
    case "item":
      return endpoint.address;
  }
}

function targetReference(endpoint: WorkflowLinkEndpoint): string {
  switch (endpoint.kind) {
    case "task":
      return `@task.${endpoint.epicId}.${endpoint.taskId}`;
    case "plan":
      return `@plan.${endpoint.planId}${endpoint.objectId ? `.${endpoint.objectId}` : ""}`;
    case "item":
      return endpoint.address;
    case "epic":
    case "spec":
      throw new Error(`${endpoint.kind} is not a link target.`);
  }
}

function proposalTargetReference(
  endpoint: WorkflowLinkEndpoint,
  sourcePath: string,
  discovery: RepositoryDiscovery,
): string {
  if (
    endpoint.kind === "task" &&
    taskSource(discovery, endpoint.epicId, endpoint.taskId)?.artifact.path ===
      sourcePath
  )
    return `@${endpoint.taskId}`;
  return targetReference(endpoint);
}

function findPlan(
  discovery: RepositoryDiscovery,
  planId: string,
): RepositoryDiscovery["plans"][number] | undefined {
  return discovery.plans.find(({ model }) => model.id === planId);
}

function planObjectExists(plan: PlanModel, objectId: string): boolean {
  return [
    plan.outcomes,
    plan.decisions,
    plan.constraints,
    plan.questions,
    plan.verification,
  ].some((objects) => objects.some(({ id }) => id === objectId));
}

function endpointExists(
  discovery: RepositoryDiscovery,
  endpoint: WorkflowLinkEndpoint,
): boolean {
  switch (endpoint.kind) {
    case "task":
      return (
        taskSource(discovery, endpoint.epicId, endpoint.taskId) !== undefined
      );
    case "epic":
      return discovery.epics.some(({ model }) => model.id === endpoint.epicId);
    case "plan": {
      const plan = findPlan(discovery, endpoint.planId);
      return Boolean(
        plan &&
        (endpoint.objectId === undefined ||
          planObjectExists(plan.model, endpoint.objectId)),
      );
    }
    case "spec":
      return discovery.specs.some(
        ({ model }) => model.name === endpoint.specId,
      );
    case "item":
      return true;
  }
}

function acceptedDirection(request: WorkflowLinkProposalRequest): boolean {
  const { kind, source, target } = request;
  switch (kind) {
    case "parent":
      return source.kind === "task" && target.kind === "task";
    case "blocked-by":
      return (
        (source.kind === "task" && target.kind === "item") ||
        ((source.kind === "task" || source.kind === "epic") &&
          target.kind === "task")
      );
    case "derives-from":
      return (
        (source.kind === "task" || source.kind === "epic") &&
        target.kind === "plan"
      );
    case "satisfies":
      return source.kind === "task" && target.kind === "plan";
    case "spec-trace":
      return (
        source.kind === "spec" &&
        (target.kind === "task" || target.kind === "plan")
      );
  }
}

function relationFor(kind: WorkflowLinkProposalKind): Relation | undefined {
  switch (kind) {
    case "parent":
      return "parent";
    case "blocked-by":
      return "blocked_by";
    case "derives-from":
      return "derives_from";
    case "satisfies":
      return "satisfies";
    case "spec-trace":
      return undefined;
  }
}

function taskReferences(
  task: TaskModel,
  relation: Relation,
): readonly string[] {
  switch (relation) {
    case "parent":
      return task.parent.map(({ value }) => value);
    case "blocked_by":
      return task.blockedBy.map(({ value }) => value);
    case "derives_from":
      return task.derivesFrom.map(({ value }) => value);
    case "satisfies":
      return task.satisfies.map(({ value }) => value);
  }
}

function taskReferenceKeys(
  task: TaskModel,
  relation: Relation,
): readonly string[] {
  switch (relation) {
    case "parent":
      return task.parent.map(
        ({ epicId, taskId }) => `@task.${epicId}.${taskId}`,
      );
    case "blocked_by":
      return task.blockedBy.map(
        ({ epicId, taskId }) => `@task.${epicId}.${taskId}`,
      );
    case "derives_from":
      return task.derivesFrom.map(
        ({ planId, objectId }) =>
          `@plan.${planId}${objectId ? `.${objectId}` : ""}`,
      );
    case "satisfies":
      return task.satisfies.map(
        ({ planId, objectId }) =>
          `@plan.${planId}${objectId ? `.${objectId}` : ""}`,
      );
  }
}

function epicReferences(
  epic: EpicModel,
  relation: "blocked_by" | "derives_from",
): readonly string[] {
  return relation === "blocked_by"
    ? epic.blockedBy.map(({ epicId, taskId }) => `@task.${epicId}.${taskId}`)
    : epic.derivesFrom.map(
        ({ planId, objectId }) =>
          `@plan.${planId}${objectId ? `.${objectId}` : ""}`,
      );
}

function arrayValue(references: readonly string[]): string {
  return `[${references.join(", ")}]`;
}

type WorkflowSourceAnalysis = Pick<
  WorkflowArtifactAnalysis<unknown>,
  "layout" | "sourceFields"
>;

function sourceLineTerminatorEnd(source: string, end: number): number {
  if (source.startsWith("\r\n", end)) return end + 2;
  return source[end] === "\n" || source[end] === "\r" ? end + 1 : end;
}

function lineEnding(source: string): string {
  return source.match(/\r\n|\n|\r/)?.[0] ?? "\n";
}

function appendFieldLine(
  source: string,
  offset: number,
  indentation: string,
  name: string,
  value: string,
): string {
  const ending = lineEnding(source);
  const startsAtLineBoundary =
    offset === 0 || source[offset - 1] === "\n" || source[offset - 1] === "\r";
  const prefix = startsAtLineBoundary ? "" : ending;
  const suffix =
    offset < source.length || source.endsWith("\n") || source.endsWith("\r")
      ? ending
      : "";
  return applySourceEdits(source, [
    {
      start: offset,
      end: offset,
      replacement: `${prefix}${indentation}${name} ${value}${suffix}`,
    },
  ]);
}

function preserveGroupReferenceValue(
  source: string,
  field: WorkflowArtifactSourceField,
  references: readonly string[],
): string {
  if (!field.valueSpan)
    throw new Error(
      `Missing source value span for ${field.name} at ${field.line}.`,
    );
  const value = source.slice(field.valueSpan.start, field.valueSpan.end).trim();
  const wrapped = value.startsWith("[") && value.endsWith("]");
  const body = wrapped ? value.slice(1, -1) : value;
  const originalItems: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < body.length; index += 1) {
    if (body[index] === "{") depth += 1;
    else if (body[index] === "}") depth -= 1;
    else if (body[index] === "," && depth === 0) {
      originalItems.push(body.slice(start, index).trim());
      start = index + 1;
    }
    if (depth < 0) return arrayValue(references);
  }
  if (depth !== 0) return arrayValue(references);
  originalItems.push(body.slice(start).trim());

  const parsedItems = originalItems.map((item) => {
    const group =
      /^(@(?:spec|plan|task)\.[A-Za-z][A-Za-z0-9_-]*)\.\{[^{}]*\}$/.exec(item);
    const parsed = parseReferenceArray(item);
    return group && parsed
      ? {
          item,
          groupPrefix: group[1]!,
          references: parsed.map(({ target }) => target),
        }
      : {
          item,
          groupPrefix: undefined,
          references: parseReferenceArray(`[${item}]`)?.map(
            ({ target }) => target,
          ) ?? [item],
        };
  });
  if (!parsedItems.some(({ groupPrefix }) => groupPrefix))
    return arrayValue(references);

  const originalReferences = new Set(
    parsedItems.flatMap(({ references: itemReferences }) => itemReferences),
  );
  const consumed = new Set<string>();
  const items: string[] = [];
  for (const [index, parsed] of parsedItems.entries()) {
    if (parsed.groupPrefix) {
      const surviving = parsed.references.filter((reference) =>
        references.includes(reference),
      );
      const hasLaterSurvivingItem = parsedItems
        .slice(index + 1)
        .some((later) =>
          later.references.some((reference) => references.includes(reference)),
        );
      const added = hasLaterSurvivingItem
        ? []
        : references.filter(
            (reference) =>
              reference.startsWith(`${parsed.groupPrefix}.`) &&
              !originalReferences.has(reference) &&
              !consumed.has(reference),
          );
      const grouped = [...surviving, ...added];
      if (grouped.length === 0) continue;
      items.push(
        `${parsed.groupPrefix}.{${grouped
          .map((reference) => reference.slice(parsed.groupPrefix!.length + 1))
          .join(", ")}}`,
      );
      for (const reference of grouped) consumed.add(reference);
      continue;
    }

    const reference = parsed.references[0]!;
    if (references.includes(reference)) {
      items.push(parsed.item);
      consumed.add(reference);
    }
  }

  for (const reference of references) {
    if (!consumed.has(reference) && !originalReferences.has(reference))
      items.push(reference);
  }
  if (items.length === 0) return arrayValue(references);
  if (wrapped) return `[${items.join(", ")}]`;
  if (items.length === 1) return items[0]!;
  return arrayValue(items);
}

function editWorkflowSourceField(
  source: string,
  analysis: WorkflowSourceAnalysis,
  owner: WorkflowArtifactSourceField["owner"],
  ownerId: string,
  name: string,
  references: readonly string[],
  appendBeforeLine?: number,
): string {
  const fields = (analysis.sourceFields ?? []).filter(
    (field) => field.owner === owner && field.ownerId === ownerId,
  );
  const existing = fields.find((field) => field.name === name);
  if (existing) {
    if (references.length === 0) {
      return applySourceEdits(source, [
        {
          start: existing.span.start,
          end: sourceLineTerminatorEnd(source, existing.span.end),
          replacement: "",
        },
      ]);
    }
    if (!existing.valueSpan)
      throw new Error(
        `Missing source value span for ${name} at ${existing.line}.`,
      );
    return applySourceEdits(source, [
      {
        ...existing.valueSpan,
        replacement: preserveGroupReferenceValue(source, existing, references),
      },
    ]);
  }

  const ownerLine = fields[0]
    ? analysis.layout.lines.find(({ number }) => number === fields[0]!.line)
    : undefined;
  if (!ownerLine)
    throw new Error(`Missing codec source fields for ${owner} ${ownerId}.`);
  const before = appendBeforeLine
    ? analysis.layout.lines.find(({ number }) => number === appendBeforeLine)
        ?.span.start
    : undefined;
  return appendFieldLine(
    source,
    before ?? source.length,
    ownerLine.indentation,
    name,
    arrayValue(references),
  );
}

function applyTaskLink(
  source: string,
  filePath: string,
  task: TaskModel,
  relation: Relation,
  references: readonly string[],
  observer?: WorkflowLinkProposalObserver,
):
  | { readonly content: string; readonly model: PhaseTasksModel }
  | WorkflowLinkProposalDiagnostic {
  const workflowObserver = observer
    ? {
        onLayoutParse: (kind: "plan" | "epic" | "phase-tasks") =>
          observer.onLayoutParse?.(kind),
        onSchemaDecode: (kind: "plan" | "epic" | "phase-tasks") =>
          observer.onSchemaDecode?.(kind),
      }
    : undefined;
  const analysis = analyzePhaseTasksArtifact(
    source,
    filePath,
    workflowObserver,
  );
  if (analysis.diagnostics.length) {
    const first = analysis.diagnostics[0];
    return {
      code: first?.code ?? "LINK_ARTIFACT_INVALID",
      filePath,
      line: first?.line ?? task.line,
      message: first?.message ?? `Cannot analyze ${filePath}.`,
    };
  }
  const sourceTask = analysis.model.tasks.find(({ id }) => id === task.id);
  if (!sourceTask) {
    return {
      code: "LINK_SOURCE_NOT_FOUND",
      filePath,
      line: task.line,
      message: `Task ${task.id} is missing from captured source bytes.`,
    };
  }
  const nextTaskLine = analysis.model.tasks
    .filter(({ line }) => line > sourceTask.line)
    .map(({ line }) => line)
    .sort((left, right) => left - right)[0];
  const candidate = editWorkflowSourceField(
    source,
    analysis,
    "task",
    task.id,
    relation,
    references,
    nextTaskLine,
  );
  const changed = analyzePhaseTasksArtifact(
    candidate,
    filePath,
    workflowObserver,
  );
  if (changed.diagnostics.length) {
    const first = changed.diagnostics[0];
    return {
      code: first?.code ?? "LINK_ARTIFACT_INVALID",
      filePath,
      line: first?.line ?? task.line,
      message: first?.message ?? `Cannot analyze proposed ${filePath}.`,
    };
  }
  return {
    content: candidate,
    model: changed.model,
  };
}

function applyEpicLink(
  source: string,
  filePath: string,
  epic: EpicModel,
  relation: "blocked_by" | "derives_from",
  references: readonly string[],
  observer?: WorkflowLinkProposalObserver,
):
  | { readonly content: string; readonly model: EpicModel }
  | WorkflowLinkProposalDiagnostic {
  const workflowObserver = observer
    ? {
        onLayoutParse: (kind: "plan" | "epic" | "phase-tasks") =>
          observer.onLayoutParse?.(kind),
        onSchemaDecode: (kind: "plan" | "epic" | "phase-tasks") =>
          observer.onSchemaDecode?.(kind),
      }
    : undefined;
  const analysis = analyzeEpicArtifact(source, filePath, workflowObserver);
  if (analysis.diagnostics.length) {
    const first = analysis.diagnostics[0];
    return {
      code: first?.code ?? "LINK_ARTIFACT_INVALID",
      filePath,
      line: first?.line ?? epic.line,
      message: first?.message ?? `Cannot analyze ${filePath}.`,
    };
  }
  const candidate = editWorkflowSourceField(
    source,
    analysis,
    "epic",
    epic.id,
    relation,
    references,
  );
  const changed = analyzeEpicArtifact(candidate, filePath, workflowObserver);
  if (changed.diagnostics.length) {
    const first = changed.diagnostics[0];
    return {
      code: first?.code ?? "LINK_ARTIFACT_INVALID",
      filePath,
      line: first?.line ?? epic.line,
      message: first?.message ?? `Cannot analyze proposed ${filePath}.`,
    };
  }
  return {
    content: candidate,
    model: changed.model,
  };
}

type LinkSpecAnalysis =
  | ReturnType<typeof analyzeSpecArtifact>
  | ReturnType<typeof analyzeSpecDocument>;

type SpecSourceNode = SpecModel["roots"][number];

function sourceFieldName(node: SpecSourceNode): string {
  const content = node.content.trimStart();
  const separator = content.search(/\s/);
  return separator < 0 ? content : content.slice(0, separator);
}

function sourceLineEdits(
  source: string,
  node: SpecSourceNode,
): {
  readonly start: number;
  readonly end: number;
  readonly replacement: "";
}[] {
  if (!node.span)
    throw new Error(`Missing source span for Spec line ${node.line}.`);
  return [
    {
      start: node.span.start,
      end: sourceLineTerminatorEnd(source, node.span.end),
      replacement: "",
    },
    ...node.children.flatMap((child) => sourceLineEdits(source, child)),
  ];
}

function editSpecDerivesFrom(
  source: string,
  analysis: LinkSpecAnalysis,
  references: readonly string[],
): string {
  const fields = analysis.model.roots
    .filter((node) => sourceFieldName(node) === "derives_from")
    .sort((left, right) => left.line - right.line);
  if (fields.length === 0) {
    const sectionLine = analysis.model.sections
      .map(({ line }) => line)
      .sort((left, right) => left - right)[0];
    const section = sectionLine
      ? analysis.layout.lines.find(({ number }) => number === sectionLine)
      : undefined;
    const bodyEnd =
      analysis.layout.sourceOffset + analysis.layout.source.length;
    return appendFieldLine(
      source,
      section?.span.start ?? bodyEnd,
      "",
      "derives_from",
      arrayValue(references),
    );
  }

  const first = fields[0]!;
  if (!first.contentSpan)
    throw new Error(`Missing derives_from source span on line ${first.line}.`);
  const edits = [
    {
      ...first.contentSpan,
      replacement: `derives_from ${arrayValue(references)}`,
    },
    ...first.children.flatMap((child) => sourceLineEdits(source, child)),
    ...fields.slice(1).flatMap((field) => sourceLineEdits(source, field)),
  ];
  return applySourceEdits(source, edits);
}

function analyzeLinkSpecArtifact(
  source: string,
  filePath: string,
  observer?: WorkflowLinkProposalObserver,
): LinkSpecAnalysis {
  const specObserver = {
    filePath,
    onSchemaDecode: observer
      ? (_kind: "spec") => observer.onSchemaDecode?.("spec")
      : undefined,
  };
  const onLayoutParse = observer
    ? () => observer.onLayoutParse?.("spec")
    : undefined;
  if (filePath.endsWith(".md")) {
    const document = parseDocument(source, "markdown", onLayoutParse);
    return analyzeSpecDocument(document, specObserver);
  }
  return analyzeSpecArtifact(source, {
    ...specObserver,
    onLayoutParse,
  });
}

function applySpecLink(
  source: string,
  filePath: string,
  references: readonly string[],
  observer?: WorkflowLinkProposalObserver,
):
  | { readonly content: string; readonly model: SpecModel }
  | WorkflowLinkProposalDiagnostic {
  const analysis = analyzeLinkSpecArtifact(source, filePath, observer);
  if (analysis.diagnostics.length) {
    const first = analysis.diagnostics[0];
    return {
      code: first?.code ?? "LINK_ARTIFACT_INVALID",
      filePath,
      line: first?.line ?? 1,
      message: first?.message ?? `Cannot analyze ${filePath}.`,
    };
  }
  const candidate = editSpecDerivesFrom(source, analysis, references);
  const changed = analyzeLinkSpecArtifact(candidate, filePath, observer);
  if (changed.diagnostics.length) {
    const first = changed.diagnostics[0];
    return {
      code: first?.code ?? "LINK_ARTIFACT_INVALID",
      filePath,
      line: first?.line ?? 1,
      message: first?.message ?? `Cannot analyze proposed ${filePath}.`,
    };
  }
  return {
    content: candidate,
    model: changed.model,
  };
}

function withPhase(
  discovery: RepositoryDiscovery,
  path: string,
  model: PhaseTasksModel,
): RepositoryDiscovery {
  return {
    ...discovery,
    phases: discovery.phases.map((artifact) =>
      artifact.path !== path ? artifact : { ...artifact, model },
    ),
  };
}

function withEpic(
  discovery: RepositoryDiscovery,
  path: string,
  transform: (epic: EpicModel) => EpicModel,
): RepositoryDiscovery {
  return {
    ...discovery,
    epics: discovery.epics.map((artifact) =>
      artifact.path === path
        ? { ...artifact, model: transform(artifact.model) }
        : artifact,
    ),
  };
}

function withSpec(
  discovery: RepositoryDiscovery,
  path: string,
  model: SpecModel,
): RepositoryDiscovery {
  return {
    ...discovery,
    specs: discovery.specs.map((artifact) =>
      artifact.path === path ? { ...artifact, model } : artifact,
    ),
  };
}

function asProposalDiagnostic(
  diagnostic: RepositoryDiagnostic,
): WorkflowLinkProposalDiagnostic {
  return {
    code: diagnostic.code,
    filePath: diagnostic.filePath,
    line: diagnostic.line,
    message: diagnostic.message,
  };
}

/** Build one source edit from checked discovery and captured bytes; perform no I/O or writes. */
export function buildWorkflowLinkProposal(
  context: WorkflowLinkProposalContext,
  request: WorkflowLinkProposalRequest,
  observer?: WorkflowLinkProposalObserver,
  options: WorkflowLinkProposalOptions = {},
): WorkflowLinkProposalResult {
  if (!acceptedDirection(request)) {
    return refusal(
      request,
      "LINK_DIRECTION",
      `Link ${request.kind} cannot run from ${request.source.kind} to ${request.target.kind}.`,
    );
  }

  if (!endpointExists(context.discovery, request.source)) {
    return refusal(
      request,
      "LINK_SOURCE_NOT_FOUND",
      `Link source ${endpointLabel(request.source)} does not resolve.`,
    );
  }
  if (
    request.kind === "satisfies" &&
    request.target.kind === "plan" &&
    request.target.objectId === undefined
  ) {
    return refusal(
      request,
      "LINK_SATISFIES_OUTCOME_REQUIRED",
      "A satisfies link must target one Plan outcome.",
    );
  }
  if (request.kind === "satisfies" && request.target.kind === "plan") {
    const target = request.target;
    const plan = findPlan(context.discovery, target.planId)?.model;
    if (plan && !plan.outcomes.some(({ id }) => id === target.objectId)) {
      return refusal(
        request,
        "LINK_SATISFIES_OUTCOME",
        "A satisfies link must target an existing outcome object.",
      );
    }
  }
  if (!endpointExists(context.discovery, request.target)) {
    return refusal(
      request,
      "LINK_TARGET_NOT_FOUND",
      `Link target ${endpointLabel(request.target)} does not resolve.`,
    );
  }

  if (request.kind === "parent") {
    const source = request.source;
    const target = request.target;
    if (source.kind !== "task" || target.kind !== "task")
      throw new Error("Unreachable link direction.");
    if (source.epicId !== target.epicId) {
      return refusal(
        request,
        "LINK_PARENT_EPIC",
        "A task parent must belong to the same Epic.",
      );
    }
    if (source.epicId === target.epicId && source.taskId === target.taskId) {
      return refusal(
        request,
        "LINK_SELF_PARENT",
        "A task cannot parent itself.",
      );
    }
  }

  const relation = relationFor(request.kind);
  let targetPath: string;
  let existingReferences: readonly string[];
  let existingReferenceKeys: readonly string[];
  let line = 1;
  let apply: (
    references: readonly string[],
  ) =>
    | { readonly content: string; readonly discovery: RepositoryDiscovery }
    | WorkflowLinkProposalDiagnostic;

  if (request.kind === "spec-trace") {
    if (request.source.kind !== "spec")
      throw new Error("Unreachable link direction.");
    const specId = request.source.specId;
    const artifact = context.discovery.specs.find(
      ({ model }) => model.name === specId,
    )!;
    targetPath = artifact.path;
    line = artifact.model.lines[0]?.number ?? 1;
    existingReferences = artifact.model.header.derivesFrom;
    existingReferenceKeys = existingReferences;
    apply = (references) => {
      const source = context.sources.get(targetPath);
      if (source === undefined) {
        return {
          code: "LINK_SOURCE_BYTES_MISSING",
          filePath: targetPath,
          line,
          message: `Captured source bytes are missing for ${targetPath}.`,
        };
      }
      const updated = applySpecLink(source, targetPath, references, observer);
      if ("code" in updated) return updated;
      return {
        content: updated.content,
        discovery: withSpec(context.discovery, targetPath, updated.model),
      };
    };
  } else if (request.source.kind === "task") {
    const epicId = request.source.epicId;
    const taskId = request.source.taskId;
    const source = taskSource(context.discovery, epicId, taskId)!;
    const path = source.artifact.path;
    const task = source.task;
    const taskRelation = relation!;
    targetPath = path;
    line = task.line;
    const items =
      taskRelation === "blocked_by"
        ? (task.blockedByItems ?? []).map(({ address }) => address)
        : [];
    existingReferences = [...taskReferences(task, taskRelation), ...items];
    existingReferenceKeys = [...taskReferenceKeys(task, taskRelation), ...items];
    apply = (references) => {
      const bytes = context.sources.get(path);
      if (bytes === undefined) {
        return {
          code: "LINK_SOURCE_BYTES_MISSING",
          filePath: path,
          line,
          message: `Captured source bytes are missing for ${path}.`,
        };
      }
      const updated = applyTaskLink(
        bytes,
        path,
        task,
        taskRelation,
        references,
        observer,
      );
      if ("code" in updated) return updated;
      return {
        content: updated.content,
        discovery: withPhase(context.discovery, path, updated.model),
      };
    };
  } else if (request.source.kind === "epic") {
    const epicId = request.source.epicId;
    const artifact = context.discovery.epics.find(
      ({ model }) => model.id === epicId,
    )!;
    if (relation !== "blocked_by" && relation !== "derives_from")
      throw new Error("Unreachable Epic link relation.");
    targetPath = artifact.path;
    line = artifact.model.line;
    existingReferences = epicReferences(artifact.model, relation);
    existingReferenceKeys = existingReferences;
    apply = (references) => {
      const bytes = context.sources.get(targetPath);
      if (bytes === undefined) {
        return {
          code: "LINK_SOURCE_BYTES_MISSING",
          filePath: targetPath,
          line,
          message: `Captured source bytes are missing for ${targetPath}.`,
        };
      }
      const updated = applyEpicLink(
        bytes,
        targetPath,
        artifact.model,
        relation,
        references,
        observer,
      );
      if ("code" in updated) return updated;
      return {
        content: updated.content,
        discovery: withEpic(context.discovery, targetPath, () => updated.model),
      };
    };
  } else {
    throw new Error("Unreachable link source kind.");
  }

  const reference = targetReference(request.target);
  const hasReference = existingReferenceKeys.includes(reference);
  if (request.operation === "add" && hasReference) {
    return refusal(
      request,
      "LINK_ALREADY_EXISTS",
      `Link ${request.kind} from ${endpointLabel(request.source)} to ${reference} already exists.`,
      targetPath,
      line,
    );
  }
  if (request.operation === "remove" && !hasReference) {
    return refusal(
      request,
      "LINK_NOT_FOUND",
      `Link ${request.kind} from ${endpointLabel(request.source)} to ${reference} does not exist.`,
      targetPath,
      line,
    );
  }

  let references: string[];
  if (request.operation === "add") {
    if (request.kind === "parent" && existingReferenceKeys.length > 0) {
      return refusal(
        request,
        "TASK_PARENT_CARDINALITY",
        "A task may have at most one parent.",
        targetPath,
        line,
      );
    }
    references = [
      ...existingReferences,
      proposalTargetReference(request.target, targetPath, context.discovery),
    ];
  } else {
    references = existingReferences.filter(
      (_existing, index) => existingReferenceKeys[index] !== reference,
    );
  }

  const candidate = apply(references);
  if ("code" in candidate) {
    return {
      kind: "refused",
      changes: [],
      diagnostics: [candidate],
    };
  }

  if (options.validateCandidateGraph !== false) {
    observer?.onCandidateGraphValidation?.();
    const graphDiagnostics = validateRepository(candidate.discovery);
    if (graphDiagnostics.length > 0) {
      return {
        kind: "refused",
        changes: [],
        diagnostics: graphDiagnostics.map(asProposalDiagnostic),
      };
    }
  }

  const expected = context.sources.get(targetPath);
  if (expected === undefined) {
    return refusal(
      request,
      "LINK_SOURCE_BYTES_MISSING",
      `Captured source bytes are missing for ${targetPath}.`,
      targetPath,
      line,
    );
  }
  return {
    kind: "proposed",
    changes: [{ path: targetPath, expected, content: candidate.content }],
    diagnostics: [],
  };
}
