import {
  RECORDS_DIR,
  configureRecordsDir,
  isRecordSourcePath,
} from "./records-dir.js";
import { isPrunedDirectory } from "./repository-path-policy.js";
export { isPrunedDirectory } from "./repository-path-policy.js";
import { lstat, readFile, readdir, realpath, stat } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import type { FileChange } from "./file-transaction.js";
import { compareRepositoryText } from "./repository-order.js";
import {
  analyzeWorkflowArtifactForDiscovery,
  type WorkflowArtifactCodecObserver,
} from "./workflow-codec-analysis.js";
import {
  type EpicLogModel,
  type EpicModel,
  type PhaseTasksModel,
  type PlanModel,
  workflowTaskFileKind,
} from "./workflow-artifacts.js";
import type { SpecModel } from "./spec-model.js";
import { parseMarkdownRecord, type MarkdownModel } from "./markdown-records.js";

export type RepositoryArtifactCodecObserver = WorkflowArtifactCodecObserver;

/** The Markdown documents of a discovery; empty for a hand-built one that has none. */
export function documentsOf(
  discovery: RepositoryDiscovery,
): readonly DiscoveredArtifact<MarkdownModel>[] {
  return discovery.documents ?? [];
}

/** Discovery options; the default copies every model so callers may freeze the result. */
export interface RepositoryDiscoveryOptions {
  readonly copyModels?: boolean;
}

export interface RepositoryDiagnostic {
  readonly code: string;
  readonly filePath: string;
  readonly line: number;
  readonly message: string;
  readonly start?: number;
  readonly end?: number;
}

export interface DiscoveredArtifact<T> {
  readonly path: string;
  readonly model: T;
  /** The file's text, for locating the physical line of each prose link. Absent in hand-built discoveries. */
  readonly source?: string;
  readonly diagnostics: readonly RepositoryDiagnostic[];
}

export interface RepositoryDiscovery {
  readonly plans: readonly DiscoveredArtifact<PlanModel>[];
  readonly epics: readonly DiscoveredArtifact<EpicModel>[];
  /** Epic logs (`<records>/tasks/<ID>/log.task`): the notes of their Epic. */
  readonly logs: readonly DiscoveredArtifact<EpicLogModel>[];
  readonly phases: readonly DiscoveredArtifact<PhaseTasksModel>[];
  readonly specs: readonly DiscoveredArtifact<SpecModel>[];
  /**
   * Markdown files under the records folder; the model holds frontmatter and tagged items. Hand-built
   * discoveries may leave it out: read it with `documentsOf`.
   */
  readonly documents?: readonly DiscoveredArtifact<MarkdownModel>[];
}

export interface RepositoryFile {
  readonly absolutePath: string;
  readonly path: string;
}

/** Exact bytes and candidate paths used to parse one repository snapshot. */
const repositorySourceSnapshotBrand: unique symbol = Symbol(
  "RepositorySourceSnapshot",
);

export interface RepositorySourceSnapshot {
  readonly [repositorySourceSnapshotBrand]: true;
  readonly files: readonly RepositoryFile[];
  readonly contents: ReadonlyMap<string, string>;
}

interface RegisteredRepositorySourceSnapshot {
  readonly root: string;
  readonly pathRoot: string;
  readonly snapshot: RepositorySourceSnapshot;
  readonly filesByPath: ReadonlyMap<string, RepositoryFile>;
}

const registeredSourceSnapshots = new WeakMap<
  object,
  RegisteredRepositorySourceSnapshot
>();

function isNodeError(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

async function repositoryFiles(root: string): Promise<RepositoryFile[]> {
  const files: RepositoryFile[] = [];

  async function visit(
    absoluteDirectory: string,
    relativeDirectory: string,
  ): Promise<void> {
    const entries = await readdir(absoluteDirectory, { withFileTypes: true });
    entries.sort((left, right) => compareRepositoryText(left.name, right.name));
    for (const entry of entries) {
      const relativePath = relativeDirectory
        ? `${relativeDirectory}/${entry.name}`
        : entry.name;
      const absolutePath = join(absoluteDirectory, entry.name);
      if (entry.isSymbolicLink()) {
        // File symlinks are valid candidates. A symlink to a directory is never traversed.
        let target;
        try {
          target = await stat(absolutePath);
        } catch (error) {
          if (isNodeError(error, "ENOENT")) continue;
          throw error;
        }
        if (target.isFile()) files.push({ absolutePath, path: relativePath });
        continue;
      }
      if (entry.isDirectory()) {
        if (!isPrunedDirectory(relativePath))
          await visit(absolutePath, relativePath);
      } else if (entry.isFile()) {
        files.push({ absolutePath, path: relativePath });
      }
    }
  }

  // Only the records folder is read; nothing else in the repository is ever scanned.
  const recordsRoot = join(root, ...RECORDS_DIR.split("/"));
  try {
    const details = await lstat(recordsRoot);
    if (details.isDirectory() && !details.isSymbolicLink())
      await visit(recordsRoot, RECORDS_DIR);
  } catch (error) {
    if (!isNodeError(error, "ENOENT") && !isNodeError(error, "ENOTDIR"))
      throw error;
  }
  return files.sort((left, right) =>
    compareRepositoryText(left.path, right.path),
  );
}

/** List repository files using the same symlink and pruned-directory policy as discovery. */
export async function listRepositoryFiles(
  rootDirectory: string,
): Promise<readonly RepositoryFile[]> {
  const root = resolve(rootDirectory);
  configureRecordsDir(root);
  const rootDetails = await lstat(root);
  if (rootDetails.isSymbolicLink() || !rootDetails.isDirectory()) {
    throw new Error(
      `Repository root must be a real directory: ${rootDirectory}`,
    );
  }
  return repositoryFiles(root);
}

function isSourceCandidate(path: string): boolean {
  return !isPrunedDirectory(path) && isRecordSourcePath(path);
}

function canonicalCandidatePath(root: string, path: string): string {
  if (
    !path ||
    path.includes("\\") ||
    path.startsWith("/") ||
    path
      .split("/")
      .some((segment) => !segment || segment === "." || segment === "..") ||
    !isSourceCandidate(path)
  ) {
    throw new Error(
      `Expected a canonical repository source candidate: ${path}`,
    );
  }
  return resolve(root, ...path.split("/"));
}

function immutableContents(
  contents: Map<string, string>,
): ReadonlyMap<string, string> {
  let proxy: Map<string, string>;
  proxy = new Proxy(contents, {
    get(target, property) {
      if (property === "valueOf") return () => proxy;
      if (property === "set" || property === "delete" || property === "clear") {
        return () => {
          throw new TypeError("Repository source snapshots are immutable.");
        };
      }
      if (property === "forEach") {
        return (
          callback: (
            value: string,
            key: string,
            map: ReadonlyMap<string, string>,
          ) => void,
          thisArg?: unknown,
        ) =>
          target.forEach((value, key) =>
            callback.call(thisArg, value, key, proxy),
          );
      }
      const member = Reflect.get(target, property, target) as unknown;
      return typeof member === "function" ? member.bind(target) : member;
    },
    set: () => false,
    defineProperty: () => false,
    deleteProperty: () => false,
  });
  return Object.freeze(proxy);
}

function registerSourceSnapshot(
  root: string,
  pathRoot: string,
  files: readonly RepositoryFile[],
  contents: ReadonlyMap<string, string>,
): RepositorySourceSnapshot {
  const snapshot = Object.freeze({
    [repositorySourceSnapshotBrand]: true as const,
    files: Object.freeze(files.map((file) => Object.freeze({ ...file }))),
    contents,
  }) as RepositorySourceSnapshot;
  registeredSourceSnapshots.set(snapshot, {
    root,
    pathRoot,
    snapshot,
    filesByPath: new Map(snapshot.files.map((file) => [file.path, file])),
  });
  return snapshot;
}

async function registeredSnapshot(
  rootDirectory: string,
  candidate: RepositorySourceSnapshot,
): Promise<RegisteredRepositorySourceSnapshot> {
  const registered =
    typeof candidate === "object" && candidate !== null
      ? registeredSourceSnapshots.get(candidate)
      : undefined;
  if (!registered) {
    throw new TypeError(
      "Repository source snapshot was not captured by this process.",
    );
  }
  const root = await realpath(resolve(rootDirectory));
  if (registered.root !== root) {
    throw new Error("Repository source snapshot belongs to another root.");
  }
  return registered;
}

async function registeredSourceSnapshot(
  rootDirectory: string,
  candidate: RepositorySourceSnapshot,
): Promise<RepositorySourceSnapshot> {
  return (await registeredSnapshot(rootDirectory, candidate)).snapshot;
}

/** Capture all bytes that can declare or reference a repository artifact. */
export async function captureRepositorySourceSnapshot(
  rootDirectory: string,
): Promise<RepositorySourceSnapshot> {
  const root = resolve(rootDirectory);
  const files = (await listRepositoryFiles(root)).filter(({ path }) =>
    isSourceCandidate(path),
  );
  const canonicalRoot = await realpath(root);
  const contents = new Map<string, string>();
  for (const file of files)
    contents.set(file.path, await readFile(file.absolutePath, "utf8"));
  return registerSourceSnapshot(
    canonicalRoot,
    root,
    files,
    immutableContents(contents),
  );
}

/** Overlay one repository-owned source candidate while retaining captured bytes for every other path. */
export async function overlayRepositorySourceSnapshot(
  rootDirectory: string,
  snapshot: RepositorySourceSnapshot,
  path: string,
  content: string,
): Promise<RepositorySourceSnapshot> {
  const root = resolve(rootDirectory);
  const registered = await registeredSnapshot(root, snapshot);
  const captured = registered.snapshot;
  const absolutePath = canonicalCandidatePath(registered.pathRoot, path);
  const existing = registered.filesByPath.get(path);
  if (existing && existing.absolutePath !== absolutePath) {
    throw new Error(`Non-canonical repository source path: ${path}`);
  }
  const files = existing
    ? captured.files.map((file) =>
        file.path === path ? { ...file, absolutePath } : file,
      )
    : [...captured.files, { path, absolutePath }].sort((left, right) =>
        compareRepositoryText(left.path, right.path),
      );
  const contents = new Map(captured.contents);
  contents.set(path, content);
  return registerSourceSnapshot(
    registered.root,
    registered.pathRoot,
    files,
    immutableContents(contents),
  );
}

/** Remove one source candidate from a captured repository snapshot. */
export async function removeRepositorySourceSnapshot(
  rootDirectory: string,
  snapshot: RepositorySourceSnapshot,
  path: string,
): Promise<RepositorySourceSnapshot> {
  const root = resolve(rootDirectory);
  const registered = await registeredSnapshot(root, snapshot);
  const captured = registered.snapshot;
  const absolutePath = canonicalCandidatePath(registered.pathRoot, path);
  const existing = registered.filesByPath.get(path);
  if (!existing) return captured;
  if (existing.absolutePath !== absolutePath) {
    throw new Error(`Non-canonical repository source path: ${path}`);
  }
  const contents = new Map(captured.contents);
  contents.delete(path);
  return registerSourceSnapshot(
    registered.root,
    registered.pathRoot,
    captured.files.filter((file) => file.path !== path),
    immutableContents(contents),
  );
}

/** Fail if artifact bytes or the artifact-candidate inventory changed after capture. */
export async function assertRepositorySourceSnapshot(
  rootDirectory: string,
  snapshot: RepositorySourceSnapshot,
  mutablePaths: ReadonlySet<string> = new Set(),
): Promise<void> {
  const root = resolve(rootDirectory);
  snapshot = await registeredSourceSnapshot(root, snapshot);
  const currentFiles = (await listRepositoryFiles(root)).filter(({ path }) =>
    isSourceCandidate(path),
  );
  const expectedPaths = snapshot.files.map(({ path }) => path);
  const currentPaths = currentFiles.map(({ path }) => path);
  if (
    expectedPaths.length !== currentPaths.length ||
    expectedPaths.some((path, index) => path !== currentPaths[index])
  ) {
    throw new Error("Repository source inventory changed after preflight.");
  }
  for (const file of currentFiles) {
    if (mutablePaths.has(file.path)) continue;
    const expected = snapshot.contents.get(file.path);
    const actual = await readFile(file.absolutePath, "utf8");
    if (actual !== expected) {
      throw new Error(
        `Repository source changed after preflight: ${file.path}`,
      );
    }
  }
}

/**
 * Fail if a source candidate changed outside a transaction's declared proposal.
 * A target may be at either its captured bytes or proposed bytes while the guarded
 * transaction is installing it; created and deleted candidates may be absent during
 * their corresponding transaction window. All unrelated candidate paths and bytes
 * remain fixed to the captured snapshot.
 */
export async function assertRepositorySourceChanges(
  rootDirectory: string,
  snapshot: RepositorySourceSnapshot,
  changes: readonly FileChange[],
): Promise<void> {
  const root = resolve(rootDirectory);
  snapshot = await registeredSourceSnapshot(root, snapshot);
  const sourceChanges = new Map<string, FileChange>();
  for (const change of changes) {
    if (!isSourceCandidate(change.path)) continue;
    if (sourceChanges.has(change.path))
      throw new Error(`Duplicate repository source mutation: ${change.path}`);
    sourceChanges.set(change.path, change);
    const expected = snapshot.contents.get(change.path) ?? null;
    if (change.expected !== expected) {
      throw new Error(
        `Mutation precondition does not match source snapshot: ${change.path}`,
      );
    }
  }

  const currentFiles = (await listRepositoryFiles(root)).filter(({ path }) =>
    isSourceCandidate(path),
  );
  const currentByPath = new Map(currentFiles.map((file) => [file.path, file]));
  const capturedPaths = new Set(snapshot.files.map(({ path }) => path));
  for (const path of currentByPath.keys()) {
    if (capturedPaths.has(path)) continue;
    const change = sourceChanges.get(path);
    if (!change || change.expected !== null || change.content === null) {
      throw new Error("Repository source inventory changed after preflight.");
    }
  }

  for (const file of snapshot.files) {
    const change = sourceChanges.get(file.path);
    const current = currentByPath.get(file.path);
    if (!change) {
      if (!current) {
        throw new Error("Repository source inventory changed after preflight.");
      }
      const actual = await readFile(current.absolutePath, "utf8");
      if (actual !== snapshot.contents.get(file.path)) {
        throw new Error(
          `Repository source changed after preflight: ${file.path}`,
        );
      }
      continue;
    }

    if (!current) {
      if (change.content !== null) {
        throw new Error("Repository source inventory changed after preflight.");
      }
      continue;
    }
    const actual = await readFile(current.absolutePath, "utf8");
    const original = snapshot.contents.get(file.path)!;
    if (actual !== original && actual !== change.content) {
      throw new Error(
        `Repository source changed after preflight: ${file.path}`,
      );
    }
  }

  for (const [path, change] of sourceChanges) {
    if (capturedPaths.has(path)) continue;
    const current = currentByPath.get(path);
    if (!current) continue;
    const actual = await readFile(current.absolutePath, "utf8");
    if (actual !== change.content) {
      throw new Error(`Repository source changed after preflight: ${path}`);
    }
  }
}

function toRepositoryDiagnostics(
  filePath: string,
  diagnostics: readonly {
    readonly code: string;
    readonly line: number;
    readonly message: string;
    readonly start?: number;
    readonly end?: number;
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

/** Models decoded for one check are not shared with any cache, so copying them is only needed when they will be frozen. */
function ownModel<T>(model: T, copy: boolean): T {
  return copy ? (copyCodecModel(model) as T) : model;
}

function copyCodecModel<T>(value: T, seen = new WeakMap<object, object>()): T {
  if (typeof value !== "object" || value === null) return value;
  const prior = seen.get(value);
  if (prior) return prior as T;
  if (Array.isArray(value)) {
    const copy: unknown[] = [];
    seen.set(value, copy);
    for (const item of value) copy.push(copyCodecModel(item, seen));
    return copy as T;
  }
  if (value instanceof Map) {
    const copy = new Map<unknown, unknown>();
    seen.set(value, copy);
    for (const [key, item] of value)
      copy.set(copyCodecModel(key, seen), copyCodecModel(item, seen));
    return copy as T;
  }
  if (value instanceof Set) {
    const copy = new Set<unknown>();
    seen.set(value, copy);
    for (const item of value) copy.add(copyCodecModel(item, seen));
    return copy as T;
  }
  const copy = Object.create(Object.getPrototypeOf(value)) as Record<
    PropertyKey,
    unknown
  >;
  seen.set(value, copy);
  for (const key of Reflect.ownKeys(value)) {
    copy[key] = copyCodecModel(Reflect.get(value, key), seen);
  }
  return copy as T;
}

function discoverSpec(
  file: RepositoryFile,
  source: string,
  observer: RepositoryArtifactCodecObserver | undefined,
  copyModels: boolean,
): DiscoveredArtifact<SpecModel> {
  const analysis = analyzeWorkflowArtifactForDiscovery(
    file.path,
    source,
    observer,
    pathToFileURL(resolve(file.absolutePath)).toString(),
  );
  if (analysis.artifactKind !== "spec")
    throw new Error(`Expected a Spec codec projection for ${file.path}.`);
  const diagnostics: RepositoryDiagnostic[] = [
    ...analysis.layout.syntaxIssues.map((issue) => ({
      code: issue.kind === "lexer" ? "SYNTAX_LEXER" : "SYNTAX_PARSER",
      filePath: file.path,
      line: issue.line,
      message: issue.message,
    })),
    ...analysis.diagnostics.map(({ code, line, message, start, end }) => ({
      code,
      filePath: file.path,
      line,
      message,
      ...(start === undefined ? {} : { start }),
      ...(end === undefined ? {} : { end }),
    })),
  ];
  return {
    path: file.path,
    model: ownModel(analysis.model, copyModels) as SpecModel,
    diagnostics,
  };
}

/** Parse one Markdown file into a discovered document. */
export function discoverDocument(
  path: string,
  source: string,
): DiscoveredArtifact<MarkdownModel> {
  const { model, findings } = parseMarkdownRecord(source);
  return {
    path,
    model,
    source,
    diagnostics: findings.map(({ code, line, message }) => ({
      code,
      filePath: path,
      line,
      message,
    })),
  };
}

export async function discoverRepository(
  rootDirectory: string,
  sourceSnapshot?: RepositorySourceSnapshot,
  observer?: RepositoryArtifactCodecObserver,
  options: RepositoryDiscoveryOptions = {},
): Promise<RepositoryDiscovery> {
  return discoverRepositoryInternal(
    rootDirectory,
    sourceSnapshot,
    observer,
    undefined,
    options,
  );
}

/** @internal Recheck a proposal while reusing only same-root, byte-identical artifacts. */
export async function discoverRepositoryWithCheckedSnapshotReuse(
  rootDirectory: string,
  sourceSnapshot: RepositorySourceSnapshot,
  previousSourceSnapshot: RepositorySourceSnapshot,
  previousDiscovery: RepositoryDiscovery,
  observer?: RepositoryArtifactCodecObserver,
): Promise<RepositoryDiscovery> {
  const root = resolve(rootDirectory);
  const candidate = await registeredSnapshot(root, sourceSnapshot);
  const previous =
    typeof previousSourceSnapshot === "object" &&
    previousSourceSnapshot !== null
      ? registeredSourceSnapshots.get(previousSourceSnapshot)
      : undefined;
  const reuse =
    previous?.root === candidate.root
      ? {
          sourceSnapshot: await registeredSourceSnapshot(
            root,
            previousSourceSnapshot,
          ),
          discovery: previousDiscovery,
        }
      : undefined;
  return discoverRepositoryInternal(root, candidate.snapshot, observer, reuse);
}

/** Parse only changed source candidates, leaving snapshot assembly to the caller. */
export async function discoverRepositoryPaths(
  rootDirectory: string,
  sourceSnapshot: RepositorySourceSnapshot,
  paths: readonly string[],
  observer?: RepositoryArtifactCodecObserver,
): Promise<RepositoryDiscovery> {
  const root = resolve(rootDirectory);
  const registered = await registeredSnapshot(root, sourceSnapshot);
  const files = [...new Set(paths)]
    .flatMap((path) => {
      const file = registered.filesByPath.get(path);
      return file ? [file] : [];
    })
    .sort((left, right) => compareRepositoryText(left.path, right.path));
  const contents = new Map<string, string>();
  for (const file of files) {
    const content = registered.snapshot.contents.get(file.path);
    if (content === undefined)
      throw new Error(
        `Repository source snapshot is missing bytes: ${file.path}`,
      );
    contents.set(file.path, content);
  }
  const changedSnapshot = registerSourceSnapshot(
    registered.root,
    registered.pathRoot,
    files,
    immutableContents(contents),
  );
  return discoverRepositoryInternal(root, changedSnapshot, observer);
}

interface ReusableRepositoryDiscovery {
  readonly sourceSnapshot: RepositorySourceSnapshot;
  readonly discovery: RepositoryDiscovery;
}

async function discoverRepositoryInternal(
  rootDirectory: string,
  sourceSnapshot?: RepositorySourceSnapshot,
  observer?: RepositoryArtifactCodecObserver,
  reuse?: ReusableRepositoryDiscovery,
  options: RepositoryDiscoveryOptions = {},
): Promise<RepositoryDiscovery> {
  const copyModels = options.copyModels ?? true;
  const root = resolve(rootDirectory);
  const rootDetails = await lstat(root);
  if (rootDetails.isSymbolicLink() || !rootDetails.isDirectory()) {
    throw new Error(
      `Repository root must be a real directory: ${rootDirectory}`,
    );
  }
  if (sourceSnapshot) {
    sourceSnapshot = await registeredSourceSnapshot(root, sourceSnapshot);
  }

  const plans: DiscoveredArtifact<PlanModel>[] = [];
  const epics: DiscoveredArtifact<EpicModel>[] = [];
  const logs: DiscoveredArtifact<EpicLogModel>[] = [];
  const phases: DiscoveredArtifact<PhaseTasksModel>[] = [];
  const specs: DiscoveredArtifact<SpecModel>[] = [];
  const documents: DiscoveredArtifact<MarkdownModel>[] = [];

  const reusableDocuments = new Map(
    (reuse ? documentsOf(reuse.discovery) : []).map((artifact) => [
      artifact.path,
      artifact,
    ]),
  );
  const reusableLogs = new Map(
    (reuse?.discovery.logs ?? []).map((artifact) => [artifact.path, artifact]),
  );
  const reusablePlans = new Map(
    (reuse?.discovery.plans ?? []).map((artifact) => [artifact.path, artifact]),
  );
  const reusableEpics = new Map(
    (reuse?.discovery.epics ?? []).map((artifact) => [artifact.path, artifact]),
  );
  const reusablePhases = new Map(
    (reuse?.discovery.phases ?? []).map((artifact) => [
      artifact.path,
      artifact,
    ]),
  );
  const reusableSpecs = new Map(
    (reuse?.discovery.specs ?? []).map((artifact) => [artifact.path, artifact]),
  );

  function reusedArtifact<T>(
    file: RepositoryFile,
    source: string,
    artifacts: ReadonlyMap<string, DiscoveredArtifact<T>>,
  ): DiscoveredArtifact<T> | undefined {
    if (reuse?.sourceSnapshot.contents.get(file.path) !== source) return;
    return artifacts.get(file.path);
  }

  for (const file of sourceSnapshot?.files ?? (await repositoryFiles(root))) {
    const readSource = async () =>
      sourceSnapshot
        ? sourceSnapshot.contents.get(file.path)!
        : await readFile(file.absolutePath, "utf8");
    if (extname(file.path) === ".md") {
      const source = await readSource();
      documents.push(
        reusedArtifact(file, source, reusableDocuments) ??
          discoverDocument(file.path, source),
      );
      continue;
    }
    if (extname(file.path) === ".spec") {
      const source = await readSource();
      specs.push(
        reusedArtifact(file, source, reusableSpecs) ??
          discoverSpec(file, source, observer, copyModels),
      );
      continue;
    }

    if (
      file.path.startsWith(`${RECORDS_DIR}/plans/`) &&
      extname(file.path) === ".plan"
    ) {
      const source = await readSource();
      const reused = reusedArtifact(file, source, reusablePlans);
      if (reused) {
        plans.push(reused);
        continue;
      }
      const parsed = analyzeWorkflowArtifactForDiscovery(
        file.path,
        source,
        observer,
        pathToFileURL(resolve(file.absolutePath)).toString(),
      );
      if (parsed.artifactKind !== "plan")
        throw new Error(`Expected a Plan codec projection for ${file.path}.`);
      plans.push({
        path: file.path,
        model: ownModel(parsed.model, copyModels) as PlanModel,
        source,
        diagnostics: toRepositoryDiagnostics(file.path, parsed.diagnostics),
      });
      continue;
    }

    if (
      (file.path.startsWith(`${RECORDS_DIR}/tasks/`) ||
        file.path.startsWith(`${RECORDS_DIR}/specs/`)) &&
      (extname(file.path) === ".task" || extname(file.path) === ".log")
    ) {
      const source = await readSource();
      const fileKind =
        extname(file.path) === ".log"
          ? "epic-log"
          : workflowTaskFileKind(file.path);
      if (fileKind === "epic-log") {
        const reused = reusedArtifact(file, source, reusableLogs);
        if (reused) {
          logs.push(reused);
          continue;
        }
        const parsed = analyzeWorkflowArtifactForDiscovery(
          file.path,
          source,
          observer,
          pathToFileURL(resolve(file.absolutePath)).toString(),
        );
        if (parsed.artifactKind !== "epic-log")
          throw new Error(`Expected an Epic log projection for ${file.path}.`);
        logs.push({
          path: file.path,
          model: ownModel(parsed.model, copyModels) as EpicLogModel,
          source,
          diagnostics: toRepositoryDiagnostics(file.path, parsed.diagnostics),
        });
      } else if (fileKind === "epic") {
        const reused = reusedArtifact(file, source, reusableEpics);
        if (reused) {
          epics.push(reused);
          continue;
        }
        const parsed = analyzeWorkflowArtifactForDiscovery(
          file.path,
          source,
          observer,
          pathToFileURL(resolve(file.absolutePath)).toString(),
        );
        if (parsed.artifactKind !== "epic")
          throw new Error(
            `Expected an Epic codec projection for ${file.path}.`,
          );
        epics.push({
          path: file.path,
          model: ownModel(parsed.model, copyModels) as EpicModel,
          source,
          diagnostics: toRepositoryDiagnostics(file.path, parsed.diagnostics),
        });
      } else {
        const reused = reusedArtifact(file, source, reusablePhases);
        if (reused) {
          phases.push(reused);
          continue;
        }
        const parsed = analyzeWorkflowArtifactForDiscovery(
          file.path,
          source,
          observer,
          pathToFileURL(resolve(file.absolutePath)).toString(),
        );
        if (parsed.artifactKind !== "phase-tasks")
          throw new Error(
            `Expected a Phase Tasks codec projection for ${file.path}.`,
          );
        phases.push({
          path: file.path,
          model: ownModel(parsed.model, copyModels) as PhaseTasksModel,
          source,
          diagnostics: toRepositoryDiagnostics(file.path, parsed.diagnostics),
        });
      }
    }
  }

  return { plans, epics, logs, phases, specs, documents };
}
