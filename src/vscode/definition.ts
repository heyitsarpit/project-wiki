import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  readCheckedRepositorySnapshot,
  type CheckedRepositorySnapshot,
} from "../checked-repository.js";
import type { RepositoryDiscovery } from "../repository-discovery.js";
import type { QualifiedReference } from "../spec-references.js";
import type { WorkflowDocumentAnalysisService } from "./document-analysis.js";
import type {
  DocumentAnalysis,
  DocumentPosition,
} from "./document-analysis.js";

export interface WorkflowDefinitionTarget {
  /** Repository-relative POSIX path. */
  readonly path: string;
  /** One-based declaration line, matching the repository model APIs. */
  readonly line: number;
  /** Zero-based UTF-16 character range for the declaration identifier. */
  readonly startCharacter: number;
  readonly endCharacter: number;
  /** One-based source line and zero-based range for the qualified reference. */
  readonly originLine: number;
  readonly originStartCharacter: number;
  readonly originEndCharacter: number;
}

export interface WorkflowHoverTarget {
  readonly definition: WorkflowDefinitionTarget;
  readonly content: string;
}

interface DeclarationCandidate {
  readonly path: string;
  readonly id: string;
  readonly line: number;
}

function unique<T>(values: readonly T[]): T | undefined {
  return values.length === 1 ? values[0] : undefined;
}

function referenceAt(analysis: DocumentAnalysis, position: DocumentPosition) {
  return analysis.references.find(
    ({ range }) =>
      position.line === range.start.line &&
      position.character >= range.start.character &&
      position.character < range.end.character,
  );
}

function targetCandidate(
  reference: QualifiedReference,
  discovery: RepositoryDiscovery,
  specIndexIsCurrent: boolean,
): DeclarationCandidate | undefined {
  if (reference.artifactKind === "spec") {
    if (!specIndexIsCurrent || !reference.objectId || !reference.specObjectKind)
      return undefined;
    const spec = unique(
      discovery.specs.filter(
        ({ model }) => model.name === reference.artifactId,
      ),
    );
    if (!spec) return undefined;
    const declaration = unique(
      spec.model.declarations.filter(
        (item) =>
          item.id === reference.objectId &&
          item.kind === reference.specObjectKind,
      ),
    );
    return declaration
      ? { path: spec.path, id: declaration.id, line: declaration.line }
      : undefined;
  }

  if (reference.artifactKind === "plan") {
    const plan = unique(
      discovery.plans.filter(({ model }) => model.id === reference.artifactId),
    );
    if (!plan) return undefined;
    if (!reference.objectId) {
      return { path: plan.path, id: plan.model.id, line: plan.model.line };
    }
    const objects = [
      ...plan.model.outcomes,
      ...plan.model.decisions,
      ...plan.model.constraints,
      ...plan.model.questions,
      ...plan.model.verification,
    ];
    const object = unique(
      objects.filter((item) => item.id === reference.objectId),
    );
    return object
      ? { path: plan.path, id: object.id, line: object.line }
      : undefined;
  }

  const epic = unique(
    discovery.epics.filter(({ model }) => model.id === reference.artifactId),
  );
  if (!epic || !reference.objectId) return undefined;
  const task = unique(
    discovery.phases
      .filter(({ model }) => model.epicId === reference.artifactId)
      .flatMap(({ path, model }) => model.tasks.map((item) => ({ path, item })))
      .filter(({ item }) => item.id === reference.objectId),
  );
  return task
    ? { path: task.path, id: task.item.id, line: task.item.line }
    : undefined;
}

function localDeclaration(
  analysis: DocumentAnalysis,
  reference: QualifiedReference,
) {
  const artifactKind =
    analysis.artifactKind === "epic" || analysis.artifactKind === "phase-tasks"
      ? "task"
      : analysis.artifactKind;
  if (reference.artifactKind !== artifactKind || !reference.objectId)
    return undefined;

  return unique(
    analysis.declarations.filter(
      (declaration) =>
        declaration.id === reference.objectId &&
        (reference.artifactKind !== "spec" ||
          declaration.kind === reference.specObjectKind),
    ),
  );
}

/**
 * Resolve a reference selected from a codec-owned analysis against T2E's checked view.
 * The target range is projected from the same codec analysis used by discovery.
 */
export async function resolveWorkflowDefinitionFromAnalysis(
  workspaceRoot: string,
  analysis: DocumentAnalysis,
  position: DocumentPosition,
  checked: CheckedRepositorySnapshot,
  analysisService: WorkflowDocumentAnalysisService,
  versionForPath: (path: string) => number | undefined = () => undefined,
): Promise<WorkflowDefinitionTarget | undefined> {
  if (
    !Number.isInteger(position.line) ||
    !Number.isInteger(position.character) ||
    position.line < 0 ||
    position.character < 0
  ) {
    return undefined;
  }
  const sourceReference = referenceAt(analysis, position);
  if (!sourceReference) return undefined;

  const root = resolve(workspaceRoot);
  try {
    const checkedData = readCheckedRepositorySnapshot(checked);
    if (!checkedData) return undefined;
    const checkedOriginSource = checkedData.sourceSnapshot.contents.get(
      analysis.path,
    );
    // A bare target is only current when its source document belongs to this checked view.
    if (sourceReference.scope === "local" && checkedOriginSource === undefined)
      return undefined;
    if (
      checkedOriginSource !== undefined &&
      checkedOriginSource !== analysis.source
    ) {
      return undefined;
    }
    const checkedOriginVersion = versionForPath(analysis.path);
    if (
      analysis.version !== undefined &&
      checkedOriginVersion !== undefined &&
      checkedOriginVersion !== analysis.version
    ) {
      return undefined;
    }
    const localTarget =
      sourceReference.scope === "local"
        ? localDeclaration(analysis, sourceReference.target)
        : undefined;
    const candidate =
      sourceReference.scope === "local"
        ? localTarget
          ? {
              path: analysis.path,
              id: localTarget.id,
              line: localTarget.sourceLine,
            }
          : undefined
        : targetCandidate(
            sourceReference.target,
            checkedData.discovery,
            checkedData.specIndex.status === "valid",
          );
    if (!candidate) return undefined;

    let declaration = localTarget;
    if (sourceReference.scope === "qualified") {
      const source = checkedData.sourceSnapshot.contents.get(candidate.path);
      if (source === undefined) return undefined;
      const targetUri = pathToFileURL(resolve(root, candidate.path)).toString();
      const targetAnalysis = analysisService.analyze({
        uri: targetUri,
        path: candidate.path,
        version: versionForPath(candidate.path),
        source,
      });
      declaration = targetAnalysis.declarations.find(
        (symbol) =>
          symbol.id === candidate.id && symbol.sourceLine === candidate.line,
      );
    }
    if (!declaration) return undefined;

    return {
      path: candidate.path,
      line: declaration.sourceLine,
      startCharacter: declaration.range.start.character,
      endCharacter: declaration.range.end.character,
      originLine: sourceReference.range.start.line + 1,
      originStartCharacter: sourceReference.range.start.character,
      originEndCharacter: sourceReference.range.end.character,
    };
  } catch {
    return undefined;
  }
}

/** Resolve the same checked declaration as Go to Definition and return its authored content. */
export async function resolveWorkflowHoverFromAnalysis(
  workspaceRoot: string,
  analysis: DocumentAnalysis,
  position: DocumentPosition,
  checked: CheckedRepositorySnapshot,
  analysisService: WorkflowDocumentAnalysisService,
  versionForPath: (path: string) => number | undefined = () => undefined,
): Promise<WorkflowHoverTarget | undefined> {
  const definition = await resolveWorkflowDefinitionFromAnalysis(
    workspaceRoot,
    analysis,
    position,
    checked,
    analysisService,
    versionForPath,
  );
  if (!definition) return undefined;

  const checkedData = readCheckedRepositorySnapshot(checked);
  const source = checkedData?.sourceSnapshot.contents.get(definition.path);
  if (!checkedData || source === undefined) return undefined;

  const root = resolve(workspaceRoot);
  const targetAnalysis = analysisService.analyze({
    uri: pathToFileURL(resolve(root, definition.path)).toString(),
    path: definition.path,
    version: versionForPath(definition.path),
    source,
  });
  const declaration = targetAnalysis.declarations.find(
    ({ sourceLine, range }) =>
      sourceLine === definition.line &&
      range.start.character === definition.startCharacter &&
      range.end.character === definition.endCharacter,
  );
  const content = declaration
    ? targetAnalysis.contentForDeclaration(declaration)
    : undefined;
  return content === undefined ? undefined : { definition, content };
}
