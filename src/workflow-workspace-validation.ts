import {
  buildRepositoryReferenceTargetIndex,
  validateRepositoryCyclesForTasks,
  validateRepositoryIdentities,
  validateRepositoryReferencesForPaths,
} from "./repository-graph.js";
import type { RepositoryReferenceTargetIndex } from "./repository-graph.js";
import type {
  DiscoveredArtifact,
  RepositoryDiagnostic,
  RepositoryDiscovery,
} from "./repository-discovery.js";
import { validateEpicLogs } from "./workflow-epic-log.js";
import { workflowTaskFileKind } from "./workflow-artifacts.js";
import type {
  EpicLogModel,
  EpicModel,
  PhaseTasksModel,
  PlanModel,
} from "./workflow-artifacts.js";
import type { SpecModel } from "./spec-model.js";
import { compareRepositoryText } from "./repository-order.js";
import {
  WorkspaceDeltaMap,
  WorkspaceDeltaSet,
  workspaceDeltaMetrics,
  type MutableWorkspaceDeltaMap,
} from "./workspace-delta-map.js";

interface SourceArtifacts {
  readonly plan?: DiscoveredArtifact<PlanModel>;
  readonly epic?: DiscoveredArtifact<EpicModel>;
  readonly log?: DiscoveredArtifact<EpicLogModel>;
  readonly phase?: DiscoveredArtifact<PhaseTasksModel>;
  readonly spec?: DiscoveredArtifact<SpecModel>;
}

type SourceArtifactIndex = ReadonlyMap<string, SourceArtifacts>;

export interface WorkspaceValidationImpact {
  readonly paths: readonly string[];
  readonly referencePaths: ReadonlySet<string>;
  readonly cyclePaths: ReadonlySet<string>;
  readonly cycleTaskIds: ReadonlySet<string>;
}

export interface WorkspaceValidationUpdate {
  readonly validator: IncrementalWorkspaceValidator;
  readonly identityPaths: readonly string[];
  readonly indexMapCompactions: number;
  readonly indexMapCompactionEntries: number;
}

type IdentityKind = "plan" | "spec" | "epic" | "phase" | "task";

interface IdentityEntry {
  readonly key: string;
  readonly kind: IdentityKind;
  readonly id: string;
  readonly path: string;
  readonly line: number;
  readonly epicId?: string;
}

interface IdentityState {
  readonly bySource: ReadonlyMap<string, readonly IdentityEntry[]>;
  readonly byKey: ReadonlyMap<string, readonly IdentityEntry[]>;
  // The outer map is copy-on-write; owned sets are mutated only after cloning.
  readonly phasePathsByEpic: ReadonlyMap<string, Set<string>>;
  readonly diagnosticsByPath: ReadonlyMap<
    string,
    readonly RepositoryDiagnostic[]
  >;
}

type ReferenceTargetEntry =
  | {
      readonly kind: "plan";
      readonly key: string;
      readonly path: string;
      readonly objectIds: ReadonlySet<string>;
    }
  | {
      readonly kind: "task";
      readonly key: string;
      readonly path: string;
    };

interface ReferenceTargetState {
  readonly bySource: ReadonlyMap<string, readonly ReferenceTargetEntry[]>;
  readonly plansById: ReadonlyMap<string, readonly ReferenceTargetEntry[]>;
  readonly tasksById: ReadonlyMap<string, readonly ReferenceTargetEntry[]>;
  readonly index: RepositoryReferenceTargetIndex;
}

function buildSourceArtifactIndex(
  discovery: RepositoryDiscovery,
): SourceArtifactIndex {
  const result = new Map<string, SourceArtifacts>();
  for (const artifact of discovery.plans)
    result.set(artifact.path, {
      ...result.get(artifact.path),
      plan: artifact,
    });
  for (const artifact of discovery.epics)
    result.set(artifact.path, {
      ...result.get(artifact.path),
      epic: artifact,
    });
  for (const artifact of discovery.logs)
    result.set(artifact.path, {
      ...result.get(artifact.path),
      log: artifact,
    });
  for (const artifact of discovery.phases)
    result.set(artifact.path, {
      ...result.get(artifact.path),
      phase: artifact,
    });
  for (const artifact of discovery.specs)
    result.set(artifact.path, {
      ...result.get(artifact.path),
      spec: artifact,
    });
  return result;
}

function updateSourceArtifactIndex(
  previous: SourceArtifactIndex,
  changedArtifacts: RepositoryDiscovery,
  changedPaths: readonly string[],
): SourceArtifactIndex {
  if (changedPaths.length === 0) return previous;
  const next = new WorkspaceDeltaMap(previous);
  const changedIndex = buildSourceArtifactIndex(changedArtifacts);
  for (const path of changedPaths) {
    const source = changedIndex.get(path);
    if (source) next.set(path, source);
    else next.delete(path);
  }
  return next;
}

function discoveryForSources(
  sourceIndex: SourceArtifactIndex,
  paths: ReadonlySet<string>,
): RepositoryDiscovery {
  const plans: DiscoveredArtifact<PlanModel>[] = [];
  const epics: DiscoveredArtifact<EpicModel>[] = [];
  const logs: DiscoveredArtifact<EpicLogModel>[] = [];
  const phases: DiscoveredArtifact<PhaseTasksModel>[] = [];
  const specs: DiscoveredArtifact<SpecModel>[] = [];
  for (const path of paths) {
    const source = sourceIndex.get(path);
    if (source?.plan) plans.push(source.plan);
    if (source?.epic) epics.push(source.epic);
    if (source?.log) logs.push(source.log);
    if (source?.phase) phases.push(source.phase);
    if (source?.spec) specs.push(source.spec);
  }
  return { plans, epics, logs, phases, specs };
}

/** Epic-and-log fit (`validateEpicLogs`), by path; it reads every Epic and log. */
function epicLogDiagnostics(
  sourceIndex: SourceArtifactIndex,
): ReadonlyMap<string, readonly RepositoryDiagnostic[]> {
  const epics: DiscoveredArtifact<EpicModel>[] = [];
  const logs: DiscoveredArtifact<EpicLogModel>[] = [];
  for (const source of sourceIndex.values()) {
    if (source.epic) epics.push(source.epic);
    if (source.log) logs.push(source.log);
  }
  return groupByPath(validateEpicLogs({ epics, logs }));
}

function touchesEpicOrLog(paths: readonly string[]): boolean {
  return paths.some(
    (path) =>
      path.endsWith(".log") ||
      (path.endsWith(".task") && workflowTaskFileKind(path) !== "phase-tasks"),
  );
}

function referenceTargetEntriesForPath(
  sourceIndex: SourceArtifactIndex,
  path: string,
): ReferenceTargetEntry[] {
  const result: ReferenceTargetEntry[] = [];
  const source = sourceIndex.get(path);
  const plan = source?.plan;
  if (plan) {
    result.push({
      kind: "plan",
      key: plan.model.id,
      path,
      objectIds: new Set(
        [
          ...plan.model.outcomes,
          ...plan.model.decisions,
          ...plan.model.constraints,
          ...plan.model.questions,
          ...plan.model.verification,
        ].map(({ id }) => id),
      ),
    });
  }
  const phase = source?.phase;
  if (phase) {
    for (const task of phase.model.tasks) {
      result.push({
        kind: "task",
        key: `${phase.model.epicId}\u0000${task.id}`,
        path,
      });
    }
  }
  return result;
}

function insertReferenceOwner(
  ownersByKey: MutableWorkspaceDeltaMap<
    string,
    readonly ReferenceTargetEntry[]
  >,
  entry: ReferenceTargetEntry,
): void {
  const owners = [...(ownersByKey.get(entry.key) ?? []), entry].sort(
    (left, right) => compareRepositoryText(left.path, right.path),
  );
  ownersByKey.set(entry.key, owners);
}

function initialReferenceTargetState(
  discovery: RepositoryDiscovery,
  sourceIndex: SourceArtifactIndex,
): ReferenceTargetState {
  const bySource = new Map<string, ReferenceTargetEntry[]>();
  const plansById = new Map<string, ReferenceTargetEntry[]>();
  const tasksById = new Map<string, ReferenceTargetEntry[]>();
  for (const path of sourceIndex.keys()) {
    const entries = referenceTargetEntriesForPath(sourceIndex, path);
    if (entries.length) bySource.set(path, entries);
    for (const entry of entries) {
      insertReferenceOwner(
        entry.kind === "plan" ? plansById : tasksById,
        entry,
      );
    }
  }
  return {
    bySource,
    plansById,
    tasksById,
    index: buildRepositoryReferenceTargetIndex(discovery),
  };
}

function updateReferenceTargetState(
  previous: ReferenceTargetState,
  sourceIndex: SourceArtifactIndex,
  changedPaths: readonly string[],
): ReferenceTargetState {
  const bySource = new WorkspaceDeltaMap(previous.bySource);
  const plansById = new WorkspaceDeltaMap(previous.plansById);
  const taskOwnersById = new WorkspaceDeltaMap(previous.tasksById);
  const planKeys = new Set<string>();
  const taskKeys = new Set<string>();

  for (const path of changedPaths) {
    for (const entry of bySource.get(path) ?? []) {
      const groups = entry.kind === "plan" ? plansById : taskOwnersById;
      const owners = (groups.get(entry.key) ?? []).filter(
        (owner) => owner.path !== path,
      );
      if (owners.length) groups.set(entry.key, owners);
      else groups.delete(entry.key);
      (entry.kind === "plan" ? planKeys : taskKeys).add(entry.key);
    }
    bySource.delete(path);
  }

  for (const path of changedPaths) {
    const entries = referenceTargetEntriesForPath(sourceIndex, path);
    if (entries.length) bySource.set(path, entries);
    for (const entry of entries) {
      insertReferenceOwner(
        entry.kind === "plan" ? plansById : taskOwnersById,
        entry,
      );
      (entry.kind === "plan" ? planKeys : taskKeys).add(entry.key);
    }
  }

  const planObjectIdsById = new WorkspaceDeltaMap(
    previous.index.planObjectIdsById,
  );
  for (const key of planKeys) {
    const owner = plansById.get(key)?.[0];
    if (owner?.kind === "plan") planObjectIdsById.set(key, owner.objectIds);
    else planObjectIdsById.delete(key);
  }

  const tasksById = new WorkspaceDeltaSet(previous.index.tasksById);
  const taskPathsById = new WorkspaceDeltaMap(previous.index.taskPathsById);
  for (const key of taskKeys) {
    const owner = taskOwnersById.get(key)?.[0];
    if (owner) {
      tasksById.add(key);
      taskPathsById.set(key, owner.path);
    } else {
      tasksById.delete(key);
      taskPathsById.delete(key);
    }
  }

  return {
    bySource,
    plansById,
    tasksById: taskOwnersById,
    index: { planObjectIdsById, tasksById, taskPathsById },
  };
}

function groupByPath(
  diagnostics: readonly RepositoryDiagnostic[],
): Map<string, RepositoryDiagnostic[]> {
  const result = new Map<string, RepositoryDiagnostic[]>();
  for (const diagnostic of diagnostics) {
    const group = result.get(diagnostic.filePath) ?? [];
    group.push(diagnostic);
    result.set(diagnostic.filePath, group);
  }
  return result;
}

function artifactDiagnosticsForPath(
  sourceIndex: SourceArtifactIndex,
  path: string,
): readonly RepositoryDiagnostic[] {
  const source = sourceIndex.get(path);
  return [
    ...(source?.plan?.diagnostics ?? []),
    ...(source?.epic?.diagnostics ?? []),
    ...(source?.log?.diagnostics ?? []),
    ...(source?.phase?.diagnostics ?? []),
    ...(source?.spec?.diagnostics ?? []),
  ];
}

function identityEntriesForPath(
  sourceIndex: SourceArtifactIndex,
  path: string,
): IdentityEntry[] {
  const entries: IdentityEntry[] = [];
  const add = (
    kind: IdentityKind,
    id: string,
    line: number,
    epicId?: string,
  ): void => {
    entries.push({
      kind,
      id,
      line,
      path,
      key: `${kind}:${id}`,
      ...(epicId === undefined ? {} : { epicId }),
    });
  };
  const source = sourceIndex.get(path);
  const plan = source?.plan?.model;
  if (plan) add("plan", plan.id, plan.line);
  const spec = source?.spec?.model;
  if (spec?.name) {
    const headerLine =
      spec.roots.find(({ content }) => /^spec\s+/.test(content.trim()))?.line ??
      1;
    add("spec", spec.name, headerLine);
  }
  const epic = source?.epic?.model;
  if (epic) add("epic", epic.id, epic.line);
  const phase = source?.phase?.model;
  if (phase) {
    add("phase", `${phase.epicId}.${phase.id}`, phase.line, phase.epicId);
    for (const task of phase.tasks)
      add("task", `${phase.epicId}.${task.id}`, task.line, phase.epicId);
  }
  return entries;
}

function addDiagnostic(
  diagnosticsByPath: MutableWorkspaceDeltaMap<
    string,
    readonly RepositoryDiagnostic[]
  >,
  diagnostic: RepositoryDiagnostic,
): void {
  const diagnostics = [
    ...(diagnosticsByPath.get(diagnostic.filePath) ?? []),
    diagnostic,
  ];
  diagnosticsByPath.set(diagnostic.filePath, diagnostics);
}

function identityDiagnosticsForEntries(
  entries: readonly IdentityEntry[],
): readonly RepositoryDiagnostic[] {
  const ordered = entries
    .filter(
      ({ kind, id }) => kind === "phase" || kind === "task" || Boolean(id),
    )
    .sort(
      (left, right) =>
        compareRepositoryText(left.path, right.path) || left.line - right.line,
    );
  if (ordered.length < 2) return [];
  const firstPath = ordered[0]!.path;
  return ordered.slice(1).map((entry): RepositoryDiagnostic => {
    if (entry.kind === "phase") {
      return {
        code: "DUPLICATE_PHASE_ID",
        filePath: entry.path,
        line: entry.line,
        message: `Phase ${entry.id} is already declared in ${firstPath}.`,
      };
    }
    if (entry.kind === "task") {
      return {
        code: "DUPLICATE_TASK_ID",
        filePath: entry.path,
        line: entry.line,
        message: `Task ${entry.id.replace(".", ".")} is already declared in ${firstPath}.`,
      };
    }
    const labels: Record<"plan" | "spec" | "epic", string> = {
      plan: "Plan ID",
      spec: "Spec ID",
      epic: "Epic ID",
    };
    const codes: Record<"plan" | "spec" | "epic", string> = {
      plan: "DUPLICATE_PLAN_ID",
      spec: "DUPLICATE_SPEC_ID",
      epic: "DUPLICATE_EPIC_ID",
    };
    return {
      code: codes[entry.kind],
      filePath: entry.path,
      line: entry.line,
      message: `${labels[entry.kind]} ${entry.id} is already declared in ${firstPath}.`,
    };
  });
}

function initialIdentityState(
  discovery: RepositoryDiscovery,
  sourceIndex: SourceArtifactIndex,
): IdentityState {
  const bySource = new Map<string, readonly IdentityEntry[]>();
  const byKey = new Map<string, IdentityEntry[]>();
  const phasePathsByEpic = new Map<string, Set<string>>();
  for (const path of sourceIndex.keys()) {
    const entries = identityEntriesForPath(sourceIndex, path);
    if (entries.length) bySource.set(path, entries);
    for (const entry of entries) {
      const group = byKey.get(entry.key) ?? [];
      group.push(entry);
      byKey.set(entry.key, group);
      if (entry.kind === "phase") {
        const paths = phasePathsByEpic.get(entry.epicId!) ?? new Set<string>();
        paths.add(path);
        phasePathsByEpic.set(entry.epicId!, paths);
      }
    }
  }
  const diagnosticsByPath = groupByPath(
    validateRepositoryIdentities(discovery),
  );
  return { bySource, byKey, phasePathsByEpic, diagnosticsByPath };
}

function updateIdentityState(
  previous: IdentityState,
  sourceIndex: SourceArtifactIndex,
  changedPaths: readonly string[],
): {
  readonly state: IdentityState;
  readonly affectedPaths: readonly string[];
} {
  const bySource = new WorkspaceDeltaMap(previous.bySource);
  const byKey = new WorkspaceDeltaMap(previous.byKey);
  const phasePathsByEpic = new WorkspaceDeltaMap(previous.phasePathsByEpic);
  const writablePhaseEpics = new Set<string>();
  const diagnosticsByPath = new WorkspaceDeltaMap(previous.diagnosticsByPath);
  const affectedKeys = new Set<string>();
  const affectedEpics = new Set<string>();
  const affectedPaths = new Set(changedPaths);
  const phasePathsForUpdate = (epicId: string): Set<string> => {
    if (!writablePhaseEpics.has(epicId) || !phasePathsByEpic.has(epicId)) {
      phasePathsByEpic.set(epicId, new Set(phasePathsByEpic.get(epicId) ?? []));
      writablePhaseEpics.add(epicId);
    }
    return phasePathsByEpic.get(epicId)!;
  };

  for (const path of changedPaths) {
    for (const entry of bySource.get(path) ?? []) {
      affectedKeys.add(entry.key);
      if (entry.kind === "epic") affectedEpics.add(entry.id);
      if (entry.kind === "phase") affectedEpics.add(entry.epicId!);
    }
  }
  for (const epicId of affectedEpics) {
    for (const path of phasePathsByEpic.get(epicId) ?? [])
      affectedPaths.add(path);
  }
  for (const path of changedPaths) {
    for (const entry of bySource.get(path) ?? []) {
      const group = (byKey.get(entry.key) ?? []).filter(
        (candidate) => candidate.path !== path,
      );
      if (group.length) byKey.set(entry.key, group);
      else byKey.delete(entry.key);
      if (entry.kind === "phase") {
        const paths = phasePathsForUpdate(entry.epicId!);
        paths.delete(path);
        if (paths.size === 0) phasePathsByEpic.delete(entry.epicId!);
      }
    }
    bySource.delete(path);
  }

  for (const path of changedPaths) {
    const entries = identityEntriesForPath(sourceIndex, path);
    if (!entries.length) continue;
    bySource.set(path, entries);
    for (const entry of entries) {
      affectedKeys.add(entry.key);
      if (entry.kind === "epic") affectedEpics.add(entry.id);
      if (entry.kind === "phase") {
        affectedEpics.add(entry.epicId!);
        phasePathsForUpdate(entry.epicId!).add(path);
      }
      const group = [...(byKey.get(entry.key) ?? []), entry];
      byKey.set(entry.key, group);
    }
  }

  for (const key of affectedKeys) {
    for (const entry of previous.byKey.get(key) ?? [])
      affectedPaths.add(entry.path);
    for (const entry of byKey.get(key) ?? []) affectedPaths.add(entry.path);
  }
  for (const epicId of affectedEpics) {
    for (const path of phasePathsByEpic.get(epicId) ?? [])
      affectedPaths.add(path);
  }
  for (const path of affectedPaths) {
    diagnosticsByPath.delete(path);
    for (const entry of bySource.get(path) ?? []) {
      for (const diagnostic of identityDiagnosticsForEntries(
        byKey.get(entry.key) ?? [],
      )) {
        if (diagnostic.filePath === path)
          addDiagnostic(diagnosticsByPath, diagnostic);
      }
      if (entry.kind === "phase" && !byKey.has(`epic:${entry.epicId}`)) {
        addDiagnostic(diagnosticsByPath, {
          code: "UNRESOLVED_EPIC",
          filePath: path,
          line: entry.line,
          message: `Phase ${entry.id.split(".").at(-1)} belongs to missing Epic ${entry.epicId}.`,
        });
      }
    }
  }

  return {
    state: { bySource, byKey, phasePathsByEpic, diagnosticsByPath },
    affectedPaths: [...affectedPaths].sort(),
  };
}

/**
 * Every source path and every task id: the scope of a whole task-cycle recomputation. Epic files
 * are included because cycle diagnostics can be attributed to them.
 */
function taskCycleScope(sourceIndex: SourceArtifactIndex): {
  readonly paths: ReadonlySet<string>;
  readonly taskIds: ReadonlySet<string>;
} {
  const taskIds = new Set<string>();
  for (const source of sourceIndex.values())
    for (const task of source.phase?.model.tasks ?? [])
      taskIds.add(`@task.${source.phase!.model.epicId}.${task.id}`);
  return { paths: new Set(sourceIndex.keys()), taskIds };
}

function flattenDiagnostics(
  ...groups: readonly ReadonlyMap<string, readonly RepositoryDiagnostic[]>[]
): RepositoryDiagnostic[] {
  return groups.flatMap((group) => [...group.values()].flat());
}

export class IncrementalWorkspaceValidator {
  private constructor(
    private readonly sourceArtifacts: SourceArtifactIndex,
    private readonly artifactDiagnosticsByPath: ReadonlyMap<
      string,
      readonly RepositoryDiagnostic[]
    >,
    private readonly identity: IdentityState,
    private readonly referencesByPath: ReadonlyMap<
      string,
      readonly RepositoryDiagnostic[]
    >,
    private readonly cyclesByPath: ReadonlyMap<
      string,
      readonly RepositoryDiagnostic[]
    >,
    private readonly referenceTargets: ReferenceTargetState,
    private readonly epicLogsByPath: ReadonlyMap<
      string,
      readonly RepositoryDiagnostic[]
    >,
  ) {}

  get diagnostics(): readonly RepositoryDiagnostic[] {
    return flattenDiagnostics(
      this.artifactDiagnosticsByPath,
      this.identity.diagnosticsByPath,
      this.referencesByPath,
      this.cyclesByPath,
      this.epicLogsByPath,
    );
  }

  diagnosticsForPaths(
    paths: readonly string[],
  ): ReadonlyMap<string, readonly RepositoryDiagnostic[]> {
    const groups = [
      this.artifactDiagnosticsByPath,
      this.identity.diagnosticsByPath,
      this.referencesByPath,
      this.cyclesByPath,
      this.epicLogsByPath,
    ];
    const result = new Map<string, readonly RepositoryDiagnostic[]>();
    for (const path of paths) {
      result.set(
        path,
        groups.flatMap((group) => [...(group.get(path) ?? [])]),
      );
    }
    return result;
  }

  static open(discovery: RepositoryDiscovery): IncrementalWorkspaceValidator {
    const sourceArtifacts = buildSourceArtifactIndex(discovery);
    const paths = new Set(sourceArtifacts.keys());
    const artifacts = new Map(
      [...paths].flatMap((path) => {
        const diagnostics = artifactDiagnosticsForPath(sourceArtifacts, path);
        return diagnostics.length ? [[path, diagnostics] as const] : [];
      }),
    );
    const referenceTargets = initialReferenceTargetState(
      discovery,
      sourceArtifacts,
    );
    const references = groupByPath(
      validateRepositoryReferencesForPaths(
        discovery,
        paths,
        referenceTargets.index,
      ),
    );
    const tasks = new Set(
      discovery.phases.flatMap(({ model }) =>
        model.tasks.map((task) => `@task.${model.epicId}.${task.id}`),
      ),
    );
    const cycles = groupByPath(
      validateRepositoryCyclesForTasks(discovery, tasks),
    );
    return new IncrementalWorkspaceValidator(
      sourceArtifacts,
      artifacts,
      initialIdentityState(discovery, sourceArtifacts),
      references,
      cycles,
      referenceTargets,
      epicLogDiagnostics(sourceArtifacts),
    );
  }

  update(
    changedPaths: readonly string[],
    impact: WorkspaceValidationImpact,
    changedArtifacts: RepositoryDiscovery,
  ): WorkspaceValidationUpdate {
    const sourceArtifacts = updateSourceArtifactIndex(
      this.sourceArtifacts,
      changedArtifacts,
      changedPaths,
    );
    const identity = updateIdentityState(
      this.identity,
      sourceArtifacts,
      changedPaths,
    );
    const artifactDiagnosticsByPath = new WorkspaceDeltaMap(
      this.artifactDiagnosticsByPath,
    );
    for (const path of changedPaths) {
      artifactDiagnosticsByPath.delete(path);
      const diagnostics = artifactDiagnosticsForPath(sourceArtifacts, path);
      if (diagnostics.length) artifactDiagnosticsByPath.set(path, diagnostics);
    }
    const referencesByPath = new WorkspaceDeltaMap(this.referencesByPath);
    for (const path of impact.referencePaths) referencesByPath.delete(path);
    const referenceTargets = updateReferenceTargetState(
      this.referenceTargets,
      sourceArtifacts,
      changedPaths,
    );
    const references = groupByPath(
      validateRepositoryReferencesForPaths(
        discoveryForSources(sourceArtifacts, impact.referencePaths),
        impact.referencePaths,
        referenceTargets.index,
      ),
    );
    for (const [path, diagnostics] of references)
      referencesByPath.set(path, diagnostics);

    // Task cycles are recomputed whole. A cycle can run through an Epic-level blocker that the graph
    // impact does not see, and a whole pass over every task costs far less than the impact analysis
    // it would replace, so the incremental result cannot drift from a full check here.
    const cycleScope = taskCycleScope(sourceArtifacts);
    const cyclesByPath = new WorkspaceDeltaMap(
      new Map<string, readonly RepositoryDiagnostic[]>(),
    );
    const cycles = groupByPath(
      validateRepositoryCyclesForTasks(
        discoveryForSources(sourceArtifacts, cycleScope.paths),
        cycleScope.taskIds,
      ),
    );
    for (const [path, diagnostics] of cycles)
      cyclesByPath.set(path, diagnostics);

    const validator = new IncrementalWorkspaceValidator(
      sourceArtifacts,
      artifactDiagnosticsByPath,
      identity.state,
      referencesByPath,
      cyclesByPath,
      referenceTargets,
      touchesEpicOrLog(changedPaths)
        ? epicLogDiagnostics(sourceArtifacts)
        : this.epicLogsByPath,
    );
    const deltaMetrics = workspaceDeltaMetrics([
      sourceArtifacts,
      identity.state.bySource,
      identity.state.byKey,
      identity.state.phasePathsByEpic,
      identity.state.diagnosticsByPath,
      referenceTargets.bySource,
      referenceTargets.plansById,
      referenceTargets.tasksById,
      referenceTargets.index.planObjectIdsById,
      referenceTargets.index.tasksById,
      referenceTargets.index.taskPathsById,
      artifactDiagnosticsByPath,
      referencesByPath,
      cyclesByPath,
    ]);
    return {
      validator,
      identityPaths: identity.affectedPaths,
      indexMapCompactions: deltaMetrics.compactions,
      indexMapCompactionEntries: deltaMetrics.entries,
    };
  }
}
