import { documentItems } from "./workflow-documents.js";
import { localDate } from "./local-date.js";
import { validateProseReferences } from "./workflow-links.js";
import { validateEpicLogs } from "./workflow-epic-log.js";
import { parseReferenceArray } from "./spec-references.js";
import { readCheckedRepositorySnapshot } from "./checked-repository.js";
import type { CheckedRepositorySnapshot } from "./checked-repository.js";
import type { QualifiedReference } from "./spec-references.js";
import { compareRepositoryText } from "./repository-order.js";
import type {
  DiscoveredArtifact,
  RepositoryDiagnostic,
  RepositoryDiscovery,
} from "./repository.js";
import type {
  EpicModel,
  PlanModel,
  TaskModel,
  WorkflowPlanReference,
  WorkflowTaskReference,
} from "./workflow-artifacts.js";
import type { SpecModel } from "./spec-model.js";

interface SourceLocation {
  readonly filePath: string;
  readonly line: number;
}

function compareDiagnostics(
  left: RepositoryDiagnostic,
  right: RepositoryDiagnostic,
): number {
  return (
    compareRepositoryText(left.filePath, right.filePath) ||
    left.line - right.line ||
    compareRepositoryText(left.code, right.code)
  );
}

function diagnosed(
  diagnostics: RepositoryDiagnostic[],
  source: SourceLocation,
  code: string,
  message: string,
): void {
  diagnostics.push({ ...source, code, message });
}

function artifactDiagnostics<T>(
  artifacts: readonly DiscoveredArtifact<T>[],
): RepositoryDiagnostic[] {
  return artifacts.flatMap((artifact) => [...artifact.diagnostics]);
}

function key(epicId: string, taskId: string): string {
  return `${epicId}\u0000${taskId}`;
}

function planObjects(plan: PlanModel): ReadonlySet<string> {
  return new Set(
    [
      ...plan.outcomes,
      ...plan.decisions,
      ...plan.constraints,
      ...plan.questions,
      ...plan.verification,
    ].map(({ id }) => id),
  );
}

export interface RepositoryReferenceTargetIndex {
  readonly planObjectIdsById: ReadonlyMap<string, ReadonlySet<string>>;
  readonly tasksById: ReadonlySet<string>;
  readonly taskPathsById: ReadonlyMap<string, string>;
}

export function buildRepositoryReferenceTargetIndex(
  discovery: RepositoryDiscovery,
): RepositoryReferenceTargetIndex {
  const planObjectIdsById = new Map<string, ReadonlySet<string>>();
  for (const [planId, plan] of indexBy(discovery.plans, (model) => model.id)) {
    planObjectIdsById.set(planId, planObjects(plan));
  }
  const tasksById = new Set<string>();
  const taskPathsById = new Map<string, string>();
  for (const phase of discovery.phases) {
    for (const task of phase.model.tasks) {
      const taskKey = key(phase.model.epicId, task.id);
      tasksById.add(taskKey);
      if (!taskPathsById.has(taskKey)) taskPathsById.set(taskKey, phase.path);
    }
  }
  return { planObjectIdsById, tasksById, taskPathsById };
}

function addPlanReferenceDiagnostics(
  reference: WorkflowPlanReference | QualifiedReference,
  source: SourceLocation,
  planObjectIdsById: ReadonlyMap<string, ReadonlySet<string>>,
  diagnostics: RepositoryDiagnostic[],
): void {
  const planId =
    "planId" in reference ? reference.planId : reference.artifactId;
  const objectId = reference.objectId;
  const objectIds = planObjectIdsById.get(planId);
  if (!objectIds) {
    diagnosed(
      diagnostics,
      source,
      "UNRESOLVED_PLAN_REFERENCE",
      `Plan reference @plan.${planId}${objectId ? `.${objectId}` : ""} does not resolve.`,
    );
    return;
  }
  if (objectId && !objectIds.has(objectId)) {
    diagnosed(
      diagnostics,
      source,
      "UNRESOLVED_PLAN_OBJECT_REFERENCE",
      `Plan object reference @plan.${planId}.${objectId} does not resolve.`,
    );
  }
}

function addTaskReferenceDiagnostics(
  reference: WorkflowTaskReference | QualifiedReference,
  source: SourceLocation,
  tasksById: ReadonlySet<string>,
  taskPathsById: ReadonlyMap<string, string>,
  diagnostics: RepositoryDiagnostic[],
): void {
  const epicId =
    "epicId" in reference ? reference.epicId : reference.artifactId;
  const taskId = "taskId" in reference ? reference.taskId : reference.objectId;
  const taskKey = taskId ? key(epicId, taskId) : "";
  const local = "value" in reference && /^@T/.test(reference.value);
  if (
    !taskId ||
    !tasksById.has(taskKey) ||
    (local && taskPathsById.get(taskKey) !== source.filePath)
  ) {
    diagnosed(
      diagnostics,
      source,
      "UNRESOLVED_TASK_REFERENCE",
      local
        ? `Task reference ${reference.value} does not resolve in this file.`
        : `Task reference @task.${epicId}.${taskId ?? ""} does not resolve.`,
    );
  }
}

function specDerivesFrom(model: SpecModel): readonly {
  readonly reference: QualifiedReference;
  readonly line: number;
}[] {
  const result: { reference: QualifiedReference; line: number }[] = [];
  for (const root of model.roots) {
    const field = /^derives_from\s+(.*)$/.exec(root.content.trim());
    if (!field) continue;
    for (const reference of parseReferenceArray(field[1]!) ?? []) {
      result.push({ reference, line: root.line });
    }
  }
  return result;
}

function indexBy<T>(
  artifacts: readonly DiscoveredArtifact<T>[],
  id: (artifact: T) => string,
): Map<string, T> {
  const result = new Map<string, T>();
  for (const { model } of artifacts) {
    const value = id(model);
    if (value && !result.has(value)) result.set(value, model);
  }
  return result;
}

function addDuplicateIdentityDiagnostics<T>(
  artifacts: readonly DiscoveredArtifact<T>[],
  identity: (model: T) => string,
  sourceLine: (model: T) => number,
  code: string,
  label: string,
  diagnostics: RepositoryDiagnostic[],
): void {
  const firstPathById = new Map<string, string>();
  for (const artifact of artifacts) {
    const id = identity(artifact.model);
    if (!id) continue;
    const existingPath = firstPathById.get(id);
    if (existingPath) {
      diagnosed(
        diagnostics,
        { filePath: artifact.path, line: sourceLine(artifact.model) },
        code,
        `${label} ${id} is already declared in ${existingPath}.`,
      );
    } else {
      firstPathById.set(id, artifact.path);
    }
  }
}

function validateIdentities(
  discovery: RepositoryDiscovery,
): RepositoryDiagnostic[] {
  const diagnostics: RepositoryDiagnostic[] = [];
  addDuplicateIdentityDiagnostics(
    discovery.plans,
    (model) => model.id,
    (model) => model.line,
    "DUPLICATE_PLAN_ID",
    "Plan ID",
    diagnostics,
  );
  addDuplicateIdentityDiagnostics(
    discovery.specs,
    (model) => model.name,
    (model) =>
      model.roots.find(({ content }) => /^spec\s+/.test(content.trim()))
        ?.line ?? 1,
    "DUPLICATE_SPEC_ID",
    "Spec ID",
    diagnostics,
  );
  addDuplicateIdentityDiagnostics(
    discovery.epics,
    (model) => model.id,
    (model) => model.line,
    "DUPLICATE_EPIC_ID",
    "Epic ID",
    diagnostics,
  );

  const firstPhasePathById = new Map<string, string>();
  const epicIds = new Set(discovery.epics.map(({ model }) => model.id));
  const firstTaskPathById = new Map<string, string>();
  for (const phase of discovery.phases) {
    const phaseKey = key(phase.model.epicId, phase.model.id);
    const firstPhasePath = firstPhasePathById.get(phaseKey);
    if (firstPhasePath) {
      diagnosed(
        diagnostics,
        { filePath: phase.path, line: phase.model.line },
        "DUPLICATE_PHASE_ID",
        `Phase ${phase.model.epicId}.${phase.model.id} is already declared in ${firstPhasePath}.`,
      );
    } else {
      firstPhasePathById.set(phaseKey, phase.path);
    }
    if (!epicIds.has(phase.model.epicId)) {
      diagnosed(
        diagnostics,
        { filePath: phase.path, line: phase.model.line },
        "UNRESOLVED_EPIC",
        `Phase ${phase.model.id} belongs to missing Epic ${phase.model.epicId}.`,
      );
    }

    for (const task of phase.model.tasks) {
      const taskKey = key(phase.model.epicId, task.id);
      const firstTaskPath = firstTaskPathById.get(taskKey);
      if (firstTaskPath) {
        diagnosed(
          diagnostics,
          { filePath: phase.path, line: task.line },
          "DUPLICATE_TASK_ID",
          `Task ${phase.model.epicId}.${task.id} is already declared in ${firstTaskPath}.`,
        );
      } else {
        firstTaskPathById.set(taskKey, phase.path);
      }
    }
  }
  return diagnostics;
}

interface TaskEntry {
  readonly epicId: string;
  readonly phaseId: string;
  readonly path: string;
  readonly task: TaskModel;
}

interface TaskEdge {
  readonly from: string;
  readonly to: string;
  readonly filePath: string;
  readonly line: number;
  readonly inherited: boolean;
}

function taskIndex(discovery: RepositoryDiscovery): Map<string, TaskEntry> {
  const result = new Map<string, TaskEntry>();
  for (const phase of discovery.phases) {
    for (const task of phase.model.tasks) {
      const taskKey = key(phase.model.epicId, task.id);
      if (!result.has(taskKey)) {
        result.set(taskKey, {
          epicId: phase.model.epicId,
          phaseId: phase.model.id,
          path: phase.path,
          task,
        });
      }
    }
  }
  return result;
}

function resolvedEdges(
  from: string,
  references: readonly WorkflowTaskReference[],
  filePath: string,
  tasks: ReadonlyMap<string, TaskEntry>,
  inherited: boolean,
): TaskEdge[] {
  return references.flatMap((reference) => {
    const to = key(reference.epicId, reference.taskId);
    const target = tasks.get(to);
    const local = /^@T/.test(reference.value);
    return target && (!local || target.path === filePath)
      ? [{ from, to, filePath, line: reference.line, inherited }]
      : [];
  });
}

function cycles(edges: readonly TaskEdge[]): TaskEdge[][] {
  const outgoing = new Map<string, TaskEdge[]>();
  const nodes = new Set<string>();
  for (const edge of edges) {
    nodes.add(edge.from);
    nodes.add(edge.to);
    const children = outgoing.get(edge.from) ?? [];
    children.push(edge);
    outgoing.set(edge.from, children);
  }
  for (const children of outgoing.values()) {
    children.sort(
      (left, right) =>
        compareRepositoryText(left.to, right.to) || left.line - right.line,
    );
  }

  const state = new Map<string, "visiting" | "visited">();
  const stack: string[] = [];
  const pathEdges: TaskEdge[] = [];
  const found: TaskEdge[][] = [];
  const signatures = new Set<string>();
  const visit = (node: string): void => {
    state.set(node, "visiting");
    stack.push(node);
    for (const edge of outgoing.get(node) ?? []) {
      const targetState = state.get(edge.to);
      if (targetState === "visiting") {
        const cycleStart = stack.indexOf(edge.to);
        const cycle = [...pathEdges.slice(cycleStart), edge];
        const signature = cycle
          .map(
            ({ from, to, filePath, line, inherited }) =>
              `${from}>${to}:${filePath}:${line}:${inherited}`,
          )
          .sort()
          .join("|");
        if (!signatures.has(signature)) {
          signatures.add(signature);
          found.push(cycle);
        }
      } else if (targetState !== "visited") {
        pathEdges.push(edge);
        visit(edge.to);
        pathEdges.pop();
      }
    }
    stack.pop();
    state.set(node, "visited");
  };

  for (const node of [...nodes].sort()) {
    if (!state.has(node)) visit(node);
  }
  return found;
}

function cycleDiagnostics(
  edges: readonly TaskEdge[],
  code: string,
  label: string,
  taskNames: ReadonlyMap<string, string>,
  diagnostics: RepositoryDiagnostic[],
  requireInherited = false,
): void {
  for (const cycle of cycles(edges)) {
    if (requireInherited && !cycle.some(({ inherited }) => inherited)) continue;
    const closingEdge = cycle.at(-1)!;
    const chain = [cycle[0]!.from, ...cycle.map(({ to }) => to)]
      .map((taskKey) => taskNames.get(taskKey) ?? taskKey)
      .join(" -> ");
    diagnosed(
      diagnostics,
      { filePath: closingEdge.filePath, line: closingEdge.line },
      code,
      `${label} cycle: ${chain}.`,
    );
  }
}

function validateCycles(
  discovery: RepositoryDiscovery,
): RepositoryDiagnostic[] {
  const diagnostics: RepositoryDiagnostic[] = [];
  const tasks = taskIndex(discovery);
  const epicArtifacts = new Map<string, (typeof discovery.epics)[number]>();
  for (const artifact of discovery.epics) {
    if (!epicArtifacts.has(artifact.model.id))
      epicArtifacts.set(artifact.model.id, artifact);
  }
  const epics = new Map(
    [...epicArtifacts].map(
      ([epicId, artifact]) => [epicId, artifact.model] as const,
    ),
  );
  const taskNames = new Map(
    [...tasks].map(([taskKey, entry]) => [
      taskKey,
      `@task.${entry.epicId}.${entry.task.id}`,
    ]),
  );
  const parentEdges: TaskEdge[] = [];
  const blockerEdges: TaskEdge[] = [];
  const ownBlockerEdgesByTask = new Map<string, TaskEdge[]>();
  const tasksByEpic = new Map<string, TaskEntry[]>();

  for (const [taskKey, entry] of tasks) {
    parentEdges.push(
      ...resolvedEdges(taskKey, entry.task.parent, entry.path, tasks, false),
    );
    const ownBlockers = resolvedEdges(
      taskKey,
      entry.task.blockedBy,
      entry.path,
      tasks,
      false,
    );
    blockerEdges.push(...ownBlockers);
    ownBlockerEdgesByTask.set(taskKey, ownBlockers);
    const epicTasks = tasksByEpic.get(entry.epicId) ?? [];
    epicTasks.push(entry);
    tasksByEpic.set(entry.epicId, epicTasks);
  }

  const hasParentCycle = cycles(parentEdges).length > 0;

  // Parent edges compress inherited task blockers; virtual Epic nodes compress Epic blockers.
  // Every cycle in the expanded effective graph appears here, so an acyclic candidate proves
  // there is no effective cycle. Expand candidates to preserve their original diagnostics.
  const effectiveCycleCandidateEdges = [...parentEdges, ...blockerEdges];
  for (const [epicId, artifact] of epicArtifacts) {
    if (artifact.model.blockedBy.length === 0) continue;
    const epicNode = `\u0001epic\u0000${epicId}`;
    for (const entry of tasksByEpic.get(epicId) ?? []) {
      effectiveCycleCandidateEdges.push({
        from: key(entry.epicId, entry.task.id),
        to: epicNode,
        filePath: entry.path,
        line: entry.task.line,
        inherited: true,
      });
    }
    for (const reference of artifact.model.blockedBy) {
      const target = key(reference.epicId, reference.taskId);
      if (!tasks.has(target)) continue;
      effectiveCycleCandidateEdges.push({
        from: epicNode,
        to: target,
        filePath: artifact.path,
        line: reference.line,
        inherited: true,
      });
    }
  }

  const hasEffectiveCycleCandidate =
    cycles(effectiveCycleCandidateEdges).length > 0;
  if (hasEffectiveCycleCandidate) {
    const effectiveBlockerEdges: TaskEdge[] = [];
    type BlockerSource = {
      readonly reference: WorkflowTaskReference;
      readonly filePath: string;
    };
    const ancestorBlockersByTask = new Map<string, readonly BlockerSource[]>();
    const blockersThroughTask = new Map<string, readonly BlockerSource[]>();
    const ancestorBlockers = (entry: TaskEntry): readonly BlockerSource[] => {
      const entryKey = key(entry.epicId, entry.task.id);
      if (ancestorBlockersByTask.has(entryKey))
        return ancestorBlockersByTask.get(entryKey)!;

      const path: TaskEntry[] = [entry];
      let inherited: readonly BlockerSource[] = [];
      let cursor = entry;
      for (;;) {
        const parentReference = cursor.task.parent[0];
        if (!parentReference) break;
        const parentKey = key(parentReference.epicId, parentReference.taskId);
        const parent = tasks.get(parentKey);
        if (!parent) break;
        const cachedThrough = blockersThroughTask.get(parentKey);
        if (cachedThrough) {
          inherited = cachedThrough;
          break;
        }
        path.push(parent);
        cursor = parent;
      }

      while (path.length > 0) {
        const current = path.pop()!;
        const currentKey = key(current.epicId, current.task.id);
        ancestorBlockersByTask.set(currentKey, inherited);
        inherited = [
          ...current.task.blockedBy.map((reference) => ({
            reference,
            filePath: current.path,
          })),
          ...inherited,
        ];
        blockersThroughTask.set(currentKey, inherited);
      }
      return ancestorBlockersByTask.get(entryKey)!;
    };

    for (const [taskKey, entry] of tasks) {
      effectiveBlockerEdges.push(...ownBlockerEdgesByTask.get(taskKey)!);

      if (hasParentCycle) {
        const visitedParents = new Set([taskKey]);
        let parentReference = entry.task.parent[0];
        while (parentReference) {
          const parentKey = key(parentReference.epicId, parentReference.taskId);
          if (visitedParents.has(parentKey)) break;
          visitedParents.add(parentKey);
          const parent = tasks.get(parentKey);
          if (!parent) break;
          effectiveBlockerEdges.push(
            ...resolvedEdges(
              taskKey,
              parent.task.blockedBy,
              parent.path,
              tasks,
              true,
            ),
          );
          parentReference = parent.task.parent[0];
        }
      } else {
        for (const { reference, filePath } of ancestorBlockers(entry)) {
          effectiveBlockerEdges.push(
            ...resolvedEdges(taskKey, [reference], filePath, tasks, true),
          );
        }
      }

      const epic = epics.get(entry.epicId);
      if (epic) {
        const epicPath = epicArtifacts.get(entry.epicId)?.path ?? "";
        effectiveBlockerEdges.push(
          ...resolvedEdges(taskKey, epic.blockedBy, epicPath, tasks, true),
        );
      }
    }

    cycleDiagnostics(
      effectiveBlockerEdges,
      "TASK_EFFECTIVE_BLOCKER_CYCLE",
      "Effective blocking relationship",
      taskNames,
      diagnostics,
      true,
    );
  }

  cycleDiagnostics(
    parentEdges,
    "TASK_PARENT_CYCLE",
    "Parent relationship",
    taskNames,
    diagnostics,
  );
  cycleDiagnostics(
    blockerEdges,
    "TASK_BLOCKER_CYCLE",
    "Blocking relationship",
    taskNames,
    diagnostics,
  );
  return diagnostics;
}

function validateReferences(
  discovery: RepositoryDiscovery,
  sourcePaths?: ReadonlySet<string>,
  includeArtifactDiagnostics = true,
  includeGlobalDiagnostics = true,
  targetIndex?: RepositoryReferenceTargetIndex,
): RepositoryDiagnostic[] {
  const diagnostics = [
    ...(includeArtifactDiagnostics
      ? [
          ...artifactDiagnostics(discovery.plans),
          ...artifactDiagnostics(discovery.epics),
          ...artifactDiagnostics(discovery.logs),
          ...artifactDiagnostics(discovery.phases),
          ...artifactDiagnostics(discovery.specs),
        ]
      : []),
    ...(includeGlobalDiagnostics
      ? [
          ...validateIdentities(discovery),
          ...validateEpicLogs(discovery),
          ...validateCycles(discovery),
        ]
      : []),
  ];
  const { planObjectIdsById, tasksById, taskPathsById } =
    targetIndex ?? buildRepositoryReferenceTargetIndex(discovery);

  for (const { path, model } of discovery.epics) {
    if (sourcePaths && !sourcePaths.has(path)) continue;
    for (const reference of model.derivesFrom) {
      addPlanReferenceDiagnostics(
        reference,
        { filePath: path, line: reference.line },
        planObjectIdsById,
        diagnostics,
      );
    }
    for (const reference of model.blockedBy) {
      addTaskReferenceDiagnostics(
        reference,
        { filePath: path, line: reference.line },
        tasksById,
        taskPathsById,
        diagnostics,
      );
    }
  }

  for (const { path, model } of discovery.phases) {
    if (sourcePaths && !sourcePaths.has(path)) continue;
    for (const task of model.tasks) {
      for (const reference of task.derivesFrom) {
        addPlanReferenceDiagnostics(
          reference,
          { filePath: path, line: reference.line },
          planObjectIdsById,
          diagnostics,
        );
      }
      for (const reference of task.satisfies) {
        addPlanReferenceDiagnostics(
          reference,
          { filePath: path, line: reference.line },
          planObjectIdsById,
          diagnostics,
        );
      }
      for (const reference of [...task.parent, ...task.blockedBy]) {
        addTaskReferenceDiagnostics(
          reference,
          { filePath: path, line: reference.line },
          tasksById,
          taskPathsById,
          diagnostics,
        );
      }
    }
  }

  for (const { path, model } of discovery.specs) {
    if (sourcePaths && !sourcePaths.has(path)) continue;
    for (const { reference, line } of specDerivesFrom(model)) {
      const source = { filePath: path, line };
      if (reference.artifactKind === "plan") {
        addPlanReferenceDiagnostics(
          reference,
          source,
          planObjectIdsById,
          diagnostics,
        );
      } else if (reference.artifactKind === "task") {
        addTaskReferenceDiagnostics(
          reference,
          source,
          tasksById,
          taskPathsById,
          diagnostics,
        );
      }
    }
  }

  return diagnostics.sort(compareDiagnostics);
}

/** Resolve all cross-artifact references against one repository discovery snapshot. */
export function validateRepository(
  discovery: RepositoryDiscovery,
): RepositoryDiagnostic[] {
  return [
    ...validateReferences(discovery),
    ...validateProseReferences(discovery),
  ].sort(compareDiagnostics);
}

/** Validate repository-wide identifier uniqueness and phase-to-Epic ownership. */
export function validateRepositoryIdentities(
  discovery: RepositoryDiscovery,
): RepositoryDiagnostic[] {
  return validateIdentities(discovery);
}

/** Validate cross-artifact references only for the requested source files. */
export function validateRepositoryReferencesForPaths(
  discovery: RepositoryDiscovery,
  sourcePaths: ReadonlySet<string>,
  targetIndex?: RepositoryReferenceTargetIndex,
): RepositoryDiagnostic[] {
  return validateReferences(discovery, sourcePaths, false, false, targetIndex);
}

/** Recompute task-cycle diagnostics for a selected connected component. */
export function validateRepositoryCyclesForTasks(
  discovery: RepositoryDiscovery,
  taskIds: ReadonlySet<string>,
): RepositoryDiagnostic[] {
  if (taskIds.size === 0) return [];
  const epicIds = new Set(
    [...taskIds]
      .map((id) => /^@task\.([^.]+)\./.exec(id)?.[1])
      .filter((value): value is string => value !== undefined),
  );
  const phases = discovery.phases.flatMap((phase) => {
    const tasks = phase.model.tasks.filter((task) =>
      taskIds.has(`@task.${phase.model.epicId}.${task.id}`),
    );
    return tasks.length === 0
      ? []
      : [{ ...phase, model: { ...phase.model, tasks } }];
  });
  const selected: RepositoryDiscovery = {
    plans: [],
    specs: [],
    epics: discovery.epics.filter(({ model }) => epicIds.has(model.id)),
    logs: [],
    phases,
  };
  return validateCycles(selected);
}

export class InvalidRepositoryError extends Error {
  override readonly name = "InvalidRepositoryError";

  constructor(readonly diagnostics: readonly RepositoryDiagnostic[]) {
    super(
      `Repository validation failed with ${diagnostics.length} diagnostic(s).`,
    );
  }
}

function requireValidRepository(discovery: RepositoryDiscovery): void {
  const diagnostics = validateRepository(discovery);
  if (diagnostics.length > 0) throw new InvalidRepositoryError(diagnostics);
}

export type TaskReadinessReason =
  | "ambiguous-task"
  | "task-not-open"
  | "not-leaf"
  | "epic-not-active"
  | "deferred"
  | "unresolved-blocker";

export interface TaskReadiness {
  readonly epicId: string;
  readonly phaseId: string;
  readonly filePath: string;
  readonly task: TaskModel;
  readonly ready: boolean;
  readonly reasons: readonly TaskReadinessReason[];
  readonly unresolvedBlockers: readonly string[];
}

/** Compact batch row. `blocked` means an unresolved dependency, not any reason for unready work. */
export interface TaskReadinessSummary {
  readonly epicId: string;
  readonly phaseId: string;
  readonly filePath: string;
  readonly task: TaskModel;
  readonly ready: boolean;
  readonly blocked: boolean;
  readonly reasons: readonly TaskReadinessReason[];
}

export interface TaskProgress {
  /** Non-tombstone leaf tasks, including completed tasks. */
  readonly totalLeafTasks: number;
  readonly unfinishedLeafTasks: number;
  readonly finishedLeafTasks: number;
  readonly tombstoneLeafTasks: number;
  /** Status counts for non-tombstone leaf tasks. */
  readonly statusCounts: Readonly<Record<string, number>>;
}

interface QueryIndex {
  readonly tasks: ReadonlyMap<string, TaskEntry>;
  readonly taskCounts: ReadonlyMap<string, number>;
  readonly children: ReadonlySet<string>;
  readonly epics: ReadonlyMap<string, EpicModel>;
  readonly epicCounts: ReadonlyMap<string, number>;
  readonly unresolvedBlockerStateByTask: Map<string, boolean>;
  readonly unresolvedEpicBlockerStateById: Map<string, boolean>;
  /**
   * The tag verb of every Markdown item, by `@<kind>.<name>#<slug>`, read on first use: most
   * repositories block no Task on an item, and the index is built once per snapshot.
   */
  readonly itemVerbs: { read(): ReadonlyMap<string, string> };
}

/** The tag verbs under which a question or decision no longer holds work back. */
const settledItemVerbs: ReadonlySet<string> = new Set([
  "answered",
  "decided",
  "accepted",
  "rejected",
  "dropped",
]);

const checkedQueryIndexes = new WeakMap<object, QueryIndex>();

function countBy<T>(
  values: readonly T[],
  keyOf: (value: T) => string,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const value of values) {
    const key = keyOf(value);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function lazyItemVerbs(discovery: RepositoryDiscovery): QueryIndex["itemVerbs"] {
  let verbs: Map<string, string> | undefined;
  return {
    read() {
      if (verbs === undefined) {
        verbs = new Map();
        for (const item of documentItems(discovery))
          verbs.set(item.address, item.verb);
      }
      return verbs;
    },
  };
}

function queryIndex(discovery: RepositoryDiscovery): QueryIndex {
  const tasks = taskIndex(discovery);
  const taskCounts = countBy(
    discovery.phases.flatMap(({ model }) =>
      model.tasks.map((task) => key(model.epicId, task.id)),
    ),
    (value) => value,
  );
  const epicCounts = countBy(
    discovery.epics.map(({ model }) => model.id),
    (value) => value,
  );
  const children = new Set<string>();
  for (const phase of discovery.phases) {
    for (const task of phase.model.tasks) {
      for (const parent of task.parent) {
        if (parent.epicId === phase.model.epicId) {
          children.add(key(parent.epicId, parent.taskId));
        }
      }
    }
  }
  return {
    tasks,
    taskCounts,
    children,
    epics: indexBy(discovery.epics, (model) => model.id),
    epicCounts,
    unresolvedBlockerStateByTask: new Map(),
    unresolvedEpicBlockerStateById: new Map(),
    itemVerbs: lazyItemVerbs(discovery),
  };
}

function queryIndexForChecked(
  snapshot: ReturnType<typeof checkedRepositoryData>,
): QueryIndex {
  const cached = checkedQueryIndexes.get(snapshot);
  if (cached) return cached;
  const index = queryIndex(snapshot.discovery);
  checkedQueryIndexes.set(snapshot, index);
  return index;
}

function asOfDate(asOf?: string): string {
  const value = asOf ?? localDate(new Date());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new RangeError(`asOf must be an ISO date: ${value}`);
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
  ) {
    throw new RangeError(`asOf must be a valid ISO date: ${value}`);
  }
  return value;
}

interface EffectiveBlocker {
  readonly reference: WorkflowTaskReference;
}

function effectiveBlockers(
  entry: TaskEntry,
  index: QueryIndex,
): EffectiveBlocker[] {
  const blockers: EffectiveBlocker[] = entry.task.blockedBy.map(
    (reference) => ({ reference }),
  );
  const visitedParents = new Set([key(entry.epicId, entry.task.id)]);
  let parentReference = entry.task.parent[0];
  while (parentReference) {
    if (parentReference.epicId !== entry.epicId) break;
    const parentKey = key(parentReference.epicId, parentReference.taskId);
    if (visitedParents.has(parentKey) || index.taskCounts.get(parentKey) !== 1)
      break;
    visitedParents.add(parentKey);
    const parent = index.tasks.get(parentKey);
    if (!parent) break;
    blockers.push(...parent.task.blockedBy.map((reference) => ({ reference })));
    parentReference = parent.task.parent[0];
  }
  for (const reference of index.epics.get(entry.epicId)?.blockedBy ?? []) {
    blockers.push({ reference });
  }
  return blockers;
}

/** The Markdown items a Task and its parents wait on that are not yet settled. */
function unsettledItemBlockers(
  task: TaskEntry["task"],
  index: QueryIndex,
): string[] {
  const items = task.blockedByItems;
  if (items === undefined) return [];
  const verbs = index.itemVerbs.read();
  return items
    .map(({ address }) => address)
    .filter((address) => !settledItemVerbs.has(verbs.get(address) ?? ""));
}

/** The unsettled Markdown items this Task or any parent waits on. */
function effectiveItemBlockers(entry: TaskEntry, index: QueryIndex): string[] {
  const found = unsettledItemBlockers(entry.task, index);
  const visited = new Set([key(entry.epicId, entry.task.id)]);
  let parentReference = entry.task.parent[0];
  while (parentReference && parentReference.epicId === entry.epicId) {
    const parentKey = key(parentReference.epicId, parentReference.taskId);
    if (visited.has(parentKey) || index.taskCounts.get(parentKey) !== 1) break;
    visited.add(parentKey);
    const parent = index.tasks.get(parentKey);
    if (!parent) break;
    found.push(...unsettledItemBlockers(parent.task, index));
    parentReference = parent.task.parent[0];
  }
  return found;
}

function isSatisfiedBlocker(
  reference: WorkflowTaskReference,
  index: QueryIndex,
): boolean {
  const taskKey = key(reference.epicId, reference.taskId);
  if (index.taskCounts.get(taskKey) !== 1) return false;
  const blocker = index.tasks.get(taskKey)?.task;
  return (
    blocker?.status === "done" ||
    blocker?.status === "superseded" ||
    blocker?.status === "tombstone"
  );
}

function hasUnresolvedEpicBlocker(epicId: string, index: QueryIndex): boolean {
  const cached = index.unresolvedEpicBlockerStateById.get(epicId);
  if (cached !== undefined) return cached;
  const unresolved = (index.epics.get(epicId)?.blockedBy ?? []).some(
    (reference) => !isSatisfiedBlocker(reference, index),
  );
  index.unresolvedEpicBlockerStateById.set(epicId, unresolved);
  return unresolved;
}

/** Memoize whether this task or any parent in its request-scoped index has an unsatisfied blocker. */
function hasUnresolvedEffectiveBlocker(
  entry: TaskEntry,
  index: QueryIndex,
): boolean {
  const entryKey = key(entry.epicId, entry.task.id);
  const cached = index.unresolvedBlockerStateByTask.get(entryKey);
  if (cached !== undefined) return cached;

  const path: TaskEntry[] = [];
  let cursor = entry;
  let unresolved = false;
  for (;;) {
    const cursorKey = key(cursor.epicId, cursor.task.id);
    const cursorState = index.unresolvedBlockerStateByTask.get(cursorKey);
    if (cursorState !== undefined) {
      unresolved = cursorState;
      break;
    }
    path.push(cursor);
    const parentReference = cursor.task.parent[0];
    if (!parentReference || parentReference.epicId !== cursor.epicId) break;
    const parentKey = key(parentReference.epicId, parentReference.taskId);
    if (index.taskCounts.get(parentKey) !== 1) break;
    const parent = index.tasks.get(parentKey);
    if (!parent) break;
    cursor = parent;
  }

  while (path.length > 0) {
    const current = path.pop()!;
    unresolved =
      unresolved ||
      current.task.blockedBy.some(
        (reference) => !isSatisfiedBlocker(reference, index),
      ) ||
      unsettledItemBlockers(current.task, index).length > 0 ||
      hasUnresolvedEpicBlocker(current.epicId, index);
    index.unresolvedBlockerStateByTask.set(
      key(current.epicId, current.task.id),
      unresolved,
    );
  }
  return index.unresolvedBlockerStateByTask.get(entryKey)!;
}

function canBeReadyIgnoringBlockers(
  entry: TaskEntry,
  index: QueryIndex,
  asOf: string,
): boolean {
  const taskKey = key(entry.epicId, entry.task.id);
  if (index.taskCounts.get(taskKey) !== 1 || entry.task.status !== "open")
    return false;
  if (index.children.has(taskKey)) return false;
  if (
    index.epicCounts.get(entry.epicId) !== 1 ||
    index.epics.get(entry.epicId)?.status !== "active"
  ) {
    return false;
  }
  return !entry.task.deferUntil || entry.task.deferUntil <= asOf;
}

function readinessFor(
  entry: TaskEntry,
  index: QueryIndex,
  asOf: string,
): TaskReadiness {
  const unresolvedBlockers = [
    ...new Set([
      ...effectiveBlockers(entry, index)
        .filter(({ reference }) => !isSatisfiedBlocker(reference, index))
        .map(({ reference }) => reference.value),
      ...effectiveItemBlockers(entry, index),
    ]),
  ];
  const reasons = readinessReasons(
    entry,
    index,
    asOf,
    unresolvedBlockers.length > 0,
  );

  return {
    epicId: entry.epicId,
    phaseId: entry.phaseId,
    filePath: entry.path,
    task: entry.task,
    ready: reasons.length === 0,
    reasons,
    unresolvedBlockers,
  };
}

function readinessReasons(
  entry: TaskEntry,
  index: QueryIndex,
  asOf: string,
  blocked: boolean,
): TaskReadinessReason[] {
  const reasons: TaskReadinessReason[] = [];
  const taskKey = key(entry.epicId, entry.task.id);
  if (index.taskCounts.get(taskKey) !== 1) reasons.push("ambiguous-task");
  if (entry.task.status !== "open") reasons.push("task-not-open");
  if (index.children.has(taskKey)) reasons.push("not-leaf");
  const epic = index.epics.get(entry.epicId);
  if (index.epicCounts.get(entry.epicId) !== 1 || epic?.status !== "active") {
    reasons.push("epic-not-active");
  }
  if (entry.task.deferUntil && entry.task.deferUntil > asOf)
    reasons.push("deferred");
  if (blocked) reasons.push("unresolved-blocker");
  return reasons;
}

function checkedRepositoryData(value: CheckedRepositorySnapshot) {
  const snapshot = readCheckedRepositorySnapshot(value);
  if (!snapshot) {
    throw new TypeError(
      "Expected a snapshot returned by checkRepositoryWithDiscovery.",
    );
  }
  if (!snapshot.result.ok)
    throw new InvalidRepositoryError(snapshot.result.diagnostics);
  return snapshot;
}

/** Read all task readiness in one checked, request-scoped graph index. */
export function getTaskReadinessSummaries(
  checked: CheckedRepositorySnapshot,
  asOf?: string,
): TaskReadinessSummary[] {
  const snapshot = checkedRepositoryData(checked);
  const date = asOfDate(asOf);
  const index = queryIndexForChecked(snapshot);
  const entries = [...index.tasks.values()].sort(
    (left, right) =>
      compareRepositoryText(left.epicId, right.epicId) ||
      compareOrderedTaskIds(left.phaseId, right.phaseId) ||
      compareOrderedTaskIds(left.task.id, right.task.id) ||
      compareRepositoryText(left.path, right.path),
  );

  return entries.map((entry) => {
    const blocked = hasUnresolvedEffectiveBlocker(entry, index);
    const reasons = readinessReasons(entry, index, date, blocked);
    return {
      epicId: entry.epicId,
      phaseId: entry.phaseId,
      filePath: entry.path,
      task: entry.task,
      ready: reasons.length === 0,
      blocked,
      reasons,
    };
  });
}

/** Read selected-task readiness from an already checked discovery without rechecking the repo. */
export function getTaskReadinessDetail(
  checked: CheckedRepositorySnapshot,
  epicId: string,
  taskId: string,
  asOf?: string,
): TaskReadiness | undefined {
  const snapshot = checkedRepositoryData(checked);
  const date = asOfDate(asOf);
  const index = queryIndexForChecked(snapshot);
  const entry = index.tasks.get(key(epicId, taskId));
  if (!entry) return undefined;
  return readinessFor(entry, index, date);
}

/**
 * v1 query defaults are implementation policy and remain revisable without changing the artifact
 * schema: only open leaf tasks can be ready; blockers need done/tombstone targets; only active
 * Epics release ready work; defer_until is inclusive of asOf; parent status does not gate children.
 */
export function getTaskReadiness(
  discovery: RepositoryDiscovery,
  epicId: string,
  taskId: string,
  asOf?: string,
): TaskReadiness | undefined {
  requireValidRepository(discovery);
  const index = queryIndex(discovery);
  const entry = index.tasks.get(key(epicId, taskId));
  if (!entry) return undefined;
  return readinessFor(entry, index, asOfDate(asOf));
}

function compareIntegerSegments(left: string, right: string): number {
  const normalizedLeft = left.replace(/^0+(?=\d)/, "");
  const normalizedRight = right.replace(/^0+(?=\d)/, "");
  return (
    normalizedLeft.length - normalizedRight.length ||
    (normalizedLeft < normalizedRight
      ? -1
      : normalizedLeft > normalizedRight
        ? 1
        : 0)
  );
}

function compareOrderedTaskIds(left: string, right: string): number {
  const leftSegments = left.slice(1).match(/\d+|[A-Za-z]+/g) ?? [];
  const rightSegments = right.slice(1).match(/\d+|[A-Za-z]+/g) ?? [];
  const sharedLength = Math.min(leftSegments.length, rightSegments.length);
  for (let index = 0; index < sharedLength; index += 1) {
    const leftSegment = leftSegments[index]!;
    const rightSegment = rightSegments[index]!;
    const leftIsNumber = /^\d+$/.test(leftSegment);
    const rightIsNumber = /^\d+$/.test(rightSegment);
    const comparison =
      leftIsNumber && rightIsNumber
        ? compareIntegerSegments(leftSegment, rightSegment)
        : leftSegment < rightSegment
          ? -1
          : leftSegment > rightSegment
            ? 1
            : 0;
    if (comparison !== 0) return comparison;
  }
  return (
    leftSegments.length - rightSegments.length ||
    compareRepositoryText(left, right)
  );
}

const taskPriorityRank: Record<TaskModel["priority"], number> = {
  max: 0,
  high: 1,
  medium: 2,
  low: 3,
};

function compareTaskEntries(left: TaskEntry, right: TaskEntry): number {
  return (
    taskPriorityRank[left.task.priority] -
      taskPriorityRank[right.task.priority] ||
    compareOrderedTaskIds(left.task.id, right.task.id) ||
    compareRepositoryText(left.epicId, right.epicId)
  );
}

/** Return the first ready leaf task by max/high/medium/low priority, then OrderedKey, then Epic ID. */
export function getNextTask(
  discovery: RepositoryDiscovery,
  asOf?: string,
): TaskReadiness | undefined {
  requireValidRepository(discovery);
  // Capture the default UTC date once so a query cannot straddle midnight.
  const date = asOfDate(asOf);
  const index = queryIndex(discovery);
  let next: TaskEntry | undefined;
  for (const entry of index.tasks.values()) {
    if (!canBeReadyIgnoringBlockers(entry, index, date)) continue;
    if (hasUnresolvedEffectiveBlocker(entry, index)) continue;
    if (!next || compareTaskEntries(entry, next) < 0) next = entry;
  }
  return next ? readinessFor(next, index, date) : undefined;
}

function progressFor(
  entries: readonly TaskEntry[],
  index: QueryIndex,
): TaskProgress {
  const leafTasks = entries.filter(
    ({ epicId, task }) => !index.children.has(key(epicId, task.id)),
  );
  const statusCounts: Record<string, number> = {};
  let unfinishedLeafTasks = 0;
  let finishedLeafTasks = 0;
  let tombstoneLeafTasks = 0;
  for (const { task } of leafTasks) {
    if (task.status === "tombstone") {
      tombstoneLeafTasks += 1;
      continue;
    }
    statusCounts[task.status] = (statusCounts[task.status] ?? 0) + 1;
    if (task.status === "done" || task.status === "superseded")
      finishedLeafTasks += 1;
    else unfinishedLeafTasks += 1;
  }
  return {
    totalLeafTasks: leafTasks.length - tombstoneLeafTasks,
    unfinishedLeafTasks,
    finishedLeafTasks,
    tombstoneLeafTasks,
    statusCounts,
  };
}

/** Counts leaf work once; tombstones are reported separately and excluded from active totals. */
export function getEpicProgress(
  discovery: RepositoryDiscovery,
  epicId: string,
): TaskProgress | undefined {
  requireValidRepository(discovery);
  const index = queryIndex(discovery);
  if (index.epicCounts.get(epicId) !== 1) return undefined;
  const entries = [...index.tasks.values()].filter(
    (entry) => entry.epicId === epicId,
  );
  return progressFor(entries, index);
}

/** Count leaf work for one checked Epic without repeating repository validation. */
export function getEpicProgressDetail(
  checked: CheckedRepositorySnapshot,
  epicId: string,
): TaskProgress | undefined {
  const snapshot = checkedRepositoryData(checked);
  const index = queryIndexForChecked(snapshot);
  if (index.epicCounts.get(epicId) !== 1) return undefined;
  const entries = [...index.tasks.values()].filter(
    (entry) => entry.epicId === epicId,
  );
  return progressFor(entries, index);
}

/** Phase progress uses repository-wide parent links, including children in other phases. */
export function getPhaseProgress(
  discovery: RepositoryDiscovery,
  epicId: string,
  phaseId: string,
): TaskProgress | undefined {
  requireValidRepository(discovery);
  const matchingPhases = discovery.phases.filter(
    ({ model }) => model.epicId === epicId && model.id === phaseId,
  );
  if (matchingPhases.length !== 1) return undefined;
  const index = queryIndex(discovery);
  if (index.epicCounts.get(epicId) !== 1) return undefined;
  const entries = [...index.tasks.values()].filter(
    (entry) => entry.epicId === epicId && entry.phaseId === phaseId,
  );
  return progressFor(entries, index);
}

/** Count phase leaf work using repository-wide parents from one checked snapshot. */
export function getPhaseProgressDetail(
  checked: CheckedRepositorySnapshot,
  epicId: string,
  phaseId: string,
): TaskProgress | undefined {
  const snapshot = checkedRepositoryData(checked);
  const { discovery } = snapshot;
  const matchingPhase = discovery.phases.some(
    ({ model }) => model.epicId === epicId && model.id === phaseId,
  );
  if (!matchingPhase) return undefined;
  const index = queryIndexForChecked(snapshot);
  if (index.epicCounts.get(epicId) !== 1) return undefined;
  const entries = [...index.tasks.values()].filter(
    (entry) => entry.epicId === epicId && entry.phaseId === phaseId,
  );
  return progressFor(entries, index);
}
