import { lstat, readFile, readdir, stat } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";

import { parseDocument, validateDocument } from "./document.js";
import {
  applyFileTransaction,
  type FileChange,
  type FileChangePreview,
  type FileTransactionOptions,
} from "./file-transaction.js";
import { compareRepositoryText } from "./repository-order.js";
import { withRepositoryLock } from "./repository-lock.js";
import {
  parseEpicTask,
  parsePhaseTasks,
  parsePlan,
  type EpicModel,
  type PhaseTasksModel,
  type PlanModel,
  type WorkflowArtifactDiagnostic,
} from "./workflow-artifacts.js";
import type { SpecModel } from "./spec-model.js";

export interface RepositoryDiagnostic {
  readonly code: string;
  readonly filePath: string;
  readonly line: number;
  readonly message: string;
}

export interface DiscoveredArtifact<T> {
  readonly path: string;
  readonly model: T;
  readonly diagnostics: readonly RepositoryDiagnostic[];
}

export interface RepositoryDiscovery {
  readonly plans: readonly DiscoveredArtifact<PlanModel>[];
  readonly epics: readonly DiscoveredArtifact<EpicModel>[];
  readonly phases: readonly DiscoveredArtifact<PhaseTasksModel>[];
  readonly specs: readonly DiscoveredArtifact<SpecModel>[];
}

export interface SpecIndexRepairResult {
  readonly paths: readonly string[];
  readonly diagnostics: readonly RepositoryDiagnostic[];
  readonly written: boolean;
  readonly preview: readonly FileChangePreview[];
  readonly cleanupWarnings: readonly string[];
}

export interface SpecIndexRepairOptions {
  readonly dryRun?: boolean;
  /** Additional caller-owned state check run at each transaction snapshot boundary. */
  readonly assertReadSnapshot?: () => Promise<void>;
  /** Replace backup removal so callers can handle and report committed cleanup warnings. */
  readonly transactionOptions?: Pick<FileTransactionOptions, "removeBackup">;
}

export interface RepositoryFile {
  readonly absolutePath: string;
  readonly path: string;
}

/** Exact bytes and candidate paths used to parse one repository snapshot. */
export interface RepositorySourceSnapshot {
  readonly files: readonly RepositoryFile[];
  readonly contents: ReadonlyMap<string, string>;
}

function isPrunedDirectory(path: string): boolean {
  const segments = path.split("/");
  return (
    segments.some(
      (segment) => segment === ".git" || segment === "node_modules" || segment === "dist",
    ) ||
    path === "src/language/generated" ||
    path.startsWith("src/language/generated/") ||
    path === "test/fixtures" ||
    path.startsWith("test/fixtures/")
  );
}

function isNodeError(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

async function repositoryFiles(root: string): Promise<RepositoryFile[]> {
  const files: RepositoryFile[] = [];

  async function visit(absoluteDirectory: string, relativeDirectory: string): Promise<void> {
    const entries = await readdir(absoluteDirectory, { withFileTypes: true });
    entries.sort((left, right) => compareRepositoryText(left.name, right.name));
    for (const entry of entries) {
      const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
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
        if (!isPrunedDirectory(relativePath)) await visit(absolutePath, relativePath);
      } else if (entry.isFile()) {
        files.push({ absolutePath, path: relativePath });
      }
    }
  }

  await visit(root, "");
  return files.sort((left, right) => compareRepositoryText(left.path, right.path));
}

/** List repository files using the same symlink and pruned-directory policy as discovery. */
export async function listRepositoryFiles(
  rootDirectory: string,
): Promise<readonly RepositoryFile[]> {
  const root = resolve(rootDirectory);
  const rootDetails = await lstat(root);
  if (rootDetails.isSymbolicLink() || !rootDetails.isDirectory()) {
    throw new Error(`Repository root must be a real directory: ${rootDirectory}`);
  }
  return repositoryFiles(root);
}

function isSourceCandidate(path: string): boolean {
  return (
    extname(path) === ".spec" ||
    extname(path) === ".md" ||
    (path.startsWith("workflow/plans/") && extname(path) === ".plan") ||
    (path.startsWith("workflow/tasks/") && extname(path) === ".task")
  );
}

/** Capture all bytes that can declare or reference a repository artifact. */
export async function captureRepositorySourceSnapshot(
  rootDirectory: string,
): Promise<RepositorySourceSnapshot> {
  const files = (await listRepositoryFiles(rootDirectory)).filter(({ path }) =>
    isSourceCandidate(path),
  );
  const contents = new Map<string, string>();
  for (const file of files) contents.set(file.path, await readFile(file.absolutePath, "utf8"));
  return { files, contents };
}

/** Fail if artifact bytes or the artifact-candidate inventory changed after capture. */
export async function assertRepositorySourceSnapshot(
  rootDirectory: string,
  snapshot: RepositorySourceSnapshot,
  mutablePaths: ReadonlySet<string> = new Set(),
): Promise<void> {
  const root = resolve(rootDirectory);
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
      throw new Error(`Repository source changed after preflight: ${file.path}`);
    }
  }
}

function toRepositoryDiagnostics(
  filePath: string,
  diagnostics: readonly WorkflowArtifactDiagnostic[],
): RepositoryDiagnostic[] {
  return diagnostics.map(({ code, line, message }) => ({ code, filePath, line, message }));
}

function discoverSpec(file: RepositoryFile, source: string): DiscoveredArtifact<SpecModel> {
  const document = parseDocument(source, "spec");
  const validation = validateDocument(document);
  const diagnostics: RepositoryDiagnostic[] = [
    ...document.documentIssues.map(({ code, line, message }) => ({
      code,
      filePath: file.path,
      line,
      message,
    })),
    ...document.layout.syntaxIssues.map((issue) => ({
      code: issue.kind === "lexer" ? "SYNTAX_LEXER" : "SYNTAX_PARSER",
      filePath: file.path,
      line: issue.line,
      message: issue.message,
    })),
    ...validation.diagnostics.map(({ code, line, message }) => ({
      code,
      filePath: file.path,
      line,
      message,
    })),
  ];
  return { path: file.path, model: validation.model, diagnostics };
}

export async function discoverRepository(
  rootDirectory: string,
  sourceSnapshot?: RepositorySourceSnapshot,
): Promise<RepositoryDiscovery> {
  const root = resolve(rootDirectory);
  const rootDetails = await lstat(root);
  if (rootDetails.isSymbolicLink() || !rootDetails.isDirectory()) {
    throw new Error(`Repository root must be a real directory: ${rootDirectory}`);
  }

  const plans: DiscoveredArtifact<PlanModel>[] = [];
  const epics: DiscoveredArtifact<EpicModel>[] = [];
  const phases: DiscoveredArtifact<PhaseTasksModel>[] = [];
  const specs: DiscoveredArtifact<SpecModel>[] = [];

  for (const file of sourceSnapshot?.files ?? (await repositoryFiles(root))) {
    const readSource = async () =>
      sourceSnapshot
        ? sourceSnapshot.contents.get(file.path)!
        : await readFile(file.absolutePath, "utf8");
    if (extname(file.path) === ".spec") {
      specs.push(discoverSpec(file, await readSource()));
      continue;
    }

    if (file.path.startsWith("workflow/plans/") && extname(file.path) === ".plan") {
      const source = await readSource();
      const parsed = parsePlan(source, file.path);
      plans.push({
        path: file.path,
        model: parsed.model,
        diagnostics: toRepositoryDiagnostics(file.path, parsed.diagnostics),
      });
      continue;
    }

    if (file.path.startsWith("workflow/tasks/") && extname(file.path) === ".task") {
      const source = await readSource();
      if (basename(file.path) === "epic.task") {
        const parsed = parseEpicTask(source, file.path);
        epics.push({
          path: file.path,
          model: parsed.model,
          diagnostics: toRepositoryDiagnostics(file.path, parsed.diagnostics),
        });
      } else {
        const parsed = parsePhaseTasks(source, file.path);
        phases.push({
          path: file.path,
          model: parsed.model,
          diagnostics: toRepositoryDiagnostics(file.path, parsed.diagnostics),
        });
      }
    }
  }

  return { plans, epics, phases, specs };
}

function indexContents(paths: readonly string[]): string {
  return paths.length ? `${paths.join("\n")}\n` : "";
}

interface SpecIndexSnapshot {
  readonly expected: string | null;
  readonly isReplaceable: boolean;
}

async function captureSpecIndexSnapshot(indexPath: string): Promise<SpecIndexSnapshot> {
  let details;
  try {
    details = await lstat(indexPath);
  } catch (error) {
    if (isNodeError(error, "ENOENT")) return { expected: null, isReplaceable: true };
    throw error;
  }
  if (details.isSymbolicLink() || !details.isFile()) {
    return { expected: null, isReplaceable: false };
  }
  return { expected: await readFile(indexPath, "utf8"), isReplaceable: true };
}

async function assertIndexSnapshot(indexPath: string, expected: string | null): Promise<void> {
  let actual: string | null = null;
  try {
    const details = await lstat(indexPath);
    if (details.isSymbolicLink() || !details.isFile()) {
      throw new Error("Refusing to replace a non-regular spec.index file.");
    }
    actual = await readFile(indexPath, "utf8");
  } catch (error) {
    if (!isNodeError(error, "ENOENT")) throw error;
  }
  if (actual !== expected) throw new Error("File changed after preflight: spec.index");
}

async function repairSpecIndexUnlocked(
  rootDirectory: string,
  options: SpecIndexRepairOptions,
): Promise<SpecIndexRepairResult> {
  const root = resolve(rootDirectory);
  const sourceSnapshot = await captureRepositorySourceSnapshot(root);
  const indexPath = join(root, "spec.index");
  const indexSnapshot = await captureSpecIndexSnapshot(indexPath);

  const discovery = await discoverRepository(root, sourceSnapshot);
  const assertReadSnapshot = async () => {
    await options.assertReadSnapshot?.();
    await assertRepositorySourceSnapshot(root, sourceSnapshot);
  };
  const paths = discovery.specs.map(({ path }) => path);
  const diagnostics = discovery.specs.flatMap((spec) => [...spec.diagnostics]);
  const firstPathById = new Map<string, string>();

  for (const spec of discovery.specs) {
    const name = spec.model.name;
    if (!name) continue;
    const existingPath = firstPathById.get(name);
    if (existingPath) {
      diagnostics.push({
        code: "DUPLICATE_SPEC_ID",
        filePath: spec.path,
        line: 1,
        message: `Spec ID ${name} is already declared in ${existingPath}.`,
      });
    } else {
      firstPathById.set(name, spec.path);
    }
  }

  // Discovery sorts specs by path, and every local error is collected before any write.
  if (diagnostics.length > 0) {
    await assertReadSnapshot();
    return { paths, diagnostics, written: false, preview: [], cleanupWarnings: [] };
  }

  if (!indexSnapshot.isReplaceable) {
    throw new Error("Refusing to replace a non-regular spec.index file.");
  }
  const expectedIndex = indexSnapshot.expected;
  const contents = indexContents(paths);
  const change: FileChange[] =
    expectedIndex === contents
      ? []
      : [{ path: "spec.index", expected: expectedIndex, content: contents }];
  if (change.length === 0) {
    await assertReadSnapshot();
    await assertIndexSnapshot(indexPath, expectedIndex);
    return { paths, diagnostics: [], written: false, preview: [], cleanupWarnings: [] };
  }
  const transaction = await applyFileTransaction(root, change, {
    ...options.transactionOptions,
    dryRun: options.dryRun,
    assertReadSnapshot,
  });
  return {
    paths,
    diagnostics: [],
    written: transaction.written,
    preview: transaction.preview,
    cleanupWarnings: transaction.cleanupWarnings,
  };
}

export function repairSpecIndex(
  rootDirectory: string,
  options: SpecIndexRepairOptions = {},
): Promise<SpecIndexRepairResult> {
  return withRepositoryLock(rootDirectory, () => repairSpecIndexUnlocked(rootDirectory, options));
}
