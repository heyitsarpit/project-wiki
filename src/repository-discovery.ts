import { lstat, readFile, readdir, stat } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";

import { analyzeSpecArtifact } from "./formatter.js";
import { compareRepositoryText } from "./repository-order.js";
import {
  analyzeEpicArtifact,
  analyzePhaseTasksArtifact,
  analyzePlanArtifact,
  type EpicModel,
  type PhaseTasksModel,
  type PlanModel,
  type WorkflowArtifactDiagnostic,
} from "./workflow-artifacts.js";
import type { SpecModel } from "./spec-model.js";

export interface RepositoryArtifactCodecObserver {
  readonly onLayoutParse?: (
    kind: "spec" | "plan" | "epic" | "phase-tasks",
  ) => void;
  readonly onSchemaDecode?: (
    kind: "spec" | "plan" | "epic" | "phase-tasks",
  ) => void;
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
  readonly diagnostics: readonly RepositoryDiagnostic[];
}

export interface RepositoryDiscovery {
  readonly plans: readonly DiscoveredArtifact<PlanModel>[];
  readonly epics: readonly DiscoveredArtifact<EpicModel>[];
  readonly phases: readonly DiscoveredArtifact<PhaseTasksModel>[];
  readonly specs: readonly DiscoveredArtifact<SpecModel>[];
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
      (segment) =>
        segment === ".git" || segment === "node_modules" || segment === "dist",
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

  await visit(root, "");
  return files.sort((left, right) =>
    compareRepositoryText(left.path, right.path),
  );
}

/** List repository files using the same symlink and pruned-directory policy as discovery. */
export async function listRepositoryFiles(
  rootDirectory: string,
): Promise<readonly RepositoryFile[]> {
  const root = resolve(rootDirectory);
  const rootDetails = await lstat(root);
  if (rootDetails.isSymbolicLink() || !rootDetails.isDirectory()) {
    throw new Error(
      `Repository root must be a real directory: ${rootDirectory}`,
    );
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
  for (const file of files)
    contents.set(file.path, await readFile(file.absolutePath, "utf8"));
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
      throw new Error(
        `Repository source changed after preflight: ${file.path}`,
      );
    }
  }
}

function toRepositoryDiagnostics(
  filePath: string,
  diagnostics: readonly WorkflowArtifactDiagnostic[],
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

function discoverSpec(
  file: RepositoryFile,
  source: string,
  observer?: RepositoryArtifactCodecObserver,
): DiscoveredArtifact<SpecModel> {
  const specObserver = {
    filePath: file.path,
    ...(observer?.onLayoutParse
      ? { onLayoutParse: () => observer.onLayoutParse!("spec") }
      : {}),
    ...(observer?.onSchemaDecode
      ? { onSchemaDecode: () => observer.onSchemaDecode!("spec") }
      : {}),
  };
  const analysis = analyzeSpecArtifact(source, specObserver);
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
  return { path: file.path, model: analysis.model, diagnostics };
}

export async function discoverRepository(
  rootDirectory: string,
  sourceSnapshot?: RepositorySourceSnapshot,
  observer?: RepositoryArtifactCodecObserver,
): Promise<RepositoryDiscovery> {
  const root = resolve(rootDirectory);
  const rootDetails = await lstat(root);
  if (rootDetails.isSymbolicLink() || !rootDetails.isDirectory()) {
    throw new Error(
      `Repository root must be a real directory: ${rootDirectory}`,
    );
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
      specs.push(discoverSpec(file, await readSource(), observer));
      continue;
    }

    if (
      file.path.startsWith("workflow/plans/") &&
      extname(file.path) === ".plan"
    ) {
      const source = await readSource();
      const parsed = analyzePlanArtifact(source, file.path, observer);
      plans.push({
        path: file.path,
        model: parsed.model,
        diagnostics: toRepositoryDiagnostics(file.path, parsed.diagnostics),
      });
      continue;
    }

    if (
      file.path.startsWith("workflow/tasks/") &&
      extname(file.path) === ".task"
    ) {
      const source = await readSource();
      if (basename(file.path) === "epic.task") {
        const parsed = analyzeEpicArtifact(source, file.path, observer);
        epics.push({
          path: file.path,
          model: parsed.model,
          diagnostics: toRepositoryDiagnostics(file.path, parsed.diagnostics),
        });
      } else {
        const parsed = analyzePhaseTasksArtifact(source, file.path, observer);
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
