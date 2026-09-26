import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";

import { parseDocument, validateDocument } from "./document.js";
import { applyFileTransaction, type FileChange } from "./file-transaction.js";
import { validateRepository } from "./repository-graph.js";
import {
  discoverRepository,
  listRepositoryFiles,
  type DiscoveredArtifact,
  type RepositoryDiagnostic,
  type RepositoryDiscovery,
} from "./repository.js";
import { parseReferenceArray } from "./spec-references.js";
import type { SpecModel } from "./spec-model.js";
import {
  parseEpicTask,
  parsePhaseTasks,
  type EpicModel,
  type PhaseTasksModel,
  type WorkflowTaskReference,
} from "./workflow-artifacts.js";

export interface LogicalIdRenameRequest {
  readonly kind: "task";
  readonly epicId: string;
  readonly oldId: string;
  readonly newId: string;
  readonly dryRun?: boolean;
}

export interface MutationDiagnostic {
  readonly code: string;
  readonly filePath: string;
  readonly line: number;
  readonly message: string;
}

export interface MutationResult {
  readonly preview: readonly import("./file-transaction.js").FileChangePreview[];
  readonly diagnostics: readonly MutationDiagnostic[];
  readonly written: boolean;
  readonly cleanupWarnings?: readonly string[];
}

function mutationDiagnostics(diagnostics: readonly RepositoryDiagnostic[]): MutationDiagnostic[] {
  return diagnostics.map(({ code, filePath, line, message }) => ({
    code,
    filePath,
    line,
    message,
  }));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function replaceReferencesOnLines(
  source: string,
  lineNumbers: ReadonlySet<number>,
  oldReference: string,
  newReference: string,
): string {
  const lines = source.split(/(\r\n|\n|\r)/);
  const reference = new RegExp(`${escapeRegExp(oldReference)}(?=$|[\\s,\\]])`, "g");
  for (let index = 0; index < lines.length; index += 2) {
    const lineNumber = index / 2 + 1;
    if (lineNumbers.has(lineNumber)) lines[index] = lines[index]!.replace(reference, newReference);
  }
  return lines.join("");
}

function taskReferenceLineNumbers(
  discovery: RepositoryDiscovery,
  epicId: string,
  taskId: string,
): Map<string, Set<number>> {
  const linesByPath = new Map<string, Set<number>>();
  const record = (path: string, reference: WorkflowTaskReference) => {
    if (reference.epicId !== epicId || reference.taskId !== taskId) return;
    const lines = linesByPath.get(path) ?? new Set<number>();
    lines.add(reference.line);
    linesByPath.set(path, lines);
  };
  for (const { path, model } of discovery.phases) {
    for (const task of model.tasks) {
      for (const reference of [...task.parent, ...task.blockedBy]) record(path, reference);
    }
  }
  for (const { path, model } of discovery.epics) {
    for (const reference of model.blockedBy) record(path, reference);
  }
  return linesByPath;
}

function specTaskReferenceLines(model: SpecModel, epicId: string, taskId: string): Set<number> {
  const lines = new Set<number>();
  for (const root of model.roots) {
    const field = /^DERIVES_FROM\s+(.*)$/.exec(root.content.trim());
    if (!field) continue;
    const references = parseReferenceArray(field[1]!) ?? [];
    if (
      references.some(
        (reference) =>
          reference.artifactKind === "task" &&
          reference.artifactId === epicId &&
          reference.objectId === taskId,
      )
    ) {
      lines.add(root.line);
    }
  }
  return lines;
}

async function markdownSpecModels(
  rootDirectory: string,
): Promise<{ readonly path: string; readonly source: string; readonly model: SpecModel }[]> {
  const root = resolve(rootDirectory);
  const files = await listRepositoryFiles(root);
  const results: { path: string; source: string; model: SpecModel }[] = [];
  for (const file of files) {
    if (extname(file.path) !== ".md") continue;
    const source = await readFile(file.absolutePath, "utf8");
    if (!/^```spec[ \t]*$/m.test(source)) continue;
    const document = parseDocument(source, "markdown");
    const parsed = validateDocument(document);
    const diagnostics = parsed.diagnostics.filter(({ severity }) => severity === "error");
    if (diagnostics.length > 0) {
      throw new Error(
        diagnostics
          .map(({ code, line, message }) => `${file.path}:${line} ${code}: ${message}`)
          .join("\n"),
      );
    }
    results.push({ path: file.path, source, model: parsed.model });
  }
  return results;
}

function addFileChange(
  changes: Map<string, FileChange>,
  path: string,
  before: string,
  after: string,
): void {
  if (before !== after) changes.set(path, { path, expected: before, content: after });
}

function diagnosticsFromWorkflowArtifact(
  filePath: string,
  diagnostics: readonly { code: string; line: number; message: string }[],
): RepositoryDiagnostic[] {
  return diagnostics.map(({ code, line, message }) => ({ code, filePath, line, message }));
}

function replaceProposedTaskReferences(
  discovery: RepositoryDiscovery,
  changes: ReadonlyMap<string, FileChange>,
  markdownSpecs: readonly { readonly path: string; readonly model: SpecModel }[],
): RepositoryDiscovery {
  const phases: DiscoveredArtifact<PhaseTasksModel>[] = discovery.phases.map((artifact) => {
    const change = changes.get(artifact.path);
    if (!change?.content) return artifact;
    const parsed = parsePhaseTasks(change.content, artifact.path);
    return {
      path: artifact.path,
      model: parsed.model,
      diagnostics: diagnosticsFromWorkflowArtifact(artifact.path, parsed.diagnostics),
    };
  });
  const epics: DiscoveredArtifact<EpicModel>[] = discovery.epics.map((artifact) => {
    const change = changes.get(artifact.path);
    if (!change?.content) return artifact;
    const parsed = parseEpicTask(change.content, artifact.path);
    return {
      path: artifact.path,
      model: parsed.model,
      diagnostics: diagnosticsFromWorkflowArtifact(artifact.path, parsed.diagnostics),
    };
  });
  const specs: DiscoveredArtifact<SpecModel>[] = discovery.specs.map((artifact) => {
    const change = changes.get(artifact.path);
    if (!change?.content) return artifact;
    const document = parseDocument(change.content, "spec");
    const parsed = validateDocument(document);
    return {
      path: artifact.path,
      model: parsed.model,
      diagnostics: parsed.diagnostics.map(({ code, line, message }) => ({
        code,
        filePath: artifact.path,
        line,
        message,
      })),
    };
  });
  for (const artifact of markdownSpecs) {
    const change = changes.get(artifact.path);
    if (!change?.content) {
      specs.push({ path: artifact.path, model: artifact.model, diagnostics: [] });
      continue;
    }
    const document = parseDocument(change.content, "markdown");
    const parsed = validateDocument(document);
    specs.push({
      path: artifact.path,
      model: parsed.model,
      diagnostics: parsed.diagnostics.map(({ code, line, message }) => ({
        code,
        filePath: artifact.path,
        line,
        message,
      })),
    });
  }
  return { ...discovery, phases, epics, specs };
}

export async function renameLogicalId(
  rootDirectory: string,
  request: LogicalIdRenameRequest,
): Promise<MutationResult> {
  const discovery = await discoverRepository(rootDirectory);
  const currentDiagnostics = validateRepository(discovery);
  if (currentDiagnostics.length > 0) {
    return { preview: [], diagnostics: mutationDiagnostics(currentDiagnostics), written: false };
  }
  if (!/^T\d+(?:[A-Za-z]\d*)*$/.test(request.newId) || request.oldId === request.newId) {
    return {
      preview: [],
      diagnostics: [
        {
          code: "INVALID_TASK_RENAME",
          filePath: `workflow/tasks/${request.epicId}`,
          line: 1,
          message: "Task rename requires a different valid T-prefixed ID.",
        },
      ],
      written: false,
    };
  }

  const matchingTasks = discovery.phases.flatMap(({ path, model }) =>
    model.epicId === request.epicId
      ? model.tasks.filter((task) => task.id === request.oldId).map((task) => ({ path, task }))
      : [],
  );
  if (matchingTasks.length !== 1) {
    return {
      preview: [],
      diagnostics: [
        {
          code: "TASK_RENAME_TARGET",
          filePath: `workflow/tasks/${request.epicId}`,
          line: 1,
          message: `Expected one task @task.${request.epicId}.${request.oldId}; found ${matchingTasks.length}.`,
        },
      ],
      written: false,
    };
  }
  const collision = discovery.phases.some(
    ({ model }) =>
      model.epicId === request.epicId && model.tasks.some((task) => task.id === request.newId),
  );
  if (collision) {
    return {
      preview: [],
      diagnostics: [
        {
          code: "TASK_RENAME_COLLISION",
          filePath: `workflow/tasks/${request.epicId}`,
          line: 1,
          message: `Task ID ${request.newId} already exists in Epic ${request.epicId}.`,
        },
      ],
      written: false,
    };
  }

  const oldReference = `@task.${request.epicId}.${request.oldId}`;
  const newReference = `@task.${request.epicId}.${request.newId}`;
  const referenceLines = taskReferenceLineNumbers(discovery, request.epicId, request.oldId);
  const changes = new Map<string, FileChange>();
  for (const filePath of new Set([matchingTasks[0]!.path, ...referenceLines.keys()])) {
    const source = await readFile(join(rootDirectory, filePath), "utf8");
    const lines = new Set(referenceLines.get(filePath) ?? []);
    if (filePath === matchingTasks[0]!.path) lines.add(matchingTasks[0]!.task.line);
    const next = replaceReferencesOnLines(source, lines, oldReference, newReference);
    const withHeading =
      filePath === matchingTasks[0]!.path
        ? replaceTaskHeading(next, matchingTasks[0]!.task.line, request.oldId, request.newId)
        : next;
    addFileChange(changes, filePath, source, withHeading);
  }

  for (const artifact of discovery.specs) {
    const lines = specTaskReferenceLines(artifact.model, request.epicId, request.oldId);
    if (lines.size === 0) continue;
    const source = await readFile(join(rootDirectory, artifact.path), "utf8");
    addFileChange(
      changes,
      artifact.path,
      source,
      replaceReferencesOnLines(source, lines, oldReference, newReference),
    );
  }

  const markdownSpecs = await markdownSpecModels(rootDirectory);
  for (const document of markdownSpecs) {
    const lines = specTaskReferenceLines(document.model, request.epicId, request.oldId);
    if (lines.size === 0) continue;
    addFileChange(
      changes,
      document.path,
      document.source,
      replaceReferencesOnLines(document.source, lines, oldReference, newReference),
    );
  }

  const proposed = replaceProposedTaskReferences(discovery, changes, markdownSpecs);
  const proposedDiagnostics = validateRepository(proposed);
  if (proposedDiagnostics.length > 0) {
    return { preview: [], diagnostics: mutationDiagnostics(proposedDiagnostics), written: false };
  }

  const transaction = await applyFileTransaction(rootDirectory, [...changes.values()], {
    dryRun: request.dryRun,
  });
  return { ...transaction, diagnostics: [], written: transaction.written };
}

function replaceTaskHeading(
  source: string,
  lineNumber: number,
  oldId: string,
  newId: string,
): string {
  const lines = source.split(/(\r\n|\n|\r)/);
  const index = (lineNumber - 1) * 2;
  const line = lines[index];
  if (!line || line.trim() !== oldId) {
    throw new Error(`Could not find task heading ${oldId} at line ${lineNumber}.`);
  }
  const indentation = /^\s*/.exec(line)![0];
  const trailing = /\s*$/.exec(line)![0];
  lines[index] = `${indentation}${newId}${trailing}`;
  return lines.join("");
}
