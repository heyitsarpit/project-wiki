import { lstat, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { parseLayout, type SourceLine } from "../parser.js";
import {
  discoverRepository,
  type RepositoryDiscovery,
} from "../repository-discovery.js";
import { qualifiedReferenceTokens } from "./reference-tokens.js";
import type { WorkflowRepositoryIndex } from "./repository-index.js";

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

export interface TextPosition {
  readonly line: number;
  readonly character: number;
}

async function hasCurrentSpecIndex(
  root: string,
  discovery: RepositoryDiscovery,
): Promise<boolean> {
  const indexPath = join(root, "spec.index");
  try {
    const details = await lstat(indexPath);
    if (details.isSymbolicLink() || !details.isFile()) return false;
    const actual = await readFile(indexPath, "utf8");
    const paths = discovery.specs.map(({ path }) => path);
    const expected = paths.length ? `${paths.join("\n")}\n` : "";
    return actual === expected;
  } catch {
    return false;
  }
}

function hasCurrentSpecIndexContent(
  discovery: RepositoryDiscovery,
  specIndexContent: string | undefined,
): boolean {
  if (specIndexContent === undefined) return false;
  const paths = discovery.specs.map(({ path }) => path);
  const expected = paths.length ? `${paths.join("\n")}\n` : "";
  return specIndexContent === expected;
}

function unique<T>(values: readonly T[]): T | undefined {
  return values.length === 1 ? values[0] : undefined;
}

function declaration(
  path: string,
  lineNumber: number,
  identifier: string,
  linesByPath: ReadonlyMap<string, readonly SourceLine[]>,
): WorkflowDefinitionTarget | undefined {
  const line = linesByPath.get(path)?.[lineNumber - 1];
  if (!line) return undefined;
  const identifierStart = line.content.indexOf(identifier);
  if (identifierStart < 0) return undefined;
  return {
    path,
    line: lineNumber,
    startCharacter: line.indentation.length + identifierStart,
    endCharacter: line.indentation.length + identifierStart + identifier.length,
    originLine: 0,
    originStartCharacter: 0,
    originEndCharacter: 0,
  };
}

/**
 * Resolves a qualified workflow reference using the existing repository parsers and
 * their one-based declaration lines. Returns no target for malformed or ambiguous data.
 */
export async function resolveWorkflowDefinition(
  workspaceRoot: string,
  source: string,
  position: TextPosition,
  repositoryIndex?: WorkflowRepositoryIndex,
): Promise<WorkflowDefinitionTarget | undefined> {
  if (
    !Number.isInteger(position.line) ||
    !Number.isInteger(position.character) ||
    position.line < 0 ||
    position.character < 0
  ) {
    return undefined;
  }

  const layout = parseLayout(source);
  const sourceToken = qualifiedReferenceTokens(layout).find(
    (token) =>
      token.line === position.line + 1 &&
      position.character >= token.startCharacter &&
      position.character < token.endCharacter,
  );
  if (!sourceToken) return undefined;

  const reference = sourceToken.reference;
  const root = resolve(workspaceRoot);
  try {
    const repositorySnapshot = repositoryIndex
      ? await repositoryIndex.get(root)
      : undefined;
    const discovery =
      repositorySnapshot?.discovery ?? (await discoverRepository(root));
    const linesByPath = new Map<string, readonly SourceLine[]>();
    const readTarget = async (
      path: string,
      line: number,
      identifier: string,
    ) => {
      let lines = linesByPath.get(path);
      if (!lines) {
        const text =
          repositorySnapshot?.source.contents.get(path) ??
          (await readFile(join(root, path), "utf8"));
        lines = parseLayout(text).lines;
        linesByPath.set(path, lines);
      }
      return declaration(path, line, identifier, linesByPath);
    };

    let target: WorkflowDefinitionTarget | undefined;
    if (reference.artifactKind === "spec") {
      const hasIndex = repositorySnapshot
        ? hasCurrentSpecIndexContent(
            discovery,
            repositorySnapshot.specIndexContent,
          )
        : await hasCurrentSpecIndex(root, discovery);
      if (!hasIndex) return undefined;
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
      if (declaration)
        target = await readTarget(spec.path, declaration.line, declaration.id);
    } else if (reference.artifactKind === "plan") {
      const plan = unique(
        discovery.plans.filter(
          ({ model }) => model.id === reference.artifactId,
        ),
      );
      if (!plan) return undefined;
      if (!reference.objectId) {
        target = await readTarget(plan.path, plan.model.line, plan.model.id);
      } else {
        const objects = [
          ...plan.model.outcomes,
          ...plan.model.decisions,
          ...plan.model.constraints,
          ...plan.model.questions,
        ];
        const object = unique(
          objects.filter((item) => item.id === reference.objectId),
        );
        if (object)
          target = await readTarget(plan.path, object.line, object.id);
      }
    } else {
      const epic = unique(
        discovery.epics.filter(
          ({ model }) => model.id === reference.artifactId,
        ),
      );
      if (!epic) return undefined;
      const tasks = discovery.phases
        .filter(({ model }) => model.epicId === reference.artifactId)
        .flatMap(({ path, model }) =>
          model.tasks.map((task) => ({ path, task })),
        )
        .filter(({ task }) => task.id === reference.objectId);
      const task = unique(tasks);
      if (task)
        target = await readTarget(task.path, task.task.line, task.task.id);
    }

    return target
      ? {
          ...target,
          originLine: sourceToken.line,
          originStartCharacter: sourceToken.startCharacter,
          originEndCharacter: sourceToken.endCharacter,
        }
      : undefined;
  } catch {
    return undefined;
  }
}
