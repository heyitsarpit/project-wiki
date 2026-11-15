import { watch, type FSWatcher } from "node:fs";
import { lstat, readFile, readdir, stat } from "node:fs/promises";
import { extname, relative, resolve, sep } from "node:path";

import { RECORDS_DIR, isRecordSourcePath } from "./records-dir.js";
import {
  checkRepositoryWithSourceSnapshot,
  freezeCheckedRepositoryValue,
  readCheckedRepositoryLinks,
  updateRepositoryWithSourceSnapshot,
  type CheckedRepositorySnapshot,
  type RepositoryArtifactCodecObserver,
  type RepositoryCheckResult,
} from "./checked-repository.js";
import {
  createLinkTargetCache,
  noteObservedSignature,
  type LinkTargetCache,
} from "./workflow-link-targets.js";
import {
  captureRepositorySourceSnapshot,
  isPrunedDirectory,
  listRepositoryFiles,
  overlayRepositorySourceSnapshot,
  removeRepositorySourceSnapshot,
  type RepositoryDiscovery,
  type RepositorySourceSnapshot,
} from "./repository-discovery.js";
import { parseReference } from "./spec-references.js";
import type { RepositoryDiagnostic } from "./repository-discovery.js";
import { IncrementalWorkspaceValidator } from "./workflow-workspace-validation.js";
import type {
  WorkflowPlanReference,
  WorkflowTaskReference,
} from "./workflow-artifacts.js";
import { compareRepositoryText } from "./repository-order.js";
import {
  WorkspaceDeltaMap,
  workspaceDeltaMetrics,
  type MutableWorkspaceDeltaMap,
} from "./workspace-delta-map.js";

export interface WorkflowWorkspaceReference {
  readonly sourcePath: string;
  readonly line: number;
  readonly target: string;
  readonly kind:
    | "spec"
    | "derivesFrom"
    | "satisfies"
    | "parent"
    | "blockedBy"
    | "belongsTo";
}

export interface WorkflowWorkspaceGraphNode {
  readonly id: string;
  readonly kind: "epic" | "task";
  readonly filePath: string;
}

export interface WorkflowWorkspaceGraphEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: "parent" | "blockedBy";
  readonly filePath: string;
  readonly line: number;
}

export interface WorkflowWorkspaceGraph {
  readonly nodes: readonly WorkflowWorkspaceGraphNode[];
  readonly edges: readonly WorkflowWorkspaceGraphEdge[];
}

export interface WorkflowWorkspaceChangedView {
  readonly diagnosticsByPath: ReadonlyMap<
    string,
    readonly RepositoryDiagnostic[]
  >;
  readonly referencesBySource: ReadonlyMap<
    string,
    readonly WorkflowWorkspaceReference[]
  >;
  readonly graphBySource: ReadonlyMap<string, WorkspaceGraphPart>;
}

export interface WorkflowWorkspaceSnapshot {
  readonly root: string;
  readonly version: number;
  readonly discovery: RepositoryDiscovery;
  readonly result: RepositoryCheckResult;
  readonly diagnostics: RepositoryCheckResult["diagnostics"];
  readonly references: readonly WorkflowWorkspaceReference[];
  readonly referencesBySource: ReadonlyMap<
    string,
    readonly WorkflowWorkspaceReference[]
  >;
  readonly reverseReferences: ReadonlyMap<
    string,
    readonly WorkflowWorkspaceReference[]
  >;
  readonly graph: WorkflowWorkspaceGraph;
}

export interface WorkflowWorkspaceChange {
  readonly version: number;
  readonly changedPaths: readonly string[];
  readonly createdPaths: readonly string[];
  readonly updatedPaths: readonly string[];
  readonly deletedPaths: readonly string[];
  readonly affectedPaths: readonly string[];
  readonly view: WorkflowWorkspaceChangedView;
  readonly recomputed: {
    readonly artifactPaths: readonly string[];
    readonly referencePaths: readonly string[];
    readonly identityPaths: readonly string[];
    readonly identityKeys: readonly string[];
    readonly cyclePaths: readonly string[];
    readonly cycleTaskIds: readonly string[];
    readonly indexMapCompactions: number;
    readonly indexMapCompactionEntries: number;
  };
}

export interface WorkflowWorkspaceWatcherError {
  readonly paths: readonly string[];
  readonly error: Error;
}

export interface WorkflowWorkspaceOptions {
  readonly artifactObserver?: RepositoryArtifactCodecObserver;
  readonly watchDebounceMs?: number;
  readonly watchDirectoryScanner?: (root: string) => Promise<readonly string[]>;
}

function isNodeError(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

function isMissingPathError(error: unknown): boolean {
  return isNodeError(error, "ENOENT") || isNodeError(error, "ENOTDIR");
}

async function readCandidateFile(
  root: string,
  path: string,
): Promise<string | undefined> {
  const segments = path.split("/");
  let parent = root;
  for (const segment of segments.slice(0, -1)) {
    parent = resolve(parent, segment);
    try {
      const details = await lstat(parent);
      if (details.isSymbolicLink() || !details.isDirectory()) return undefined;
    } catch (error) {
      if (isMissingPathError(error)) return undefined;
      throw error;
    }
  }

  const absolutePath = resolve(root, ...segments);
  let details;
  try {
    details = await lstat(absolutePath);
  } catch (error) {
    if (isMissingPathError(error)) return undefined;
    throw error;
  }
  if (details.isSymbolicLink()) {
    try {
      details = await stat(absolutePath);
    } catch (error) {
      if (isMissingPathError(error)) return undefined;
      throw error;
    }
  }
  if (!details.isFile()) return undefined;
  return readFile(absolutePath, "utf8");
}

function isSourceCandidate(path: string): boolean {
  return isRecordSourcePath(path);
}

/** Cheap change detector for one source candidate; undefined when it is missing or not a file. */
async function candidateSignature(
  root: string,
  path: string,
): Promise<string | undefined> {
  try {
    const details = await stat(resolve(root, ...path.split("/")));
    if (!details.isFile()) return undefined;
    return `${details.size}:${details.mtimeMs}:${details.ino}`;
  } catch (error) {
    if (isMissingPathError(error)) return undefined;
    throw error;
  }
}

function isCandidatePath(path: string): boolean {
  return (
    path.length > 0 &&
    !path.includes("\\") &&
    !path.includes("\0") &&
    !path.startsWith("/") &&
    !/^[A-Za-z]:/.test(path) &&
    path
      .split("/")
      .every(
        (segment) => segment.length > 0 && segment !== "." && segment !== "..",
      ) &&
    !isPrunedDirectory(path) &&
    isSourceCandidate(path)
  );
}

function planTarget(reference: WorkflowPlanReference): string {
  return `@plan.${reference.planId}${reference.objectId ? `.${reference.objectId}` : ""}`;
}

function taskTarget(reference: WorkflowTaskReference): string {
  return `@task.${reference.epicId}.${reference.taskId}`;
}

function addReference(
  references: WorkflowWorkspaceReference[],
  sourcePath: string,
  line: number,
  target: string,
  kind: WorkflowWorkspaceReference["kind"],
): void {
  references.push({ sourcePath, line, target, kind });
}

interface WorkspaceGraphPart {
  readonly nodes: readonly WorkflowWorkspaceGraphNode[];
  readonly edges: readonly WorkflowWorkspaceGraphEdge[];
}

type WorkspaceAdjacency = ReadonlyMap<string, Map<string, number>>;
type WorkspaceNodePaths = ReadonlyMap<string, Set<string>>;
type WorkspaceEdgePaths = ReadonlyMap<string, Map<string, number>>;
type PlanReferenceTargets = ReadonlyMap<string, Map<string, number>>;

interface WorkspaceIndexes {
  readonly indexMapCompactions: number;
  readonly indexMapCompactionEntries: number;
  readonly references?: readonly WorkflowWorkspaceReference[];
  readonly referencesBySource: ReadonlyMap<
    string,
    readonly WorkflowWorkspaceReference[]
  >;
  readonly reverseReferences: ReadonlyMap<
    string,
    readonly WorkflowWorkspaceReference[]
  >;
  readonly referenceTargetsByPlanId: PlanReferenceTargets;
  readonly graph?: WorkflowWorkspaceGraph;
  readonly graphBySource: ReadonlyMap<string, WorkspaceGraphPart>;
  readonly declarationsBySource: ReadonlyMap<string, ReadonlySet<string>>;
  readonly adjacencyByNode: WorkspaceAdjacency;
  readonly nodePathsById: WorkspaceNodePaths;
  readonly edgePathsByNode: WorkspaceEdgePaths;
}

function taskEpicId(taskId: string): string | undefined {
  const match = /^@task\.([^.]+)\./.exec(taskId);
  return match ? `@epic.${match[1]}` : undefined;
}

function adjustAdjacency(
  adjacency: MutableWorkspaceDeltaMap<string, Map<string, number>>,
  left: string,
  right: string,
  delta: 1 | -1,
): void {
  for (const [from, to] of [
    [left, right],
    [right, left],
  ] as const) {
    const neighbors = adjacency.get(from) ?? new Map<string, number>();
    const count = (neighbors.get(to) ?? 0) + delta;
    if (count > 0) neighbors.set(to, count);
    else neighbors.delete(to);
    if (neighbors.size) adjacency.set(from, neighbors);
    else adjacency.delete(from);
  }
}

function adjustEdgePath(
  edgePaths: MutableWorkspaceDeltaMap<string, Map<string, number>>,
  nodeId: string,
  path: string,
  delta: 1 | -1,
): void {
  const paths = edgePaths.get(nodeId) ?? new Map<string, number>();
  const count = (paths.get(path) ?? 0) + delta;
  if (count > 0) paths.set(path, count);
  else paths.delete(path);
  if (paths.size) edgePaths.set(nodeId, paths);
  else edgePaths.delete(nodeId);
}

/** Project the existing typed Spec links without rebinding cross-file targets. */
export function collectSpecReferences(
  discovery: RepositoryDiscovery,
): WorkflowWorkspaceReference[] {
  const references: WorkflowWorkspaceReference[] = [];
  for (const artifact of discovery.specs) {
    for (const reference of artifact.model.references) {
      const target = parseReference(reference.target, {
        artifactKind: "spec",
        artifactId: artifact.model.name,
      });
      if (!target) continue;
      addReference(
        references,
        artifact.path,
        reference.line,
        `@spec.${target.artifactId}.${target.objectId}`,
        "spec",
      );
    }
    const derivesFromLine = artifact.model.roots.find((root) =>
      /^derives_from\s/.test(root.content.trim()),
    )?.line;
    if (derivesFromLine !== undefined) {
      for (const target of artifact.model.header.derivesFrom) {
        addReference(
          references,
          artifact.path,
          derivesFromLine,
          target,
          "derivesFrom",
        );
      }
    }
  }
  return references.sort(compareWorkspaceReferences);
}

function compareWorkspaceReferences(
  left: WorkflowWorkspaceReference,
  right: WorkflowWorkspaceReference,
): number {
  return (
    compareRepositoryText(left.sourcePath, right.sourcePath) ||
    left.line - right.line ||
    compareRepositoryText(left.target, right.target) ||
    compareRepositoryText(left.kind, right.kind)
  );
}

function deriveWorkspaceIndexes(
  discovery: RepositoryDiscovery,
): WorkspaceIndexes {
  const references: WorkflowWorkspaceReference[] = [];
  const nodesBySource = new Map<string, WorkflowWorkspaceGraphNode[]>();
  const edges: WorkflowWorkspaceGraphEdge[] = [];
  const declarationsBySource = new Map<string, Set<string>>();
  const declare = (path: string, target: string): void => {
    const targets = declarationsBySource.get(path) ?? new Set<string>();
    targets.add(target);
    declarationsBySource.set(path, targets);
  };
  const addNode = (node: WorkflowWorkspaceGraphNode): void => {
    const sourceNodes = nodesBySource.get(node.filePath) ?? [];
    sourceNodes.push(node);
    nodesBySource.set(node.filePath, sourceNodes);
  };

  for (const artifact of discovery.plans) {
    declare(artifact.path, `@plan.${artifact.model.id}`);
    for (const object of [
      ...artifact.model.outcomes,
      ...artifact.model.decisions,
      ...artifact.model.constraints,
      ...artifact.model.questions,
      ...artifact.model.verification,
    ]) {
      declare(artifact.path, `@plan.${artifact.model.id}.${object.id}`);
    }
  }

  for (const artifact of discovery.epics) {
    const epicId = `@epic.${artifact.model.id}`;
    declare(artifact.path, epicId);
    addNode({ id: epicId, kind: "epic", filePath: artifact.path });
    for (const reference of artifact.model.derivesFrom) {
      addReference(
        references,
        artifact.path,
        reference.line,
        planTarget(reference),
        "derivesFrom",
      );
    }
    for (const reference of artifact.model.blockedBy) {
      const target = taskTarget(reference);
      addReference(
        references,
        artifact.path,
        reference.line,
        target,
        "blockedBy",
      );
      edges.push({
        from: epicId,
        to: target,
        kind: "blockedBy",
        filePath: artifact.path,
        line: reference.line,
      });
    }
  }

  for (const artifact of discovery.phases) {
    addReference(
      references,
      artifact.path,
      artifact.model.line,
      `@epic.${artifact.model.epicId}`,
      "belongsTo",
    );
    for (const task of artifact.model.tasks) {
      const taskId = `@task.${artifact.model.epicId}.${task.id}`;
      declare(artifact.path, taskId);
      addNode({ id: taskId, kind: "task", filePath: artifact.path });
      for (const reference of task.derivesFrom) {
        addReference(
          references,
          artifact.path,
          reference.line,
          planTarget(reference),
          "derivesFrom",
        );
      }
      for (const reference of task.satisfies) {
        addReference(
          references,
          artifact.path,
          reference.line,
          planTarget(reference),
          "satisfies",
        );
      }
      for (const reference of task.parent) {
        const target = taskTarget(reference);
        addReference(
          references,
          artifact.path,
          reference.line,
          target,
          "parent",
        );
        edges.push({
          from: taskId,
          to: target,
          kind: "parent",
          filePath: artifact.path,
          line: reference.line,
        });
      }
      for (const reference of task.blockedBy) {
        const target = taskTarget(reference);
        addReference(
          references,
          artifact.path,
          reference.line,
          target,
          "blockedBy",
        );
        edges.push({
          from: taskId,
          to: target,
          kind: "blockedBy",
          filePath: artifact.path,
          line: reference.line,
        });
      }
    }
  }

  for (const artifact of discovery.specs) {
    declare(artifact.path, `@spec.${artifact.model.name}`);
    for (const declaration of artifact.model.declarations) {
      const target = `@spec.${artifact.model.name}.${declaration.id}`;
      declare(artifact.path, target);
    }
  }
  references.push(...collectSpecReferences(discovery));

  references.sort(compareWorkspaceReferences);
  const referencesBySource = new Map<string, WorkflowWorkspaceReference[]>();
  const reverseReferences = new Map<string, WorkflowWorkspaceReference[]>();
  const referenceTargetsByPlanId = new Map<string, Map<string, number>>();
  for (const reference of references) {
    const sourceReferences = referencesBySource.get(reference.sourcePath) ?? [];
    sourceReferences.push(reference);
    referencesBySource.set(reference.sourcePath, sourceReferences);
    const reverse = reverseReferences.get(reference.target) ?? [];
    reverse.push(reference);
    reverseReferences.set(reference.target, reverse);
    if (reference.target.startsWith("@plan.")) {
      const planId = reference.target.split(".")[1]!;
      const targets = referenceTargetsByPlanId.get(planId) ?? new Map();
      targets.set(reference.target, (targets.get(reference.target) ?? 0) + 1);
      referenceTargetsByPlanId.set(planId, targets);
    }
  }

  const graphBySource = new Map<
    string,
    { nodes: WorkflowWorkspaceGraphNode[]; edges: WorkflowWorkspaceGraphEdge[] }
  >();
  for (const [path, sourceNodes] of nodesBySource) {
    const part = graphBySource.get(path) ?? { nodes: [], edges: [] };
    part.nodes.push(...sourceNodes);
    graphBySource.set(path, part);
  }
  for (const edge of edges) {
    const part = graphBySource.get(edge.filePath) ?? { nodes: [], edges: [] };
    part.edges.push(edge);
    graphBySource.set(edge.filePath, part);
  }

  const adjacencyByNode = new Map<string, Map<string, number>>();
  const nodePathsById = new Map<string, Set<string>>();
  const edgePathsByNode = new Map<string, Map<string, number>>();
  for (const [path, part] of graphBySource) {
    for (const node of part.nodes) {
      const paths = nodePathsById.get(node.id) ?? new Set<string>();
      paths.add(path);
      nodePathsById.set(node.id, paths);
      if (node.kind === "task") {
        const epicId = taskEpicId(node.id);
        if (epicId) adjustAdjacency(adjacencyByNode, node.id, epicId, 1);
      }
    }
    for (const edge of part.edges) {
      adjustAdjacency(adjacencyByNode, edge.from, edge.to, 1);
      adjustEdgePath(edgePathsByNode, edge.from, path, 1);
      adjustEdgePath(edgePathsByNode, edge.to, path, 1);
    }
  }

  return {
    indexMapCompactions: 0,
    indexMapCompactionEntries: 0,
    references,
    referencesBySource,
    reverseReferences,
    referenceTargetsByPlanId,
    graph: { nodes: [...nodesBySource.values()].flat(), edges },
    graphBySource,
    declarationsBySource,
    adjacencyByNode,
    nodePathsById,
    edgePathsByNode,
  };
}

function updateWorkspaceIndexes(
  previous: WorkspaceIndexes,
  changedDiscovery: RepositoryDiscovery,
  changedPaths: readonly string[],
): WorkspaceIndexes {
  if (changedPaths.length === 0) return previous;
  const updated = deriveWorkspaceIndexes(changedDiscovery);
  const referencesBySource = new WorkspaceDeltaMap(previous.referencesBySource);
  const reverseReferences = new WorkspaceDeltaMap(previous.reverseReferences);
  const referenceTargetsByPlanId = new WorkspaceDeltaMap(
    previous.referenceTargetsByPlanId,
  );
  const writablePlanTargetIds = new Set<string>();
  const graphBySource = new WorkspaceDeltaMap(previous.graphBySource);
  const declarationsBySource = new WorkspaceDeltaMap(
    previous.declarationsBySource,
  );
  const adjacencyByNode = new WorkspaceDeltaMap(previous.adjacencyByNode);
  const writableAdjacency = new Set<string>();
  const nodePathsById = new WorkspaceDeltaMap(previous.nodePathsById);
  const writableNodePaths = new Set<string>();
  const edgePathsByNode = new WorkspaceDeltaMap(previous.edgePathsByNode);
  const writableEdgePaths = new Set<string>();
  const topLevelDeltaMaps = [
    referencesBySource,
    reverseReferences,
    referenceTargetsByPlanId,
    graphBySource,
    declarationsBySource,
    adjacencyByNode,
    nodePathsById,
    edgePathsByNode,
  ];
  const compactionMetrics = workspaceDeltaMetrics(topLevelDeltaMaps);
  const adjustWritableAdjacency = (
    left: string,
    right: string,
    delta: 1 | -1,
  ): void => {
    for (const nodeId of [left, right]) {
      if (writableAdjacency.has(nodeId)) continue;
      adjacencyByNode.set(nodeId, new Map(adjacencyByNode.get(nodeId) ?? []));
      writableAdjacency.add(nodeId);
    }
    adjustAdjacency(adjacencyByNode, left, right, delta);
  };
  const adjustWritableNodePath = (
    nodeId: string,
    path: string,
    present: boolean,
  ): void => {
    if (!writableNodePaths.has(nodeId) || !nodePathsById.has(nodeId)) {
      nodePathsById.set(nodeId, new Set(nodePathsById.get(nodeId) ?? []));
      writableNodePaths.add(nodeId);
    }
    const paths = nodePathsById.get(nodeId)!;
    if (present) paths.add(path);
    else paths.delete(path);
    if (paths.size === 0) nodePathsById.delete(nodeId);
  };
  const adjustWritableEdgePath = (
    nodeId: string,
    path: string,
    delta: 1 | -1,
  ): void => {
    if (!writableEdgePaths.has(nodeId)) {
      edgePathsByNode.set(nodeId, new Map(edgePathsByNode.get(nodeId) ?? []));
      writableEdgePaths.add(nodeId);
    }
    adjustEdgePath(edgePathsByNode, nodeId, path, delta);
  };

  const updateGraphPart = (
    path: string,
    part: WorkspaceGraphPart | undefined,
    delta: 1 | -1,
  ): void => {
    for (const node of part?.nodes ?? []) {
      adjustWritableNodePath(node.id, path, delta === 1);
      if (node.kind === "task") {
        const epicId = taskEpicId(node.id);
        if (epicId) adjustWritableAdjacency(node.id, epicId, delta);
      }
    }
    for (const edge of part?.edges ?? []) {
      adjustWritableAdjacency(edge.from, edge.to, delta);
      adjustWritableEdgePath(edge.from, path, delta);
      adjustWritableEdgePath(edge.to, path, delta);
    }
  };
  const adjustReverseReference = (
    reference: WorkflowWorkspaceReference,
    delta: 1 | -1,
  ): void => {
    const target = reference.target;
    const current = reverseReferences.get(target) ?? [];
    const next = (
      delta === 1
        ? [...current, reference]
        : current.filter((candidate) => candidate !== reference)
    ).sort(
      (left, right) =>
        compareRepositoryText(left.sourcePath, right.sourcePath) ||
        left.line - right.line ||
        compareRepositoryText(left.target, right.target),
    );
    if (next.length) reverseReferences.set(target, next);
    else reverseReferences.delete(target);
  };
  const adjustPlanReferenceTarget = (
    reference: WorkflowWorkspaceReference,
    delta: 1 | -1,
  ): void => {
    if (!reference.target.startsWith("@plan.")) return;
    const planId = reference.target.split(".")[1]!;
    if (
      !writablePlanTargetIds.has(planId) ||
      !referenceTargetsByPlanId.has(planId)
    ) {
      referenceTargetsByPlanId.set(
        planId,
        new Map(referenceTargetsByPlanId.get(planId) ?? []),
      );
      writablePlanTargetIds.add(planId);
    }
    const targets = referenceTargetsByPlanId.get(planId)!;
    const count = (targets.get(reference.target) ?? 0) + delta;
    if (count > 0) targets.set(reference.target, count);
    else targets.delete(reference.target);
    if (targets.size === 0) referenceTargetsByPlanId.delete(planId);
  };

  for (const path of changedPaths) {
    for (const reference of referencesBySource.get(path) ?? []) {
      adjustReverseReference(reference, -1);
      adjustPlanReferenceTarget(reference, -1);
    }
    referencesBySource.delete(path);
    const previousPart = graphBySource.get(path);
    updateGraphPart(path, previousPart, -1);
    graphBySource.delete(path);
    declarationsBySource.delete(path);
  }
  for (const [path, references] of updated.referencesBySource) {
    referencesBySource.set(path, references);
    for (const reference of references) {
      adjustReverseReference(reference, 1);
      adjustPlanReferenceTarget(reference, 1);
    }
  }
  for (const [path, part] of updated.graphBySource) {
    graphBySource.set(path, part);
    updateGraphPart(path, part, 1);
  }
  for (const [path, declarations] of updated.declarationsBySource)
    declarationsBySource.set(path, declarations);

  return {
    indexMapCompactions:
      previous.indexMapCompactions + compactionMetrics.compactions,
    indexMapCompactionEntries:
      previous.indexMapCompactionEntries + compactionMetrics.entries,
    referencesBySource,
    reverseReferences,
    referenceTargetsByPlanId,
    graphBySource,
    declarationsBySource,
    adjacencyByNode,
    nodePathsById,
    edgePathsByNode,
  };
}

interface WorkspaceImpact {
  readonly paths: readonly string[];
  readonly referencePaths: ReadonlySet<string>;
  readonly identityKeys: ReadonlySet<string>;
  readonly cyclePaths: ReadonlySet<string>;
  readonly cycleTaskIds: ReadonlySet<string>;
}

function symmetricDifference<T>(
  left: ReadonlySet<T>,
  right: ReadonlySet<T>,
): Set<T> {
  return new Set([
    ...[...left].filter((value) => !right.has(value)),
    ...[...right].filter((value) => !left.has(value)),
  ]);
}

function workspaceImpact(
  changedPaths: readonly string[],
  previous: WorkspaceIndexes,
  next: WorkspaceIndexes,
): WorkspaceImpact {
  const affected = new Set(changedPaths);
  const impactedTargets = new Set<string>();
  for (const path of changedPaths) {
    for (const target of symmetricDifference(
      new Set(previous.declarationsBySource.get(path) ?? []),
      new Set(next.declarationsBySource.get(path) ?? []),
    ))
      impactedTargets.add(target);
    const previousReferences = new Set(
      (previous.referencesBySource.get(path) ?? []).map(
        (reference) =>
          `${reference.kind}\u0000${reference.line}\u0000${reference.target}`,
      ),
    );
    const nextReferences = new Set(
      (next.referencesBySource.get(path) ?? []).map(
        (reference) =>
          `${reference.kind}\u0000${reference.line}\u0000${reference.target}`,
      ),
    );
    const changedReferences = symmetricDifference(
      previousReferences,
      nextReferences,
    );
    for (const signature of changedReferences)
      impactedTargets.add(signature.split("\u0000")[2]!);
  }
  for (const target of impactedTargets) {
    const targets = [target];
    if (target.startsWith("@plan.") && target.split(".").length === 2) {
      const planId = target.split(".")[1]!;
      for (const existing of previous.referenceTargetsByPlanId
        .get(planId)
        ?.keys() ?? [])
        targets.push(existing);
      for (const existing of next.referenceTargetsByPlanId
        .get(planId)
        ?.keys() ?? [])
        targets.push(existing);
    }
    for (const resolvedTarget of targets) {
      for (const reference of previous.reverseReferences.get(resolvedTarget) ??
        [])
        affected.add(reference.sourcePath);
      for (const reference of next.reverseReferences.get(resolvedTarget) ?? [])
        affected.add(reference.sourcePath);
    }
  }

  const cycleSeeds = new Set<string>();
  const cyclePaths = new Set<string>();
  const graphChangedPaths = new Set<string>();
  for (const path of changedPaths) {
    const before = previous.graphBySource.get(path);
    const after = next.graphBySource.get(path);
    if (JSON.stringify(before ?? null) === JSON.stringify(after ?? null))
      continue;
    graphChangedPaths.add(path);
    for (const node of before?.nodes ?? []) cycleSeeds.add(node.id);
    for (const node of after?.nodes ?? []) cycleSeeds.add(node.id);
  }
  for (const target of impactedTargets) {
    if (target.startsWith("@task.") || target.startsWith("@epic."))
      cycleSeeds.add(target);
  }

  if (graphChangedPaths.size > 0 && cycleSeeds.size > 0) {
    const connected = new Set(cycleSeeds);
    const queue = [...cycleSeeds];
    for (;;) {
      while (queue.length) {
        const nodeId = queue.pop()!;
        for (const indexes of [previous, next]) {
          for (const neighbor of indexes.adjacencyByNode.get(nodeId)?.keys() ??
            []) {
            if (connected.has(neighbor)) continue;
            connected.add(neighbor);
            queue.push(neighbor);
          }
        }
      }
      cyclePaths.clear();
      for (const nodeId of connected) {
        for (const indexes of [previous, next]) {
          for (const path of indexes.nodePathsById.get(nodeId) ?? [])
            cyclePaths.add(path);
          for (const path of indexes.edgePathsByNode.get(nodeId)?.keys() ?? [])
            cyclePaths.add(path);
        }
      }
      let addedFileTask = false;
      for (const indexes of [previous, next]) {
        for (const path of cyclePaths) {
          for (const node of indexes.graphBySource.get(path)?.nodes ?? []) {
            if (node.kind !== "task" || connected.has(node.id)) continue;
            connected.add(node.id);
            cycleSeeds.add(node.id);
            queue.push(node.id);
            addedFileTask = true;
          }
        }
      }
      if (!addedFileTask) break;
    }
    for (const path of cyclePaths) affected.add(path);
  }

  return {
    paths: [...affected].sort(),
    referencePaths: affected,
    identityKeys: impactedTargets,
    cyclePaths,
    cycleTaskIds: new Set(
      [...cycleSeeds].filter((target) => target.startsWith("@task.")),
    ),
  };
}

function immutableSnapshot(
  root: string,
  version: number,
  checked: CheckedRepositorySnapshot,
  indexes: WorkspaceIndexes,
  result: RepositoryCheckResult,
): WorkflowWorkspaceSnapshot {
  const compareReferences = (
    left: WorkflowWorkspaceReference,
    right: WorkflowWorkspaceReference,
  ) =>
    compareRepositoryText(left.sourcePath, right.sourcePath) ||
    left.line - right.line ||
    compareRepositoryText(left.target, right.target) ||
    compareRepositoryText(left.kind, right.kind);
  const referencesBySource = new Map(
    [...indexes.referencesBySource]
      .sort(([left], [right]) => compareRepositoryText(left, right))
      .map(([path, references]) => [
        path,
        references
          .map((reference) => ({ ...reference }))
          .sort(compareReferences),
      ]),
  );
  const reverseReferences = new Map(
    [...indexes.reverseReferences]
      .sort(([left], [right]) => compareRepositoryText(left, right))
      .map(([target, references]) => [
        target,
        references
          .map((reference) => ({ ...reference }))
          .sort(compareReferences),
      ]),
  );
  const references = [...referencesBySource.values()]
    .flat()
    .sort(compareReferences);
  const nodes = [...indexes.graphBySource]
    .flatMap(([, part]) => part.nodes.map((node) => ({ ...node })))
    .sort(
      (left, right) =>
        compareRepositoryText(left.filePath, right.filePath) ||
        compareRepositoryText(left.id, right.id) ||
        compareRepositoryText(left.kind, right.kind),
    );
  const edges = [...indexes.graphBySource]
    .flatMap(([, part]) => part.edges.map((edge) => ({ ...edge })))
    .sort(
      (left, right) =>
        compareRepositoryText(left.filePath, right.filePath) ||
        left.line - right.line ||
        compareRepositoryText(left.from, right.from) ||
        compareRepositoryText(left.to, right.to) ||
        compareRepositoryText(left.kind, right.kind),
    );
  return freezeCheckedRepositoryValue({
    root,
    version,
    discovery: checked.discovery,
    result,
    diagnostics: result.diagnostics,
    references: [...references],
    referencesBySource,
    reverseReferences,
    graph: { nodes, edges },
  });
}

function immutableChangedView(
  diagnosticsByPath: ReadonlyMap<string, readonly RepositoryDiagnostic[]>,
  referencesBySource: ReadonlyMap<
    string,
    readonly WorkflowWorkspaceReference[]
  >,
  graphBySource: ReadonlyMap<string, WorkspaceGraphPart>,
): WorkflowWorkspaceChangedView {
  return freezeCheckedRepositoryValue({
    diagnosticsByPath: new Map(
      [...diagnosticsByPath].map(([path, diagnostics]) => [
        path,
        diagnostics.map((diagnostic) => ({ ...diagnostic })),
      ]),
    ),
    referencesBySource: new Map(
      [...referencesBySource].map(([path, references]) => [
        path,
        references.map((reference) => ({ ...reference })),
      ]),
    ),
    graphBySource: new Map(
      [...graphBySource].map(([path, part]) => [
        path,
        {
          nodes: part.nodes.map((node) => ({ ...node })),
          edges: part.edges.map((edge) => ({ ...edge })),
        },
      ]),
    ),
  });
}

async function repositoryDirectories(root: string): Promise<readonly string[]> {
  // The repository root is watched shallowly to notice the records folder appearing; below it
  // only the records folder is walked.
  const directories = [root];
  const recordsRoot = resolve(root, ...RECORDS_DIR.split("/"));
  async function visit(directory: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (isMissingPathError(error)) return;
      throw error;
    }
    directories.push(directory);
    for (const entry of entries) {
      if (entry.isDirectory()) await visit(resolve(directory, entry.name));
    }
  }
  await visit(recordsRoot);
  return directories;
}

export class WorkflowWorkspace {
  private sourceSnapshot!: RepositorySourceSnapshot;
  private checked!: CheckedRepositorySnapshot;
  private indexes!: WorkspaceIndexes;
  private validator!: IncrementalWorkspaceValidator;
  private currentSnapshot: WorkflowWorkspaceSnapshot | undefined;
  private revision = 0;
  private readonly listeners = new Set<
    (change: WorkflowWorkspaceChange) => void
  >();
  private readonly errorListeners = new Set<
    (event: WorkflowWorkspaceWatcherError) => void
  >();
  private readonly watchers = new Map<string, FSWatcher>();
  private readonly watcherEvents = new Map<string, "change" | "rename">();
  private watcherTimer: ReturnType<typeof setTimeout> | undefined;
  private serial: Promise<void> = Promise.resolve();
  private closed = false;
  private latestWatcherError: WorkflowWorkspaceWatcherError | undefined;
  /** Stat signature per captured source path, taken before each read; absent when the path is missing. */
  private readonly signatures = new Map<string, string>();
  /**
   * Stat signature per repository file outside the records folder that the checked result read
   * (config, code and skill files). A change to one of them is a change to the repository result.
   */
  private observedSignatures = new Map<string, string>();
  /** Reads and git answers that the repository-level passes reuse while their files are unchanged. */
  private readonly linkCache: LinkTargetCache = createLinkTargetCache();

  private constructor(
    readonly root: string,
    private readonly options: WorkflowWorkspaceOptions,
  ) {}

  static async open(
    rootDirectory: string,
    options: WorkflowWorkspaceOptions = {},
  ): Promise<WorkflowWorkspace> {
    const root = resolve(rootDirectory);
    const workspace = new WorkflowWorkspace(root, options);
    // Signatures are taken before the capture reads, so a write racing the capture is re-read later.
    for (const { path } of await listRepositoryFiles(root)) {
      if (!isSourceCandidate(path)) continue;
      const signature = await candidateSignature(root, path);
      if (signature !== undefined) workspace.signatures.set(path, signature);
    }
    workspace.sourceSnapshot = await captureRepositorySourceSnapshot(root);
    workspace.checked = await checkRepositoryWithSourceSnapshot(
      root,
      workspace.sourceSnapshot,
      options.artifactObserver,
      { linkCache: workspace.linkCache },
    );
    workspace.observedSignatures = await captureObservedSignatures(
      workspace.checked,
      workspace.linkCache,
    );
    workspace.indexes = deriveWorkspaceIndexes(workspace.checked.discovery);
    workspace.validator = IncrementalWorkspaceValidator.open(
      workspace.checked.discovery,
    );
    workspace.revision += 1;
    return workspace;
  }

  /** Current workspace version, read without materializing the immutable snapshot. */
  get version(): number {
    return this.revision;
  }

  get snapshot(): WorkflowWorkspaceSnapshot {
    if (!this.currentSnapshot) {
      // The checked result is the one a full check would produce: artifact diagnostics from the
      // incremental validator plus the repository-level passes.
      const result = this.checked.result;
      this.currentSnapshot = immutableSnapshot(
        this.root,
        this.revision,
        this.checked,
        this.indexes,
        result,
      );
    }
    return this.currentSnapshot;
  }

  /** Current immutable checked view for read adapters that share this workspace. */
  getCheckedRepositorySnapshot(): CheckedRepositorySnapshot {
    this.assertOpen();
    return this.checked;
  }

  get activeWatcherCount(): number {
    return this.watchers.size;
  }

  get lastWatcherError(): WorkflowWorkspaceWatcherError | undefined {
    return this.latestWatcherError;
  }

  subscribe(listener: (change: WorkflowWorkspaceChange) => void): () => void {
    this.assertOpen();
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  subscribeErrors(
    listener: (event: WorkflowWorkspaceWatcherError) => void,
  ): () => void {
    this.assertOpen();
    this.errorListeners.add(listener);
    return () => this.errorListeners.delete(listener);
  }

  updateFiles(
    paths: readonly string[],
  ): Promise<WorkflowWorkspaceChange | undefined> {
    this.assertOpen();
    return this.enqueue(() => {
      this.linkCache.epoch += 1;
      return this.updateFilesNow(paths);
    });
  }

  /** Reconcile source files from disk before serving a fresh check. */
  async reconcileFromDisk(): Promise<void> {
    await this.reconcileCheckedRepositorySnapshot();
  }

  /** Capture a fully validated, immutable view inside the serialized freshness barrier. */
  reconcileCheckedRepositorySnapshot(): Promise<{
    readonly version: number;
    readonly checked: CheckedRepositorySnapshot;
  }> {
    this.assertOpen();
    return this.enqueue(async () => {
      await this.reconcileSnapshotContents();
      return { version: this.revision, checked: this.checked };
    });
  }

  async startWatching(): Promise<void> {
    this.assertOpen();
    await this.syncWatchers();
    this.assertOpen();
    await this.enqueue(() => this.reconcileSnapshotContents());
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.watcherTimer) clearTimeout(this.watcherTimer);
    this.watcherTimer = undefined;
    this.watcherEvents.clear();
    for (const watcher of this.watchers.values()) watcher.close();
    this.watchers.clear();
    this.listeners.clear();
    this.errorListeners.clear();
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("Workflow workspace is closed.");
  }

  private reportWatcherError(paths: readonly string[], error: unknown): void {
    if (this.closed) return;
    const normalizedError =
      error instanceof Error
        ? new Error(error.message, { cause: error })
        : new Error(String(error));
    const event = freezeCheckedRepositoryValue({
      paths: [...new Set(paths)].sort(compareRepositoryText),
      error: normalizedError,
    });
    this.latestWatcherError = event;
    for (const listener of this.errorListeners) {
      try {
        listener(event);
      } catch {
        // Watcher error listeners are isolated from workspace state.
      }
    }
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const pending = this.serial.then(work);
    this.serial = pending.then(
      () => undefined,
      () => undefined,
    );
    return pending;
  }

  /**
   * Checked view with unsaved buffers applied through the same incremental path as disk edits.
   * Nothing is committed: the workspace keeps its disk-owned state.
   */
  checkWithOverlays(
    overlays: ReadonlyMap<string, string>,
  ): Promise<CheckedRepositorySnapshot> {
    this.assertOpen();
    return this.enqueue(async () => {
      this.assertOpen();
      let candidate = this.sourceSnapshot;
      const changedPaths: string[] = [];
      for (const [path, text] of overlays) {
        // Buffers only replace files the repository already captured; they never add candidates.
        if (!candidate.contents.has(path)) continue;
        if (candidate.contents.get(path) === text) continue;
        candidate = await overlayRepositorySourceSnapshot(
          this.root,
          candidate,
          path,
          text,
        );
        changedPaths.push(path);
      }
      if (changedPaths.length === 0) return this.checked;
      this.assertOpen();
      return (await this.revalidate(candidate, changedPaths)).checked;
    });
  }

  private async revalidate(
    candidate: RepositorySourceSnapshot,
    changedPaths: readonly string[],
  ): Promise<{
    readonly checked: CheckedRepositorySnapshot;
    readonly indexes: WorkspaceIndexes;
    readonly impact: WorkspaceImpact;
    readonly validationUpdate: ReturnType<
      IncrementalWorkspaceValidator["update"]
    >;
  }> {
    let nextIndexes: WorkspaceIndexes | undefined;
    let impact: WorkspaceImpact | undefined;
    let validationUpdate:
      | ReturnType<IncrementalWorkspaceValidator["update"]>
      | undefined;
    const checked = await updateRepositoryWithSourceSnapshot(
      this.root,
      candidate,
      this.checked,
      changedPaths,
      this.options.artifactObserver,
      {
        linkCache: this.linkCache,
        validate: (_discovery, changedArtifacts) => {
          const changed = changedArtifacts ?? {
            plans: [],
            epics: [],
            logs: [],
            phases: [],
            specs: [],
          };
          nextIndexes = updateWorkspaceIndexes(
            this.indexes,
            changed,
            changedPaths,
          );
          impact = workspaceImpact(changedPaths, this.indexes, nextIndexes);
          validationUpdate = this.validator.update(
            changedPaths,
            impact,
            changed,
          );
          return validationUpdate.validator.diagnostics;
        },
      },
    );
    if (!nextIndexes || !impact || !validationUpdate)
      throw new Error("Workspace validation did not produce an updated index.");
    return { checked, indexes: nextIndexes, impact, validationUpdate };
  }

  private async updateFilesNow(
    paths: readonly string[],
  ): Promise<WorkflowWorkspaceChange | undefined> {
    this.assertOpen();
    const uniquePaths = [...new Set(paths)];
    let candidate = this.sourceSnapshot;
    const changedPaths: string[] = [];
    const createdPaths: string[] = [];
    const updatedPaths: string[] = [];
    const deletedPaths: string[] = [];

    const pendingSignatures = new Map<string, string | undefined>();
    for (const path of uniquePaths) {
      this.assertOpen();
      if (!isCandidatePath(path)) continue;
      const previous = candidate.contents.get(path);
      const signature = await candidateSignature(this.root, path);
      const contents = await readCandidateFile(this.root, path);
      this.assertOpen();
      pendingSignatures.set(path, signature);
      if (contents === previous) continue;
      if (contents === undefined) {
        candidate = await removeRepositorySourceSnapshot(
          this.root,
          candidate,
          path,
        );
        this.assertOpen();
        deletedPaths.push(path);
      } else {
        candidate = await overlayRepositorySourceSnapshot(
          this.root,
          candidate,
          path,
          contents,
        );
        this.assertOpen();
        if (previous === undefined) createdPaths.push(path);
        else updatedPaths.push(path);
      }
      changedPaths.push(path);
    }

    if (changedPaths.length === 0 && !(await this.observedChanged())) {
      this.commitSignatures(pendingSignatures);
      return undefined;
    }
    this.assertOpen();
    const {
      checked: nextChecked,
      indexes: completedIndexes,
      impact,
      validationUpdate,
    } = await this.revalidate(candidate, changedPaths);
    this.assertOpen();
    const observedSignatures = await captureObservedSignatures(
      nextChecked,
      this.linkCache,
    );
    const affectedPaths = [
      ...new Set([
        ...impact.paths,
        ...validationUpdate.identityPaths,
        // Repository-level passes can change a finding in a file no artifact edit names.
        ...pathsWithChangedDiagnostics(
          this.checked.result.diagnostics,
          nextChecked.result.diagnostics,
        ),
      ]),
    ].sort(compareRepositoryText);
    const diagnosticsByPath = diagnosticsByFilePath(
      nextChecked.result.diagnostics,
      affectedPaths,
    );
    const referencesBySource = new Map(
      affectedPaths.map((path) => [
        path,
        completedIndexes.referencesBySource.get(path) ?? [],
      ]),
    );
    const graphBySource = new Map(
      affectedPaths.map((path) => [
        path,
        completedIndexes.graphBySource.get(path) ?? { nodes: [], edges: [] },
      ]),
    );
    const change: WorkflowWorkspaceChange = {
      version: this.revision + 1,
      changedPaths: changedPaths.sort(compareRepositoryText),
      createdPaths: createdPaths.sort(compareRepositoryText),
      updatedPaths: updatedPaths.sort(compareRepositoryText),
      deletedPaths: deletedPaths.sort(compareRepositoryText),
      affectedPaths,
      view: immutableChangedView(
        diagnosticsByPath,
        referencesBySource,
        graphBySource,
      ),
      recomputed: {
        artifactPaths: changedPaths
          .filter(
            (path) =>
              [".spec", ".plan", ".task", ".log"].includes(extname(path)) &&
              !deletedPaths.includes(path),
          )
          .sort(),
        referencePaths: [...impact.referencePaths].sort(),
        identityPaths: [...validationUpdate.identityPaths].sort(),
        identityKeys: [...impact.identityKeys].sort(),
        cyclePaths: [...impact.cyclePaths].sort(),
        cycleTaskIds: [...impact.cycleTaskIds].sort(),
        indexMapCompactions:
          completedIndexes.indexMapCompactions -
          this.indexes.indexMapCompactions +
          validationUpdate.indexMapCompactions,
        indexMapCompactionEntries:
          completedIndexes.indexMapCompactionEntries -
          this.indexes.indexMapCompactionEntries +
          validationUpdate.indexMapCompactionEntries,
      },
    };
    this.sourceSnapshot = candidate;
    this.commitSignatures(pendingSignatures);
    this.observedSignatures = observedSignatures;
    this.checked = nextChecked;
    this.indexes = completedIndexes;
    this.validator = validationUpdate.validator;
    this.revision = change.version;
    this.currentSnapshot = undefined;
    for (const listener of this.listeners) {
      try {
        listener(change);
      } catch {
        // Workspace listeners are isolated from index updates.
      }
    }
    return change;
  }

  private async syncWatchers(): Promise<void> {
    if (this.closed) return;
    // Native recursive watching avoids thousands of FSEvents handles before readiness.
    const recursive =
      !this.options.watchDirectoryScanner &&
      (process.platform === "darwin" || process.platform === "win32");
    const recordsRoot = resolve(this.root, ...RECORDS_DIR.split("/"));
    const scannedDirectories = recursive
      ? [this.root, recordsRoot]
      : await (this.options.watchDirectoryScanner ?? repositoryDirectories)(
          this.root,
        );
    if (this.closed) return;
    const directories = new Set(scannedDirectories);
    for (const [directory, watcher] of this.watchers) {
      if (directories.has(directory)) continue;
      watcher.close();
      this.watchers.delete(directory);
    }
    for (const directory of directories) {
      if (this.closed) return;
      if (this.watchers.has(directory)) continue;
      try {
        const watcher = watch(
          directory,
          { recursive: recursive && directory !== this.root },
          (eventType, filename) => {
            const name = filename?.toString();
            const path = name
              ? relative(this.root, resolve(directory, name))
                  .split(sep)
                  .join("/")
              : "";
            if (path && isPrunedDirectory(path)) return;
            // Only the records folder (or the path leading to it appearing) is of interest.
            if (
              path &&
              path !== RECORDS_DIR &&
              !path.startsWith(`${RECORDS_DIR}/`) &&
              !RECORDS_DIR.startsWith(`${path}/`)
            )
              return;
            this.scheduleWatcherEvent(path, eventType);
          },
        );
        watcher.on("error", (error) => {
          watcher.close();
          this.watchers.delete(directory);
          this.reportWatcherError(
            [relative(this.root, directory).split(sep).join("/")],
            error,
          );
        });
        if (this.closed) {
          watcher.close();
          return;
        }
        this.watchers.set(directory, watcher);
      } catch (error) {
        if (!isNodeError(error, "ENOENT")) throw error;
      }
    }
  }

  private scheduleWatcherEvent(
    path: string,
    eventType: "change" | "rename",
  ): void {
    if (this.closed) return;
    this.watcherEvents.set(path, eventType);
    if (this.watcherTimer) clearTimeout(this.watcherTimer);
    this.watcherTimer = setTimeout(() => {
      this.watcherTimer = undefined;
      const events = [...this.watcherEvents];
      this.watcherEvents.clear();
      void this.enqueue(async () => {
        this.linkCache.epoch += 1;
        const filePaths: string[] = [];
        let reconcile = false;
        let reconcileContents = false;
        for (const [path, eventType] of events) {
          if (!path) {
            reconcile = true;
            reconcileContents = true;
            continue;
          }
          if (isCandidatePath(path)) {
            filePaths.push(path);
            continue;
          }
          if (eventType === "rename") reconcile = true;
        }
        if (filePaths.length) await this.updateFilesNow(filePaths);
        if (reconcile) {
          await this.syncWatchers();
          if (reconcileContents) await this.reconcileSnapshotContents();
          else await this.reconcileInventory();
        }
      }).catch((error: unknown) => {
        if (this.closed) return;
        this.reportWatcherError(
          events.map(([path]) => path).filter((path) => path.length > 0),
          error,
        );
      });
    }, this.options.watchDebounceMs ?? 25);
  }

  private async reconcileInventory(): Promise<void> {
    if (this.closed) return;
    this.linkCache.epoch += 1;
    const files = (await listRepositoryFiles(this.root))
      .filter(({ path }) => isSourceCandidate(path))
      .map(({ path }) => path);
    if (this.closed) return;
    const current = new Set(this.sourceSnapshot.files.map(({ path }) => path));
    const actual = new Set(files);
    const changed = new Set<string>();
    for (const path of current) if (!actual.has(path)) changed.add(path);
    for (const path of actual) if (!current.has(path)) changed.add(path);
    if (changed.size) await this.updateFilesNow([...changed]);
  }

  /** Whether a repository file outside the records folder moved since the checked result read it. */
  private async observedChanged(): Promise<boolean> {
    const paths = new Set([
      ...(readCheckedRepositoryLinks(this.checked)?.observedPaths ?? []),
      ...this.linkCache.files.keys(),
      ...this.observedSignatures.keys(),
    ]);
    let moved = false;
    for (const path of paths) {
      const signature = await absoluteSignature(path);
      // The stat is this epoch's observation: cached reads of an unchanged file need no second stat.
      noteObservedSignature(this.linkCache, path, signature);
      if (signature !== this.observedSignatures.get(path)) moved = true;
    }
    return moved;
  }

  /** Record signatures only after the snapshot that they describe has been admitted. */
  private commitSignatures(
    pending: ReadonlyMap<string, string | undefined>,
  ): void {
    for (const [path, signature] of pending) {
      if (signature === undefined) this.signatures.delete(path);
      else this.signatures.set(path, signature);
    }
  }

  /** Read only source candidates whose stat signature moved, plus candidates that disappeared. */
  private async reconcileSnapshotContents(): Promise<void> {
    if (this.closed) return;
    // A new observation of the disk: earlier reads of repository files are no longer trusted.
    this.linkCache.epoch += 1;
    const listed = (await listRepositoryFiles(this.root))
      .map(({ path }) => path)
      .filter((path) => isSourceCandidate(path));
    if (this.closed) return;
    const present = new Set(listed);
    const changed: string[] = [];
    for (const path of listed) {
      const signature = await candidateSignature(this.root, path);
      if (signature === undefined || signature !== this.signatures.get(path))
        changed.push(path);
    }
    for (const path of this.signatures.keys()) {
      if (!present.has(path)) changed.push(path);
    }
    if (this.closed) return;
    if (changed.length || (await this.observedChanged()))
      await this.updateFilesNow(changed);
  }
}

/**
 * Stat signatures of the repository files the checked result read outside the records folder: the
 * configured observed paths, and every file the link checks read, which includes skills reached only
 * through a `metadata.applies` chain.
 */
async function captureObservedSignatures(
  checked: CheckedRepositorySnapshot,
  linkCache: LinkTargetCache,
): Promise<Map<string, string>> {
  const signatures = new Map<string, string>();
  const paths = new Set([
    ...(readCheckedRepositoryLinks(checked)?.observedPaths ?? []),
    ...linkCache.files.keys(),
  ]);
  for (const path of paths) {
    const signature = await absoluteSignature(path);
    if (signature !== undefined) signatures.set(path, signature);
  }
  return signatures;
}

/** Stat signature of an absolute file path; undefined when it is missing or not a file. */
async function absoluteSignature(path: string): Promise<string | undefined> {
  try {
    const details = await stat(path);
    if (!details.isFile()) return undefined;
    return `${details.size}:${details.mtimeMs}:${details.ino}`;
  } catch (error) {
    if (isMissingPathError(error)) return undefined;
    throw error;
  }
}

/** Paths whose diagnostics differ between two results, compared as sorted sets per file. */
function pathsWithChangedDiagnostics(
  before: readonly RepositoryDiagnostic[],
  after: readonly RepositoryDiagnostic[],
): string[] {
  const keyed = (diagnostics: readonly RepositoryDiagnostic[]) => {
    const byPath = new Map<string, string[]>();
    for (const diagnostic of diagnostics) {
      const entries = byPath.get(diagnostic.filePath) ?? [];
      entries.push(
        JSON.stringify([
          diagnostic.line,
          diagnostic.code,
          diagnostic.message,
          diagnostic.start ?? null,
          diagnostic.end ?? null,
        ]),
      );
      byPath.set(diagnostic.filePath, entries);
    }
    for (const entries of byPath.values()) entries.sort();
    return byPath;
  };
  const left = keyed(before);
  const right = keyed(after);
  return [...new Set([...left.keys(), ...right.keys()])]
    .filter(
      (path) =>
        JSON.stringify(left.get(path) ?? []) !==
        JSON.stringify(right.get(path) ?? []),
    )
    .sort(compareRepositoryText);
}

function diagnosticsByFilePath(
  diagnostics: readonly RepositoryDiagnostic[],
  paths: readonly string[],
): Map<string, readonly RepositoryDiagnostic[]> {
  const wanted = new Set(paths);
  const byPath = new Map<string, RepositoryDiagnostic[]>(
    paths.map((path) => [path, []]),
  );
  for (const diagnostic of diagnostics)
    if (wanted.has(diagnostic.filePath))
      byPath.get(diagnostic.filePath)!.push(diagnostic);
  return byPath;
}
