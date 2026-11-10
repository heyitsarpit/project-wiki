import { lstat, readFile, readdir, rmdir } from "node:fs/promises";
import { basename, extname, join, posix, resolve } from "node:path";

import {
  analyzeSpecArtifact,
  analyzeSpecDocument,
  type SpecArtifactCodecObserver,
} from "./formatter.js";
import { parseDocument } from "./document.js";
import {
  type FileChange,
  type FileTransactionOptions,
} from "./file-transaction.js";
import { validateRepository } from "./repository-graph.js";
import { applySourceEdits, sourceLineSpan } from "./source-edits.js";
import {
  listRepositoryFiles,
  type DiscoveredArtifact,
  type RepositoryDiagnostic,
  type RepositoryDiscovery,
  type RepositorySourceSnapshot,
} from "./repository.js";
import {
  executeRepositoryMutation,
  type RepositoryMutationContext,
  type RepositoryMutationObserver,
  type RepositoryMutationProposal,
} from "./repository-mutation.js";
import { compareRepositoryText } from "./repository-order.js";
import { parseReferenceArray } from "./spec-references.js";
import type { SpecModel } from "./spec-model.js";
import { epicNoteLinks, replaceInProse } from "./workflow-links.js";
import {
  analyzeEpicArtifact,
  analyzeEpicLogArtifact,
  analyzePhaseTasksArtifact,
  analyzePlanArtifact,
  epicFilePath,
  workflowTaskFileKind,
  type EpicLogModel,
  type EpicModel,
  type PlanModel,
  type PhaseTasksModel,
  type WorkflowArtifactCodecObserver,
  type WorkflowPlanReference,
  type WorkflowTaskReference,
} from "./workflow-artifacts.js";

export interface MutationArtifactCodecObserver
  extends WorkflowArtifactCodecObserver, RepositoryMutationObserver {
  readonly onLayoutParse?: (
    kind: "spec" | "plan" | "epic" | "phase-tasks",
  ) => void;
  readonly onSchemaDecode?: (
    kind: "spec" | "plan" | "epic" | "phase-tasks",
  ) => void;
  readonly onFormat?: (kind: "spec" | "plan" | "epic" | "phase-tasks") => void;
}

export type LogicalIdRenameRequest =
  | {
      readonly kind: "task";
      readonly epicId: string;
      readonly oldId: string;
      readonly newId: string;
      readonly dryRun?: boolean;
    }
  | {
      readonly kind: "plan";
      readonly oldId: string;
      readonly newId: string;
      readonly dryRun?: boolean;
    }
  | {
      readonly kind: "plan-object";
      readonly planId: string;
      readonly oldId: string;
      readonly newId: string;
      readonly dryRun?: boolean;
    }
  | {
      readonly kind: "epic";
      readonly oldId: string;
      readonly newId: string;
      readonly dryRun?: boolean;
    }
  | {
      readonly kind: "phase";
      readonly epicId: string;
      readonly oldId: string;
      readonly newId: string;
      readonly dryRun?: boolean;
    };

interface PlanRenameRequest {
  readonly kind: "plan";
  readonly oldId: string;
  readonly newId: string;
  readonly dryRun?: boolean;
}

interface PlanObjectRenameRequest {
  readonly kind: "plan-object";
  readonly planId: string;
  readonly oldId: string;
  readonly newId: string;
  readonly dryRun?: boolean;
}

interface EpicRenameRequest {
  readonly kind: "epic";
  readonly oldId: string;
  readonly newId: string;
  readonly dryRun?: boolean;
}

interface PhaseRenameRequest {
  readonly kind: "phase";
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
  readonly start?: number;
  readonly end?: number;
}

export interface MutationResult {
  readonly preview: readonly import("./file-transaction.js").FileChangePreview[];
  readonly diagnostics: readonly MutationDiagnostic[];
  readonly written: boolean;
  readonly cleanupWarnings?: readonly string[];
}

export interface CleanupMutationResult extends MutationResult {
  /** Count already derived from the admitted phase models used to build this cleanup. */
  readonly removedTaskCount?: number;
}

interface PreparedMutation<Result extends MutationResult = MutationResult> {
  readonly changes: readonly FileChange[];
  readonly dryRun?: boolean;
  readonly transactionOptions?: Omit<
    FileTransactionOptions,
    "assertReadSnapshot" | "dryRun"
  >;
  readonly assertReadSnapshot?: () => Promise<void>;
  readonly validate: RepositoryMutationProposal<Result>["validate"];
  readonly postcondition: RepositoryMutationProposal<Result>["postcondition"];
}

type MutationOutcome<Result extends MutationResult = MutationResult> =
  | Result
  | PreparedMutation<Result>;

class ProposedMutationValidationError extends Error {
  constructor(readonly diagnostics: readonly RepositoryDiagnostic[]) {
    super("The complete proposed repository state is invalid.");
    this.name = "ProposedMutationValidationError";
  }
}

function isPreparedMutation<Result extends MutationResult>(
  outcome: MutationOutcome<Result>,
): outcome is PreparedMutation<Result> {
  return "changes" in outcome;
}

function resultProposal<Result extends MutationResult>(
  result: Result,
): RepositoryMutationProposal<Result> {
  return {
    changes: [],
    validate: async () => undefined,
    postcondition: async () => result,
  };
}

async function assertCheckedSpecIndex(
  context: RepositoryMutationContext,
): Promise<void> {
  const indexPath = join(context.root, "workflow/spec.index");
  let details;
  try {
    details = await lstat(indexPath);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      throw new Error(
        "Repository source changed after preflight: workflow/spec.index",
      );
    }
    throw error;
  }
  if (details.isSymbolicLink() || !details.isFile()) {
    throw new Error(
      "Repository source changed after preflight: workflow/spec.index",
    );
  }
  const expectedPaths = context.checkedSnapshot.discovery.specs
    .map(({ path }) => path)
    .sort(compareRepositoryText);
  const expected = expectedPaths.length ? `${expectedPaths.join("\n")}\n` : "";
  if ((await readFile(indexPath, "utf8")) !== expected) {
    throw new Error(
      "Repository source changed after preflight: workflow/spec.index",
    );
  }
}

function coordinatedMutationProposal<Result extends MutationResult>(
  context: RepositoryMutationContext,
  outcome: MutationOutcome<Result>,
): RepositoryMutationProposal<Result> {
  if (!isPreparedMutation(outcome)) return resultProposal(outcome);
  return {
    changes: outcome.changes,
    ...(outcome.dryRun === undefined ? {} : { dryRun: outcome.dryRun }),
    ...(outcome.transactionOptions === undefined
      ? {}
      : { transactionOptions: outcome.transactionOptions }),
    assertReadSnapshot: async () => {
      await assertCheckedSpecIndex(context);
      await outcome.assertReadSnapshot?.();
    },
    validate: outcome.validate,
    postcondition: outcome.postcondition,
  };
}

function checkedRepositoryFailure(
  context: RepositoryMutationContext,
): MutationResult {
  return {
    preview: [],
    diagnostics: mutationDiagnostics(
      context.checkedSnapshot.result.diagnostics,
    ),
    written: false,
  };
}

function mutationDiagnostics(
  diagnostics: readonly RepositoryDiagnostic[],
): MutationDiagnostic[] {
  return diagnostics.map(({ code, filePath, line, message, start, end }) => ({
    code,
    filePath,
    line,
    message,
    ...(start === undefined ? {} : { start }),
    ...(end === undefined ? {} : { end }),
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
  const reference = new RegExp(
    `${escapeRegExp(oldReference)}(?=$|[\\s,\\].])`,
    "g",
  );
  const lastDot = oldReference.lastIndexOf(".");
  const groupPrefix = oldReference.slice(0, lastDot + 1);
  const oldMember = oldReference.slice(lastDot + 1);
  const newMember = newReference.slice(newReference.lastIndexOf(".") + 1);
  const group = new RegExp(`${escapeRegExp(groupPrefix)}\\{([^{}]*)\\}`, "g");
  const groupMember = new RegExp(
    `(^|,)([\\t ]*)${escapeRegExp(oldMember)}(?=[\\t ]*(?:,|$))`,
    "g",
  );
  const edits = [...lineNumbers].flatMap((lineNumber) => {
    const span = sourceLineSpan(source, lineNumber);
    if (!span)
      throw new Error(`Cannot edit missing source line ${lineNumber}.`);
    const line = source.slice(span.start, span.end);
    const replacement = line
      .replace(reference, newReference)
      .replace(group, (_group, members: string) => {
        const updatedMembers = members.replace(
          groupMember,
          (_member, separator: string, spacing: string) =>
            `${separator}${spacing}${newMember}`,
        );
        return `${groupPrefix}{${updatedMembers}}`;
      });
    return replacement === line ? [] : [{ ...span, replacement }];
  });
  return applySourceEdits(source, edits);
}

function replaceLine(
  source: string,
  lineNumber: number,
  transform: (line: string) => string,
): string {
  const span = sourceLineSpan(source, lineNumber);
  if (!span) throw new Error(`Cannot edit missing source line ${lineNumber}.`);
  const line = source.slice(span.start, span.end);
  return applySourceEdits(source, [{ ...span, replacement: transform(line) }]);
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
      for (const reference of [...task.parent, ...task.blockedBy])
        record(path, reference);
    }
  }
  for (const { path, model } of discovery.epics) {
    for (const reference of model.blockedBy) record(path, reference);
  }
  return linesByPath;
}

function epicTaskReferenceLineNumbers(
  discovery: RepositoryDiscovery,
  epicId: string,
): Map<string, Set<number>> {
  const linesByPath = new Map<string, Set<number>>();
  const record = (path: string, reference: WorkflowTaskReference) => {
    if (reference.epicId !== epicId) return;
    const lines = linesByPath.get(path) ?? new Set<number>();
    lines.add(reference.line);
    linesByPath.set(path, lines);
  };
  for (const { path, model } of discovery.phases) {
    for (const task of model.tasks) {
      for (const reference of [...task.parent, ...task.blockedBy])
        record(path, reference);
    }
  }
  for (const { path, model } of discovery.epics) {
    for (const reference of model.blockedBy) record(path, reference);
  }
  return linesByPath;
}

function specTaskReferenceLines(
  model: SpecModel,
  epicId: string,
  taskId?: string,
): Set<number> {
  const lines = new Set<number>();
  for (const root of model.roots) {
    const field = /^derives_from\s+(.*)$/.exec(root.content.trim());
    if (!field) continue;
    const references = parseReferenceArray(field[1]!) ?? [];
    if (
      references.some(
        (reference) =>
          reference.artifactKind === "task" &&
          reference.artifactId === epicId &&
          (taskId === undefined || reference.objectId === taskId),
      )
    ) {
      lines.add(root.line);
    }
  }
  return lines;
}

function replaceEpicTaskNamespaceOnLines(
  source: string,
  lineNumbers: ReadonlySet<number>,
  oldEpicId: string,
  newEpicId: string,
): string {
  const oldPrefix = `@task.${oldEpicId}.`;
  const newPrefix = `@task.${newEpicId}.`;
  const edits = [...lineNumbers].flatMap((lineNumber) => {
    const span = sourceLineSpan(source, lineNumber);
    if (!span)
      throw new Error(`Cannot edit missing source line ${lineNumber}.`);
    const line = source.slice(span.start, span.end);
    const replacement = line.split(oldPrefix).join(newPrefix);
    return replacement === line ? [] : [{ ...span, replacement }];
  });
  return applySourceEdits(source, edits);
}

function planReferenceLineNumbers(
  discovery: RepositoryDiscovery,
  planId: string,
  objectId?: string,
): Map<string, Set<number>> {
  const linesByPath = new Map<string, Set<number>>();
  const record = (path: string, reference: WorkflowPlanReference) => {
    if (
      reference.planId !== planId ||
      (objectId && reference.objectId !== objectId)
    )
      return;
    const lines = linesByPath.get(path) ?? new Set<number>();
    lines.add(reference.line);
    linesByPath.set(path, lines);
  };
  for (const { path, model } of discovery.phases) {
    for (const task of model.tasks) {
      for (const reference of [...task.derivesFrom, ...task.satisfies])
        record(path, reference);
    }
  }
  for (const { path, model } of discovery.epics) {
    for (const reference of model.derivesFrom) record(path, reference);
  }
  for (const { path, model } of discovery.specs) {
    for (const line of specPlanReferenceLines(model, planId, objectId)) {
      const lines = linesByPath.get(path) ?? new Set<number>();
      lines.add(line);
      linesByPath.set(path, lines);
    }
  }
  return linesByPath;
}

function specPlanReferenceLines(
  model: SpecModel,
  planId: string,
  objectId?: string,
): Set<number> {
  const lines = new Set<number>();
  for (const root of model.roots) {
    const field = /^derives_from\s+(.*)$/.exec(root.content.trim());
    if (!field) continue;
    const references = parseReferenceArray(field[1]!) ?? [];
    if (
      references.some(
        (reference) =>
          reference.artifactKind === "plan" &&
          reference.artifactId === planId &&
          (!objectId || reference.objectId === objectId),
      )
    ) {
      lines.add(root.line);
    }
  }
  return lines;
}

async function markdownSpecModels(
  rootDirectory: string,
  sourceSnapshot?: RepositorySourceSnapshot,
  observer?: MutationArtifactCodecObserver,
): Promise<CapturedMarkdownSpec[]> {
  const root = resolve(rootDirectory);
  const files = sourceSnapshot?.files ?? (await listRepositoryFiles(root));
  const contents = new Map<string, string>();
  for (const file of files) {
    if (extname(file.path) !== ".md") continue;
    const source = sourceSnapshot
      ? sourceSnapshot.contents.get(file.path)!
      : await readFile(file.absolutePath, "utf8");
    contents.set(file.path, source);
  }
  return markdownSpecModelsFromContents(contents, observer);
}

function markdownSpecModelsFromContents(
  contents: ReadonlyMap<string, string>,
  observer?: MutationArtifactCodecObserver,
): CapturedMarkdownSpec[] {
  const results: CapturedMarkdownSpec[] = [];
  for (const [path, source] of contents) {
    if (extname(path) !== ".md" || !/^```spec[ \t]*$/m.test(source)) continue;
    const parsed = analyzeMarkdownSpec(source, path, observer);
    const diagnostics = parsed.diagnostics.filter(
      ({ severity }) => severity === "error",
    );
    if (diagnostics.length > 0) {
      throw new MarkdownSpecDiagnosticsError(
        diagnostics.map(({ code, filePath, line, message, start, end }) => ({
          code,
          filePath: filePath ?? path,
          line,
          message,
          ...(start === undefined ? {} : { start }),
          ...(end === undefined ? {} : { end }),
        })),
      );
    }
    results.push({ path, source, model: parsed.model });
  }
  return results;
}

export interface CapturedMarkdownSpec {
  readonly path: string;
  readonly source: string;
  readonly model: SpecModel;
}

export interface TombstoneCleanupSources {
  /** Original captured bytes for every repository source candidate. */
  readonly contents: ReadonlyMap<string, string>;
  /** Markdown Specs already parsed from the captured bytes, when available. */
  readonly markdownSpecs?: readonly CapturedMarkdownSpec[];
}

export interface TombstoneCleanupProposal {
  /** Discovery after the prior proposed changes, before cleanup edits. */
  readonly discovery: RepositoryDiscovery;
  /** Consolidated prior changes and cleanup edits, each guarded by captured bytes. */
  readonly changes: readonly FileChange[];
  readonly removedTaskCount: number;
}

function analyzeMarkdownSpec(
  source: string,
  filePath: string,
  observer?: MutationArtifactCodecObserver,
) {
  const document = parseDocument(
    source,
    "markdown",
    observer?.onLayoutParse
      ? () => observer.onLayoutParse?.("spec")
      : undefined,
  );
  const specObserver: SpecArtifactCodecObserver = {
    filePath,
    ...(observer?.onSchemaDecode
      ? { onSchemaDecode: () => observer.onSchemaDecode?.("spec") }
      : {}),
  };
  return analyzeSpecDocument(document, specObserver);
}

function taskAddress(epicId: string, taskId: string): string {
  return `${epicId}\u0000${taskId}`;
}

function taskReferenceAddress(
  reference: unknown,
): { readonly epicId: string; readonly taskId: string } | undefined {
  if (
    typeof reference !== "object" ||
    reference === null ||
    !("kind" in reference) ||
    reference.kind !== "task" ||
    !("epicId" in reference) ||
    typeof reference.epicId !== "string" ||
    !("taskId" in reference) ||
    typeof reference.taskId !== "string"
  ) {
    return undefined;
  }
  return { epicId: reference.epicId, taskId: reference.taskId };
}

function incomingTaskReferenceSources(
  discovery: RepositoryDiscovery,
): Map<string, Set<string | null>> {
  const sourcesByTarget = new Map<string, Set<string | null>>();
  const add = (
    epicId: string,
    taskId: string | undefined,
    source: string | null,
  ) => {
    if (!taskId) return;
    const target = taskAddress(epicId, taskId);
    const sources = sourcesByTarget.get(target) ?? new Set<string | null>();
    sources.add(source);
    sourcesByTarget.set(target, sources);
  };
  for (const { model } of discovery.phases) {
    for (const task of model.tasks) {
      const source = taskAddress(model.epicId, task.id);
      for (const reference of [
        ...task.parent,
        ...task.blockedBy,
        ...task.derivesFrom,
        ...task.satisfies,
      ]) {
        const target = taskReferenceAddress(reference);
        if (target) add(target.epicId, target.taskId, source);
      }
    }
  }
  for (const { model } of discovery.epics) {
    for (const reference of [...model.blockedBy, ...model.derivesFrom]) {
      const target = taskReferenceAddress(reference);
      if (target) add(target.epicId, target.taskId, null);
    }
  }
  for (const link of epicNoteLinks(discovery)) {
    const target = /^@task\.([^.]+)\.([^.]+)$/.exec(link.target);
    if (link.kind === "record" && target) add(target[1]!, target[2], null);
  }
  for (const { model } of discovery.specs) {
    for (const root of model.roots) {
      const field = /^derives_from\s+(.*)$/.exec(root.content.trim());
      if (!field) continue;
      for (const reference of parseReferenceArray(field[1]!) ?? []) {
        if (reference.artifactKind === "task") {
          add(reference.artifactId, reference.objectId, null);
        }
      }
    }
  }
  return sourcesByTarget;
}

function removeTaskRecords(
  source: string,
  model: PhaseTasksModel,
  taskIds: ReadonlySet<string>,
): string {
  const tasks = [...model.tasks].sort((left, right) => left.line - right.line);
  const physicalLineCount = source.split("\n").length;
  const edits = tasks.flatMap((task, index) => {
    if (!taskIds.has(task.id)) return [];
    const start = sourceLineSpan(source, task.line);
    if (!start)
      throw new Error(`Cannot find task ${task.id} in ${model.filePath}.`);
    let lastRecordLine = (tasks[index + 1]?.line ?? physicalLineCount + 1) - 1;
    while (lastRecordLine >= task.line) {
      const line = sourceLineSpan(source, lastRecordLine);
      if (!line) {
        lastRecordLine -= 1;
        continue;
      }
      if (source.slice(line.start, line.end).trim()) break;
      lastRecordLine -= 1;
    }
    if (lastRecordLine < task.line) {
      throw new Error(
        `Cannot find task record boundary for ${task.id} in ${model.filePath}.`,
      );
    }
    const lastContent = sourceLineSpan(source, lastRecordLine);
    if (!lastContent)
      throw new Error(`Cannot find final task line for ${task.id}.`);
    const newline = source.indexOf("\n", lastContent.end);
    return [
      {
        start: start.start,
        end: newline < 0 ? source.length : newline + 1,
        replacement: "",
      },
    ];
  });
  return applySourceEdits(source, edits);
}

class MarkdownSpecDiagnosticsError extends Error {
  constructor(readonly diagnostics: readonly MutationDiagnostic[]) {
    super(
      diagnostics
        .map(
          ({ code, filePath, line, message }) =>
            `${filePath}:${line} ${code}: ${message}`,
        )
        .join("\n"),
    );
    this.name = "MarkdownSpecDiagnosticsError";
  }
}

function markdownFailureDiagnostics(error: unknown): MutationDiagnostic[] {
  if (error instanceof MarkdownSpecDiagnosticsError)
    return [...error.diagnostics];
  const message = error instanceof Error ? error.message : String(error);
  return [{ code: "MARKDOWN_SPEC_INVALID", filePath: "", line: 1, message }];
}

function isRepositorySnapshotDrift(error: unknown): error is Error {
  if (!(error instanceof Error)) return false;
  return (
    error.message === "Repository source inventory changed after preflight." ||
    error.message.startsWith("Repository source changed after preflight: ")
  );
}

function repositorySnapshotDiagnostics(error: unknown): MutationDiagnostic[] {
  const message = error instanceof Error ? error.message : String(error);
  const changedPath = /^Repository source changed after preflight: (.*)$/.exec(
    message,
  )?.[1];
  return [
    {
      code: "REPOSITORY_SOURCE_CHANGED",
      filePath: changedPath ?? "",
      line: 1,
      message,
    },
  ];
}

function addFileChange(
  changes: Map<string, FileChange>,
  path: string,
  before: string,
  after: string,
): void {
  if (before !== after)
    changes.set(path, { path, expected: before, content: after });
}

interface ProseMentionRewrite {
  readonly pattern: RegExp;
  readonly replacement: string;
  readonly paths?: (path: string) => boolean;
}

const proseMentionEnd = {
  word: "(?![A-Za-z0-9_-])",
  namespace: "(?=\\.|(?![A-Za-z0-9_-]))",
  prefix: "",
} as const;

function proseMention(
  target: string,
  end: keyof typeof proseMentionEnd = "word",
): RegExp {
  return new RegExp(
    `(?<![\\w@\\\\])${escapeRegExp(target)}${proseMentionEnd[end]}`,
    "g",
  );
}

function rewriteProseMentions(
  changes: Map<string, FileChange>,
  snapshot: RepositorySourceSnapshot,
  rewrites: readonly ProseMentionRewrite[],
): void {
  const paths = new Set([
    ...snapshot.contents.keys(),
    ...[...changes.values()]
      .filter(({ expected }) => expected === null)
      .map(({ path }) => path),
  ]);
  for (const path of paths) {
    if (!/\.(?:plan|task|spec)$/.test(path)) continue;
    const change = changes.get(path);
    if (change && change.content === null) continue;
    const before = snapshot.contents.get(path);
    const current = change?.content ?? before;
    if (current === undefined || current === null) continue;
    const next = rewrites.reduce(
      (text, rewrite) =>
        rewrite.paths && !rewrite.paths(path)
          ? text
          : replaceInProse(text, rewrite.pattern, rewrite.replacement),
      current,
    );
    if (next === current) continue;
    if (change) changes.set(path, { ...change, content: next });
    else addFileChange(changes, path, before!, next);
  }
}

function sourceSnapshotContent(
  snapshot: RepositorySourceSnapshot,
  path: string,
): string {
  const content = snapshot.contents.get(path);
  if (content === undefined)
    throw new Error(`Repository source changed after preflight: ${path}`);
  return content;
}

function diagnosticsFromWorkflowArtifact(
  filePath: string,
  diagnostics: readonly {
    code: string;
    line: number;
    message: string;
    start?: number;
    end?: number;
  }[],
): RepositoryDiagnostic[] {
  return diagnostics.map(({ code, line, message, start, end }) => ({
    code,
    filePath,
    line,
    message,
    ...(start === undefined ? {} : { start }),
    ...(end === undefined ? {} : { end }),
  }));
}

function replaceProposedArtifacts(
  discovery: RepositoryDiscovery,
  changes: ReadonlyMap<string, FileChange>,
  markdownSpecs: readonly {
    readonly path: string;
    readonly model: SpecModel;
  }[],
  observer?: MutationArtifactCodecObserver,
): RepositoryDiscovery {
  const plans: DiscoveredArtifact<PlanModel>[] = [];
  const seenPlanPaths = new Set<string>();
  for (const artifact of discovery.plans) {
    seenPlanPaths.add(artifact.path);
    const change = changes.get(artifact.path);
    if (change?.content === null) continue;
    if (change?.content === undefined) {
      plans.push(artifact);
    } else {
      const parsed = analyzePlanArtifact(
        change.content,
        artifact.path,
        observer,
      );
      plans.push({
        path: artifact.path,
        model: parsed.model,
        diagnostics: diagnosticsFromWorkflowArtifact(
          artifact.path,
          parsed.diagnostics,
        ),
      });
    }
  }
  for (const change of changes.values()) {
    if (
      change.content === null ||
      !change.path.startsWith("workflow/plans/") ||
      !change.path.endsWith(".plan") ||
      seenPlanPaths.has(change.path)
    ) {
      continue;
    }
    const parsed = analyzePlanArtifact(change.content, change.path, observer);
    plans.push({
      path: change.path,
      model: parsed.model,
      diagnostics: diagnosticsFromWorkflowArtifact(
        change.path,
        parsed.diagnostics,
      ),
    });
  }
  const phases: DiscoveredArtifact<PhaseTasksModel>[] = [];
  const seenPhasePaths = new Set<string>();
  for (const artifact of discovery.phases) {
    seenPhasePaths.add(artifact.path);
    const change = changes.get(artifact.path);
    if (change?.content === null) continue;
    if (change === undefined) {
      phases.push(artifact);
      continue;
    }
    const parsed = analyzePhaseTasksArtifact(
      change.content,
      artifact.path,
      observer,
    );
    phases.push({
      path: artifact.path,
      model: parsed.model,
      diagnostics: diagnosticsFromWorkflowArtifact(
        artifact.path,
        parsed.diagnostics,
      ),
    });
  }
  for (const change of changes.values()) {
    if (
      change.content === null ||
      !change.path.startsWith("workflow/tasks/") ||
      !change.path.endsWith(".task") ||
      workflowTaskFileKind(change.path) !== "phase-tasks" ||
      seenPhasePaths.has(change.path)
    ) {
      continue;
    }
    const parsed = analyzePhaseTasksArtifact(
      change.content,
      change.path,
      observer,
    );
    phases.push({
      path: change.path,
      model: parsed.model,
      diagnostics: diagnosticsFromWorkflowArtifact(
        change.path,
        parsed.diagnostics,
      ),
    });
  }
  const epics: DiscoveredArtifact<EpicModel>[] = [];
  const seenEpicPaths = new Set<string>();
  for (const artifact of discovery.epics) {
    seenEpicPaths.add(artifact.path);
    const change = changes.get(artifact.path);
    if (change?.content === null) continue;
    if (change === undefined) {
      epics.push(artifact);
      continue;
    }
    const parsed = analyzeEpicArtifact(change.content, artifact.path, observer);
    epics.push({
      path: artifact.path,
      model: parsed.model,
      diagnostics: diagnosticsFromWorkflowArtifact(
        artifact.path,
        parsed.diagnostics,
      ),
    });
  }
  for (const change of changes.values()) {
    if (
      change.content === null ||
      !change.path.startsWith("workflow/tasks/") ||
      workflowTaskFileKind(change.path) !== "epic" ||
      seenEpicPaths.has(change.path)
    ) {
      continue;
    }
    const parsed = analyzeEpicArtifact(change.content, change.path, observer);
    epics.push({
      path: change.path,
      model: parsed.model,
      diagnostics: diagnosticsFromWorkflowArtifact(
        change.path,
        parsed.diagnostics,
      ),
    });
  }
  const specs: DiscoveredArtifact<SpecModel>[] = [];
  for (const artifact of discovery.specs) {
    const change = changes.get(artifact.path);
    if (change === undefined) {
      specs.push(artifact);
      continue;
    }
    if (change.content === null) continue;
    const parsed = analyzeSpecArtifact(change.content, {
      filePath: artifact.path,
      ...observer,
    });
    specs.push({
      path: artifact.path,
      model: parsed.model,
      diagnostics: parsed.diagnostics.map(
        ({ code, line, message, start, end }) => ({
          code,
          filePath: artifact.path,
          line,
          message,
          ...(start === undefined ? {} : { start }),
          ...(end === undefined ? {} : { end }),
        }),
      ),
    });
  }
  for (const artifact of markdownSpecs) {
    const change = changes.get(artifact.path);
    if (change === undefined) {
      specs.push({
        path: artifact.path,
        model: artifact.model,
        diagnostics: [],
      });
      continue;
    }
    if (change.content === null) continue;
    const parsed = analyzeMarkdownSpec(change.content, artifact.path, observer);
    specs.push({
      path: artifact.path,
      model: parsed.model,
      diagnostics: parsed.diagnostics.map(
        ({ code, line, message, start, end }) => ({
          code,
          filePath: artifact.path,
          line,
          message,
          ...(start === undefined ? {} : { start }),
          ...(end === undefined ? {} : { end }),
        }),
      ),
    });
  }
  const logs: DiscoveredArtifact<EpicLogModel>[] = [];
  const seenLogPaths = new Set<string>();
  for (const artifact of discovery.logs) {
    seenLogPaths.add(artifact.path);
    const change = changes.get(artifact.path);
    if (change?.content === null) continue;
    if (change === undefined) {
      logs.push(artifact);
      continue;
    }
    logs.push(proposedLog(artifact.path, change.content, observer));
  }
  for (const change of changes.values()) {
    if (
      change.content === null ||
      !change.path.startsWith("workflow/tasks/") ||
      workflowTaskFileKind(change.path) !== "epic-log" ||
      seenLogPaths.has(change.path)
    )
      continue;
    logs.push(proposedLog(change.path, change.content, observer));
  }
  return { ...discovery, plans, phases, epics, logs, specs };
}

function proposedLog(
  path: string,
  content: string,
  observer?: MutationArtifactCodecObserver,
): DiscoveredArtifact<EpicLogModel> {
  const parsed = analyzeEpicLogArtifact(content, path, observer);
  return {
    path,
    model: parsed.model,
    source: content,
    diagnostics: diagnosticsFromWorkflowArtifact(path, parsed.diagnostics),
  };
}

class TombstoneCleanupEditError extends Error {
  constructor(
    readonly filePath: string,
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = "TombstoneCleanupEditError";
  }
}

/**
 * Build cleanup edits against one captured source view and an optional prior proposal.
 * The function reads no files and returns one original-byte-guarded change per path.
 */
export function buildTombstoneCleanupProposal(
  discovery: RepositoryDiscovery,
  sources: TombstoneCleanupSources,
  priorChanges: readonly FileChange[] = [],
): TombstoneCleanupProposal {
  const priorByPath = new Map<string, FileChange>();
  for (const change of priorChanges) {
    if (priorByPath.has(change.path)) {
      throw new Error(`Duplicate prior mutation change: ${change.path}`);
    }
    const captured = sources.contents.has(change.path)
      ? sources.contents.get(change.path)!
      : null;
    if (change.expected !== captured) {
      throw new Error(
        `Prior mutation precondition does not match captured source: ${change.path}`,
      );
    }
    priorByPath.set(change.path, change);
  }

  const proposedDiscovery = replaceProposedArtifacts(
    discovery,
    priorByPath,
    sources.markdownSpecs ?? markdownSpecModelsFromContents(sources.contents),
  );
  const incoming = incomingTaskReferenceSources(proposedDiscovery);
  const cleanupCandidates = new Map<
    string,
    {
      readonly path: string;
      readonly task: PhaseTasksModel["tasks"][number];
    }
  >();
  for (const { path, model } of proposedDiscovery.phases) {
    for (const task of model.tasks) {
      if (
        task.status === "tombstone" &&
        task.cleanupWhenUnreferenced === true
      ) {
        cleanupCandidates.set(taskAddress(model.epicId, task.id), {
          path,
          task,
        });
      }
    }
  }

  // Resolve cleanup cascades from leaves inward. Non-candidate tasks and external
  // artifacts remain live reference sources and keep their targets in place.
  const removed = new Set<string>();
  let madeProgress = true;
  while (madeProgress) {
    madeProgress = false;
    for (const address of cleanupCandidates.keys()) {
      if (removed.has(address)) continue;
      const references = incoming.get(address) ?? new Set<string | null>();
      const hasLiveIncoming = [...references].some(
        (source) => source === null || !removed.has(source),
      );
      if (!hasLiveIncoming) {
        removed.add(address);
        madeProgress = true;
      }
    }
  }

  const changes = new Map(priorByPath);
  const taskIdsByPath = new Map<string, Set<string>>();
  for (const address of removed) {
    const candidate = cleanupCandidates.get(address)!;
    const taskIds = taskIdsByPath.get(candidate.path) ?? new Set<string>();
    taskIds.add(candidate.task.id);
    taskIdsByPath.set(candidate.path, taskIds);
  }

  for (const [path, taskIds] of taskIdsByPath) {
    const artifact = proposedDiscovery.phases.find(
      (phase) => phase.path === path,
    );
    const original = sources.contents.get(path);
    const prior = priorByPath.get(path);
    const source = prior ? prior.content : original;
    if (!artifact || source === undefined || source === null) {
      throw new TombstoneCleanupEditError(
        path,
        new Error(`Cannot find captured phase source for ${path}.`),
      );
    }
    try {
      const content = removeTaskRecords(source, artifact.model, taskIds);
      const expected = original ?? null;
      if (content === expected) {
        changes.delete(path);
      } else {
        changes.set(path, {
          ...(prior ?? { path, expected }),
          path,
          expected,
          content,
        });
      }
    } catch (error) {
      throw new TombstoneCleanupEditError(path, error);
    }
  }

  return {
    discovery: proposedDiscovery,
    changes: [...changes.values()].sort((left, right) =>
      compareRepositoryText(left.path, right.path),
    ),
    removedTaskCount: removed.size,
  };
}

async function renamePlanId(
  rootDirectory: string,
  discovery: RepositoryDiscovery,
  sourceSnapshot: RepositorySourceSnapshot,
  request: PlanRenameRequest,
  observer?: MutationArtifactCodecObserver,
): Promise<MutationOutcome> {
  const identityPattern = /^[A-Za-z][A-Za-z0-9_-]*$/;
  if (
    !identityPattern.test(request.newId) ||
    request.oldId === request.newId ||
    discovery.plans.filter(({ model }) => model.id === request.oldId).length !==
      1
  ) {
    return {
      preview: [],
      diagnostics: [
        {
          code: "INVALID_PLAN_RENAME",
          filePath: `workflow/plans/${request.oldId}.plan`,
          line: 1,
          message:
            "Plan rename requires one existing Plan and a different valid Plan ID.",
        },
      ],
      written: false,
    };
  }
  if (request.oldId.toLowerCase() === request.newId.toLowerCase()) {
    return {
      preview: [],
      diagnostics: [
        {
          code: "CASE_ONLY_PLAN_RENAME",
          filePath: `workflow/plans/${request.oldId}.plan`,
          line: 1,
          message:
            "Case-only Plan ID renames are unsupported because repository filesystems may be case-insensitive.",
        },
      ],
      written: false,
    };
  }
  if (discovery.plans.some(({ model }) => model.id === request.newId)) {
    return {
      preview: [],
      diagnostics: [
        {
          code: "PLAN_RENAME_COLLISION",
          filePath: `workflow/plans/${request.oldId}.plan`,
          line: 1,
          message: `Plan ID ${request.newId} already exists.`,
        },
      ],
      written: false,
    };
  }

  const target = discovery.plans.find(
    ({ model }) => model.id === request.oldId,
  )!;
  const root = resolve(rootDirectory);
  const source = sourceSnapshotContent(sourceSnapshot, target.path);
  const sourceMode = (await lstat(join(root, target.path))).mode & 0o777;
  const movedSource = replaceLine(source, target.model.line, (line) =>
    line.replace(
      new RegExp(`^(\\s*plan\\s+)${escapeRegExp(request.oldId)}(?=\\s*$)`),
      `$1${request.newId}`,
    ),
  );
  const changes = new Map<string, FileChange>();
  const nextPath = posix.join(
    posix.dirname(target.path),
    `${request.newId}.plan`,
  );
  changes.set(target.path, {
    path: target.path,
    expected: source,
    content: null,
  });
  changes.set(nextPath, {
    path: nextPath,
    expected: null,
    content: movedSource,
    mode: sourceMode,
  });

  const oldReference = `@plan.${request.oldId}`;
  const newReference = `@plan.${request.newId}`;
  const referenceLines = planReferenceLineNumbers(discovery, request.oldId);
  const markdownSpecs = await markdownSpecModels(
    rootDirectory,
    sourceSnapshot,
    observer,
  );
  for (const document of markdownSpecs) {
    const lines = specPlanReferenceLines(document.model, request.oldId);
    if (lines.size > 0) referenceLines.set(document.path, lines);
  }
  for (const [filePath, lines] of referenceLines) {
    const markdown = markdownSpecs.find(({ path }) => path === filePath);
    const current =
      markdown?.source ?? sourceSnapshotContent(sourceSnapshot, filePath);
    addFileChange(
      changes,
      filePath,
      current,
      replaceReferencesOnLines(current, lines, oldReference, newReference),
    );
  }
  rewriteProseMentions(changes, sourceSnapshot, [
    {
      pattern: proseMention(oldReference, "namespace"),
      replacement: newReference,
    },
  ]);

  return {
    changes: [...changes.values()],
    dryRun: request.dryRun,
    validate: async () => {
      const proposed = replaceProposedArtifacts(
        discovery,
        changes,
        markdownSpecs,
        observer,
      );
      const diagnostics = validateRepository(proposed);
      if (diagnostics.length > 0)
        throw new ProposedMutationValidationError(diagnostics);
    },
    postcondition: async (_context, transaction) => ({
      ...transaction,
      diagnostics: [],
      written: transaction.written,
    }),
  };
}

async function renamePlanObjectId(
  rootDirectory: string,
  discovery: RepositoryDiscovery,
  sourceSnapshot: RepositorySourceSnapshot,
  request: PlanObjectRenameRequest,
  observer?: MutationArtifactCodecObserver,
): Promise<MutationOutcome> {
  const plans = discovery.plans.filter(
    ({ model }) => model.id === request.planId,
  );
  const planArtifact = plans[0];
  const objectIdPattern = /^[ODCQV]\d+$/;
  if (
    plans.length !== 1 ||
    !objectIdPattern.test(request.oldId) ||
    !objectIdPattern.test(request.newId) ||
    request.oldId[0] !== request.newId[0] ||
    request.oldId === request.newId
  ) {
    return {
      preview: [],
      diagnostics: [
        {
          code: "INVALID_PLAN_OBJECT_RENAME",
          filePath: `workflow/plans/${request.planId}.plan`,
          line: 1,
          message:
            "Plan object rename requires a different ID with the same O/D/C/Q/V kind.",
        },
      ],
      written: false,
    };
  }
  const model = planArtifact!.model;
  const objects = [
    ...model.outcomes,
    ...model.decisions,
    ...model.constraints,
    ...model.questions,
    ...model.verification,
  ];
  const matchingObjects = objects.filter(({ id }) => id === request.oldId);
  if (matchingObjects.length !== 1) {
    return {
      preview: [],
      diagnostics: [
        {
          code: "PLAN_OBJECT_RENAME_TARGET",
          filePath: planArtifact!.path,
          line: 1,
          message: `Expected one @plan.${request.planId}.${request.oldId}; found ${matchingObjects.length}.`,
        },
      ],
      written: false,
    };
  }
  if (objects.some(({ id }) => id === request.newId)) {
    return {
      preview: [],
      diagnostics: [
        {
          code: "PLAN_OBJECT_RENAME_COLLISION",
          filePath: planArtifact!.path,
          line: 1,
          message: `Plan object ID ${request.newId} already exists in Plan ${request.planId}.`,
        },
      ],
      written: false,
    };
  }

  const source = sourceSnapshotContent(sourceSnapshot, planArtifact!.path);
  const object = matchingObjects[0]!;
  const updatedPlan = replaceLine(source, object.line, (line) =>
    line.replace(
      new RegExp(`^(\\s*)${escapeRegExp(request.oldId)}(?=\\s+)`),
      `$1${request.newId}`,
    ),
  );
  const changes = new Map<string, FileChange>();
  addFileChange(changes, planArtifact!.path, source, updatedPlan);

  const oldReference = `@plan.${request.planId}.${request.oldId}`;
  const newReference = `@plan.${request.planId}.${request.newId}`;
  const referenceLines = planReferenceLineNumbers(
    discovery,
    request.planId,
    request.oldId,
  );
  const markdownSpecs = await markdownSpecModels(
    rootDirectory,
    sourceSnapshot,
    observer,
  );
  for (const document of markdownSpecs) {
    const lines = specPlanReferenceLines(
      document.model,
      request.planId,
      request.oldId,
    );
    if (lines.size > 0) referenceLines.set(document.path, lines);
  }
  for (const [filePath, lines] of referenceLines) {
    const markdown = markdownSpecs.find(({ path }) => path === filePath);
    const current =
      markdown?.source ?? sourceSnapshotContent(sourceSnapshot, filePath);
    addFileChange(
      changes,
      filePath,
      current,
      replaceReferencesOnLines(current, lines, oldReference, newReference),
    );
  }
  rewriteProseMentions(changes, sourceSnapshot, [
    { pattern: proseMention(oldReference), replacement: newReference },
    {
      pattern: proseMention(`@${request.oldId}`),
      replacement: `@${request.newId}`,
      paths: (path) => path === planArtifact!.path,
    },
  ]);

  return {
    changes: [...changes.values()],
    dryRun: request.dryRun,
    validate: async () => {
      const proposed = replaceProposedArtifacts(
        discovery,
        changes,
        markdownSpecs,
        observer,
      );
      const diagnostics = validateRepository(proposed);
      if (diagnostics.length > 0)
        throw new ProposedMutationValidationError(diagnostics);
    },
    postcondition: async (_context, transaction) => ({
      ...transaction,
      diagnostics: [],
      written: transaction.written,
    }),
  };
}

async function renameEpicId(
  rootDirectory: string,
  discovery: RepositoryDiscovery,
  sourceSnapshot: RepositorySourceSnapshot,
  request: EpicRenameRequest,
  observer?: MutationArtifactCodecObserver,
): Promise<MutationOutcome> {
  const identityPattern = /^[A-Za-z][A-Za-z0-9_-]*$/;
  const sourceEpics = discovery.epics.filter(
    ({ model }) => model.id === request.oldId,
  );
  const filePath = epicFilePath(request.oldId);
  if (
    !identityPattern.test(request.newId) ||
    request.oldId === request.newId ||
    sourceEpics.length !== 1
  ) {
    return {
      preview: [],
      diagnostics: [
        {
          code: "INVALID_EPIC_RENAME",
          filePath,
          line: 1,
          message:
            "Epic rename requires one existing Epic and a different valid Epic ID.",
        },
      ],
      written: false,
    };
  }
  if (request.oldId.toLowerCase() === request.newId.toLowerCase()) {
    return {
      preview: [],
      diagnostics: [
        {
          code: "CASE_ONLY_EPIC_RENAME",
          filePath,
          line: sourceEpics[0]!.model.line,
          message:
            "Case-only Epic ID renames are unsupported because repository filesystems may be case-insensitive.",
        },
      ],
      written: false,
    };
  }
  if (discovery.epics.some(({ model }) => model.id === request.newId)) {
    return {
      preview: [],
      diagnostics: [
        {
          code: "EPIC_RENAME_COLLISION",
          filePath,
          line: sourceEpics[0]!.model.line,
          message: `Epic ID ${request.newId} already exists.`,
        },
      ],
      written: false,
    };
  }

  const root = resolve(rootDirectory);
  const sourceDirectoryRelative = `workflow/tasks/${request.oldId}`;
  const destinationDirectoryRelative = `workflow/tasks/${request.newId}`;
  const sourceDirectory = join(root, sourceDirectoryRelative);
  const destinationDirectory = join(root, destinationDirectoryRelative);
  let sourceDirectoryMode: number | undefined;
  try {
    const sourceDetails = await lstat(sourceDirectory);
    if (sourceDetails.isSymbolicLink() || !sourceDetails.isDirectory()) {
      throw new Error("Epic source path is not a real directory.");
    }
    sourceDirectoryMode = sourceDetails.mode & 0o777;
  } catch (error) {
    return {
      preview: [],
      diagnostics: [
        {
          code: "EPIC_RENAME_SOURCE_PATH",
          filePath,
          line: sourceEpics[0]!.model.line,
          message:
            error instanceof Error
              ? error.message
              : "Epic source directory is unavailable.",
        },
      ],
      written: false,
    };
  }
  try {
    await lstat(destinationDirectory);
    return {
      preview: [],
      diagnostics: [
        {
          code: "EPIC_RENAME_DESTINATION_EXISTS",
          filePath: epicFilePath(request.newId),
          line: 1,
          message: `Destination directory ${destinationDirectoryRelative} already exists.`,
        },
      ],
      written: false,
    };
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
      throw error;
  }

  const sourcePhases = discovery.phases.filter(
    ({ model }) => model.epicId === request.oldId,
  );
  const movedArtifacts: {
    readonly path: string;
    readonly model: EpicModel | EpicLogModel | PhaseTasksModel;
    readonly kind: "epic" | "log" | "phase";
  }[] = [
    ...sourceEpics.map((artifact) => ({ ...artifact, kind: "epic" as const })),
    ...discovery.logs
      .filter(({ model }) => model.epicId === request.oldId)
      .map((artifact) => ({ ...artifact, kind: "log" as const })),
    ...sourcePhases.map((artifact) => ({
      ...artifact,
      kind: "phase" as const,
    })),
  ];
  const expectedNames = new Set(
    movedArtifacts.map(({ path }) => basename(path)),
  );
  const directoryEntries = await readdir(sourceDirectory, {
    withFileTypes: true,
  });
  if (
    directoryEntries.length !== expectedNames.size ||
    directoryEntries.some(
      (entry) => !entry.isFile() || !expectedNames.has(entry.name),
    )
  ) {
    return {
      preview: [],
      diagnostics: [
        {
          code: "EPIC_RENAME_UNSUPPORTED_ENTRY",
          filePath: sourceDirectoryRelative,
          line: 1,
          message:
            "Epic rename requires every source-directory entry to be a discovered regular workflow task file.",
        },
      ],
      written: false,
    };
  }

  const changes = new Map<string, FileChange>();
  const referencesByPath = epicTaskReferenceLineNumbers(
    discovery,
    request.oldId,
  );
  const movedPaths = new Set(movedArtifacts.map(({ path }) => path));
  for (const artifact of movedArtifacts) {
    const source = sourceSnapshotContent(sourceSnapshot, artifact.path);
    const details = await lstat(join(root, artifact.path));
    if (details.isSymbolicLink() || !details.isFile()) {
      return {
        preview: [],
        diagnostics: [
          {
            code: "EPIC_RENAME_SOURCE_FILE",
            filePath: artifact.path,
            line: artifact.model.line,
            message: "Epic rename requires regular source task files.",
          },
        ],
        written: false,
      };
    }
    let updated = replaceEpicTaskNamespaceOnLines(
      source,
      referencesByPath.get(artifact.path) ?? new Set(),
      request.oldId,
      request.newId,
    );
    if (artifact.kind !== "phase") {
      updated = replaceLine(updated, artifact.model.line, (line) => {
        const header = new RegExp(
          `^(\\s*${artifact.kind}\\s+)${escapeRegExp(request.oldId)}(?=\\s*$)`,
        );
        if (!header.test(line))
          throw new Error(
            `Could not find ${artifact.kind === "epic" ? "Epic" : "log"} header ${request.oldId}.`,
          );
        return line.replace(header, `$1${request.newId}`);
      });
    }
    const destinationPath = artifact.path.replace(
      `${sourceDirectoryRelative}/`,
      `${destinationDirectoryRelative}/`,
    );
    changes.set(artifact.path, {
      path: artifact.path,
      expected: source,
      content: null,
    });
    changes.set(destinationPath, {
      path: destinationPath,
      expected: null,
      content: updated,
      mode: details.mode & 0o777,
    });
  }

  for (const [artifactPath, lines] of referencesByPath) {
    if (movedPaths.has(artifactPath)) continue;
    const source = sourceSnapshotContent(sourceSnapshot, artifactPath);
    addFileChange(
      changes,
      artifactPath,
      source,
      replaceEpicTaskNamespaceOnLines(
        source,
        lines,
        request.oldId,
        request.newId,
      ),
    );
  }
  for (const artifact of discovery.specs) {
    const lines = specTaskReferenceLines(artifact.model, request.oldId);
    if (lines.size === 0) continue;
    const source = sourceSnapshotContent(sourceSnapshot, artifact.path);
    addFileChange(
      changes,
      artifact.path,
      source,
      replaceEpicTaskNamespaceOnLines(
        source,
        lines,
        request.oldId,
        request.newId,
      ),
    );
  }
  const markdownSpecs = await markdownSpecModels(
    rootDirectory,
    sourceSnapshot,
    observer,
  );
  for (const document of markdownSpecs) {
    const lines = specTaskReferenceLines(document.model, request.oldId);
    if (lines.size === 0) continue;
    addFileChange(
      changes,
      document.path,
      document.source,
      replaceEpicTaskNamespaceOnLines(
        document.source,
        lines,
        request.oldId,
        request.newId,
      ),
    );
  }
  rewriteProseMentions(changes, sourceSnapshot, [
    {
      pattern: proseMention(`@task.${request.oldId}.`, "prefix"),
      replacement: `@task.${request.newId}.`,
    },
    {
      pattern: proseMention(`@epic.${request.oldId}`),
      replacement: `@epic.${request.newId}`,
    },
  ]);

  return {
    changes: [...changes.values()],
    dryRun: request.dryRun,
    transactionOptions: {
      createDirectories: [destinationDirectoryRelative],
      createDirectoryMode: sourceDirectoryMode,
      temporarilyWritableDirectory: {
        path: sourceDirectoryRelative,
        expectedMode: sourceDirectoryMode!,
      },
    },
    validate: async () => {
      const proposed = replaceProposedArtifacts(
        discovery,
        changes,
        markdownSpecs,
        observer,
      );
      const diagnostics = validateRepository(proposed);
      if (diagnostics.length > 0)
        throw new ProposedMutationValidationError(diagnostics);
    },
    postcondition: async (_context, transaction) => {
      if (!transaction.written)
        return { ...transaction, diagnostics: [], written: false };
      const cleanupWarnings = [...transaction.cleanupWarnings];
      try {
        await rmdir(sourceDirectory);
      } catch (error) {
        cleanupWarnings.push(
          `Could not remove old Epic directory ${sourceDirectoryRelative}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return {
        ...transaction,
        diagnostics: [],
        written: true,
        ...(cleanupWarnings.length > 0 ? { cleanupWarnings } : {}),
      };
    },
  };
}

async function renamePhaseId(
  rootDirectory: string,
  discovery: RepositoryDiscovery,
  sourceSnapshot: RepositorySourceSnapshot,
  request: PhaseRenameRequest,
  observer?: MutationArtifactCodecObserver,
): Promise<MutationOutcome> {
  const identityPattern = /^P\d+(?:[A-Za-z]\d*)*$/;
  const sourcePhases = discovery.phases.filter(
    ({ model }) =>
      model.epicId === request.epicId && model.id === request.oldId,
  );
  const sourcePath = `workflow/tasks/${request.epicId}/${request.oldId}.task`;
  if (
    !identityPattern.test(request.oldId) ||
    !identityPattern.test(request.newId) ||
    request.oldId === request.newId ||
    sourcePhases.length !== 1
  ) {
    return {
      preview: [],
      diagnostics: [
        {
          code: "INVALID_PHASE_RENAME",
          filePath: sourcePath,
          line: sourcePhases[0]?.model.line ?? 1,
          message:
            "Phase rename requires one existing phase and a different valid P-prefixed ID.",
        },
      ],
      written: false,
    };
  }
  if (request.oldId.toLowerCase() === request.newId.toLowerCase()) {
    return {
      preview: [],
      diagnostics: [
        {
          code: "CASE_ONLY_PHASE_RENAME",
          filePath: sourcePath,
          line: sourcePhases[0]!.model.line,
          message:
            "Case-only phase ID renames are unsupported because repository filesystems may be case-insensitive.",
        },
      ],
      written: false,
    };
  }
  if (
    discovery.phases.some(
      ({ model }) =>
        model.epicId === request.epicId && model.id === request.newId,
    )
  ) {
    return {
      preview: [],
      diagnostics: [
        {
          code: "PHASE_RENAME_COLLISION",
          filePath: sourcePath,
          line: sourcePhases[0]!.model.line,
          message: `Phase ID ${request.newId} already exists in Epic ${request.epicId}.`,
        },
      ],
      written: false,
    };
  }

  const root = resolve(rootDirectory);
  const sourceAbsolutePath = join(root, sourcePath);
  const destinationPath = `workflow/tasks/${request.epicId}/${request.newId}.task`;
  const destinationAbsolutePath = join(root, destinationPath);
  let sourceMode: number;
  try {
    const details = await lstat(sourceAbsolutePath);
    if (details.isSymbolicLink() || !details.isFile()) {
      throw new Error("Phase source path is not a regular file.");
    }
    sourceMode = details.mode & 0o777;
  } catch (error) {
    return {
      preview: [],
      diagnostics: [
        {
          code: "PHASE_RENAME_SOURCE_PATH",
          filePath: sourcePath,
          line: sourcePhases[0]!.model.line,
          message:
            error instanceof Error
              ? error.message
              : "Phase source file is unavailable.",
        },
      ],
      written: false,
    };
  }
  try {
    await lstat(destinationAbsolutePath);
    return {
      preview: [],
      diagnostics: [
        {
          code: "PHASE_RENAME_COLLISION",
          filePath: destinationPath,
          line: 1,
          message: `Destination phase file ${destinationPath} already exists.`,
        },
      ],
      written: false,
    };
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
      throw error;
  }

  const source = sourceSnapshotContent(sourceSnapshot, sourcePath);
  const phase = sourcePhases[0]!;
  const updated = replaceLine(source, phase.model.line, (line) => {
    const header = new RegExp(
      `^(\\s*phase\\s+)${escapeRegExp(request.oldId)}(?=\\s*$)`,
    );
    if (!header.test(line))
      throw new Error(`Could not find phase header ${request.oldId}.`);
    return line.replace(header, `$1${request.newId}`);
  });
  const changes = new Map<string, FileChange>();
  changes.set(sourcePath, {
    path: sourcePath,
    expected: source,
    content: null,
  });
  changes.set(destinationPath, {
    path: destinationPath,
    expected: null,
    content: updated,
    mode: sourceMode,
  });

  // The create side of this path move is not in the current discovery snapshot; include it in
  // replaceProposedArtifacts so validation checks the new header against the new filename.
  return {
    changes: [...changes.values()],
    dryRun: request.dryRun,
    validate: async () => {
      const proposed = replaceProposedArtifacts(
        discovery,
        changes,
        [],
        observer,
      );
      const diagnostics = validateRepository(proposed);
      if (diagnostics.length > 0)
        throw new ProposedMutationValidationError(diagnostics);
    },
    postcondition: async (_context, transaction) => ({
      ...transaction,
      diagnostics: [],
      written: transaction.written,
    }),
  };
}

async function renameLogicalIdUnlocked(
  rootDirectory: string,
  request: LogicalIdRenameRequest,
  context: RepositoryMutationContext,
  observer?: MutationArtifactCodecObserver,
): Promise<MutationOutcome> {
  const discovery = context.checkedSnapshot.discovery;
  if (request.kind === "plan")
    return renamePlanId(
      rootDirectory,
      discovery,
      context.sourceSnapshot,
      request,
      observer,
    );
  if (request.kind === "plan-object")
    return renamePlanObjectId(
      rootDirectory,
      discovery,
      context.sourceSnapshot,
      request,
      observer,
    );
  if (request.kind === "epic")
    return renameEpicId(
      rootDirectory,
      discovery,
      context.sourceSnapshot,
      request,
      observer,
    );
  if (request.kind === "phase")
    return renamePhaseId(
      rootDirectory,
      discovery,
      context.sourceSnapshot,
      request,
      observer,
    );
  if (
    !/^T\d+(?:[A-Za-z]\d*)*$/.test(request.newId) ||
    request.oldId === request.newId
  ) {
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
      ? model.tasks
          .filter((task) => task.id === request.oldId)
          .map((task) => ({ path, task }))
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
      model.epicId === request.epicId &&
      model.tasks.some((task) => task.id === request.newId),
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
  const referenceLines = taskReferenceLineNumbers(
    discovery,
    request.epicId,
    request.oldId,
  );
  const changes = new Map<string, FileChange>();
  for (const filePath of new Set([
    matchingTasks[0]!.path,
    ...referenceLines.keys(),
  ])) {
    const source = sourceSnapshotContent(context.sourceSnapshot, filePath);
    const lines = new Set(referenceLines.get(filePath) ?? []);
    if (filePath === matchingTasks[0]!.path)
      lines.add(matchingTasks[0]!.task.line);
    const next = replaceReferencesOnLines(
      source,
      lines,
      oldReference,
      newReference,
    );
    const withHeading =
      filePath === matchingTasks[0]!.path
        ? replaceTaskHeading(
            next,
            matchingTasks[0]!.task.line,
            request.oldId,
            request.newId,
          )
        : next;
    addFileChange(changes, filePath, source, withHeading);
  }

  for (const artifact of discovery.specs) {
    const lines = specTaskReferenceLines(
      artifact.model,
      request.epicId,
      request.oldId,
    );
    if (lines.size === 0) continue;
    const source = sourceSnapshotContent(context.sourceSnapshot, artifact.path);
    addFileChange(
      changes,
      artifact.path,
      source,
      replaceReferencesOnLines(source, lines, oldReference, newReference),
    );
  }

  const markdownSpecs = await markdownSpecModels(
    rootDirectory,
    context.sourceSnapshot,
    observer,
  );
  for (const document of markdownSpecs) {
    const lines = specTaskReferenceLines(
      document.model,
      request.epicId,
      request.oldId,
    );
    if (lines.size === 0) continue;
    addFileChange(
      changes,
      document.path,
      document.source,
      replaceReferencesOnLines(
        document.source,
        lines,
        oldReference,
        newReference,
      ),
    );
  }
  rewriteProseMentions(changes, context.sourceSnapshot, [
    { pattern: proseMention(oldReference), replacement: newReference },
    {
      pattern: proseMention(`@${request.oldId}`),
      replacement: `@${request.newId}`,
      paths: (path) => path.startsWith(`workflow/tasks/${request.epicId}/`),
    },
  ]);

  return {
    changes: [...changes.values()],
    dryRun: request.dryRun,
    validate: async () => {
      const proposed = replaceProposedArtifacts(
        discovery,
        changes,
        markdownSpecs,
        observer,
      );
      const diagnostics = validateRepository(proposed);
      if (diagnostics.length > 0)
        throw new ProposedMutationValidationError(diagnostics);
    },
    postcondition: async (_context, transaction) => ({
      ...transaction,
      diagnostics: [],
      written: transaction.written,
    }),
  };
}

export function renameLogicalId(
  rootDirectory: string,
  request: LogicalIdRenameRequest,
  observer?: MutationArtifactCodecObserver,
): Promise<MutationResult> {
  return executeRepositoryMutation(
    rootDirectory,
    async (context) => {
      const outcome = context.checkedSnapshot.result.ok
        ? await renameLogicalIdUnlocked(
            rootDirectory,
            request,
            context,
            observer,
          )
        : checkedRepositoryFailure(context);
      return coordinatedMutationProposal(context, outcome);
    },
    observer ? { observer } : {},
  ).catch((error: unknown) => {
    if (error instanceof ProposedMutationValidationError) {
      return {
        preview: [],
        diagnostics: mutationDiagnostics(error.diagnostics),
        written: false,
      };
    }
    throw error;
  });
}

/**
 * Remove only cleanup-marked tombstones with no incoming typed task references.
 * All repository and reference validation completes before one atomic file transaction.
 */
async function cleanupTombstonesUnlocked(
  rootDirectory: string,
  options: CleanupTombstoneOptions,
  context: RepositoryMutationContext,
): Promise<MutationOutcome<CleanupMutationResult>> {
  const repositorySnapshot = context.sourceSnapshot;
  const discovery = context.checkedSnapshot.discovery;
  let markdownSpecs: Awaited<ReturnType<typeof markdownSpecModels>>;
  try {
    markdownSpecs = await markdownSpecModels(
      rootDirectory,
      repositorySnapshot,
      options.observer,
    );
  } catch (error) {
    return {
      preview: [],
      diagnostics: markdownFailureDiagnostics(error),
      written: false,
    };
  }

  const sourceSnapshot = replaceProposedArtifacts(
    discovery,
    new Map(),
    markdownSpecs,
  );
  const sourceDiagnostics = validateRepository(sourceSnapshot);
  if (sourceDiagnostics.length > 0) {
    return {
      preview: [],
      diagnostics: mutationDiagnostics(sourceDiagnostics),
      written: false,
    };
  }

  let cleanupProposal: TombstoneCleanupProposal;
  try {
    cleanupProposal = buildTombstoneCleanupProposal(discovery, {
      contents: repositorySnapshot.contents,
      markdownSpecs,
    });
  } catch (error) {
    if (error instanceof TombstoneCleanupEditError) {
      return {
        preview: [],
        diagnostics: [
          {
            code: "TOMBSTONE_CLEANUP_EDIT",
            filePath: error.filePath,
            line: 1,
            message: error.message,
          },
        ],
        written: false,
      };
    }
    throw error;
  }

  if (cleanupProposal.removedTaskCount === 0)
    return {
      preview: [],
      diagnostics: [],
      written: false,
      removedTaskCount: 0,
    };
  const changes = new Map(
    cleanupProposal.changes.map((change) => [change.path, change]),
  );

  return {
    changes: cleanupProposal.changes,
    dryRun: options.dryRun,
    validate: async () => {
      const proposed = replaceProposedArtifacts(
        discovery,
        changes,
        markdownSpecs,
      );
      const diagnostics = validateRepository(proposed);
      if (diagnostics.length > 0)
        throw new ProposedMutationValidationError(diagnostics);
    },
    postcondition: async (_context, transaction) => ({
      ...transaction,
      diagnostics: [],
      written: transaction.written,
      removedTaskCount: cleanupProposal.removedTaskCount,
    }),
  };
}

export interface CleanupTombstoneOptions {
  readonly dryRun?: boolean;
  readonly observer?: MutationArtifactCodecObserver;
}

export function cleanupTombstones(
  rootDirectory: string,
  options: CleanupTombstoneOptions = {},
): Promise<CleanupMutationResult> {
  let transactionApplied = false;
  const observer: MutationArtifactCodecObserver = {
    ...options.observer,
    onStage: (stage) => {
      if (stage === "transaction-applied") transactionApplied = true;
      options.observer?.onStage?.(stage);
    },
  };
  const observedOptions = { ...options, observer };
  return executeRepositoryMutation(
    rootDirectory,
    async (context) => {
      const outcome = context.checkedSnapshot.result.ok
        ? await cleanupTombstonesUnlocked(
            rootDirectory,
            observedOptions,
            context,
          )
        : checkedRepositoryFailure(context);
      return coordinatedMutationProposal(context, outcome);
    },
    { observer },
  ).catch((error: unknown) => {
    if (transactionApplied) throw error;
    if (error instanceof ProposedMutationValidationError) {
      return {
        preview: [],
        diagnostics: mutationDiagnostics(error.diagnostics),
        written: false,
      };
    }
    if (isRepositorySnapshotDrift(error)) {
      return {
        preview: [],
        diagnostics: repositorySnapshotDiagnostics(error),
        written: false,
      };
    }
    throw error;
  });
}

function replaceTaskHeading(
  source: string,
  lineNumber: number,
  oldId: string,
  newId: string,
): string {
  return replaceLine(source, lineNumber, (line) => {
    if (line.trim() !== oldId)
      throw new Error(
        `Could not find task heading ${oldId} at line ${lineNumber}.`,
      );
    const indentation = /^\s*/.exec(line)![0];
    const trailing = /\s*$/.exec(line)![0];
    return `${indentation}${newId}${trailing}`;
  });
}
