import { lstat } from "node:fs/promises";
import { dirname, extname, relative, resolve, sep } from "node:path";

import { Schema } from "effect";

import type {
  FileChange,
  FileChangePreview,
  FileTransactionOptions,
} from "./file-transaction.js";
import { assertRepositorySourceSnapshot } from "./repository.js";
import {
  captureRepositorySourceSnapshot,
  overlayRepositorySourceSnapshot,
  type RepositorySourceSnapshot,
} from "./repository-discovery.js";
import { compareRepositoryText } from "./repository-order.js";
import {
  checkProposedRepositoryWithSourceSnapshot,
  checkRepositoryWithSourceSnapshot,
  readCheckedRepositorySnapshot,
  type RepositoryArtifactCodecObserver,
} from "./checked-repository.js";
import {
  executeRepositoryMutation,
  type RepositoryMutationObserver,
} from "./repository-mutation.js";
import { withRepositoryLock } from "./repository-lock.js";

const workflowDataFormat = "code-spec-workflow-data";
const prunedDirectories = new Set([".git", "node_modules", "dist"]);

export const WorkflowDataFileSchema = Schema.Struct({
  path: Schema.String,
  content: Schema.String,
});

export const WorkflowDataEnvelopeSchema = Schema.Struct({
  format: Schema.Literal(workflowDataFormat),
  version: Schema.Literal(1),
  files: Schema.Array(WorkflowDataFileSchema),
});

export type WorkflowDataFile = typeof WorkflowDataFileSchema.Type;
export type WorkflowDataEnvelope = typeof WorkflowDataEnvelopeSchema.Type;

export interface WorkflowDataExportOptions {
  readonly artifactObserver?: RepositoryArtifactCodecObserver;
}

export interface WorkflowDataImportOptions {
  readonly dryRun?: boolean;
  readonly mutationObserver?: RepositoryMutationObserver;
  readonly artifactObserver?: RepositoryArtifactCodecObserver;
  readonly transactionOptions?: Pick<
    FileTransactionOptions,
    "linkFile" | "renameFile" | "removeBackup"
  >;
}

export const WorkflowDataImportResultSchema = Schema.Struct({
  preview: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      action: Schema.Literals(["create", "update", "delete"]),
      before: Schema.NullOr(Schema.String),
      after: Schema.NullOr(Schema.String),
    }),
  ),
  diagnostics: Schema.Array(
    Schema.Struct({
      code: Schema.String,
      filePath: Schema.String,
      line: Schema.Number,
      message: Schema.String,
      start: Schema.optionalKey(Schema.Number),
      end: Schema.optionalKey(Schema.Number),
    }),
  ),
  written: Schema.Boolean,
  cleanupWarnings: Schema.Array(Schema.String),
});

export type WorkflowDataImportResult =
  typeof WorkflowDataImportResultSchema.Type;

class WorkflowDataRefusal extends Error {
  constructor(readonly diagnostics: WorkflowDataImportResult["diagnostics"]) {
    super("The workflow data proposal was refused.");
    this.name = "WorkflowDataRefusal";
  }
}

function isRepositoryPrunedPath(
  path: string,
  segments: readonly string[] = path.split("/"),
): boolean {
  return (
    segments.some((segment) => prunedDirectories.has(segment)) ||
    path === "src/language/generated" ||
    path.startsWith("src/language/generated/") ||
    path === "test/fixtures" ||
    path.startsWith("test/fixtures/")
  );
}

function isWorkflowArtifactPath(
  path: string,
  segments: readonly string[] = path.split("/"),
): boolean {
  const extension = extname(path);
  return (
    !isRepositoryPrunedPath(path, segments) &&
    (extension === ".spec" ||
      (path.startsWith("workflow/plans/") && extension === ".plan") ||
      (path.startsWith("workflow/tasks/") && extension === ".task"))
  );
}

function validateWorkflowDataPath(path: string): void {
  if (
    !path ||
    path === "workflow/spec.index" ||
    path.includes("\\") ||
    path.includes("\0") ||
    /^[A-Za-z]:/.test(path) ||
    path.startsWith("/")
  ) {
    throw new Error(`Unsupported workflow data path: ${path}`);
  }
  const segments = path.split("/");
  if (
    segments.some(
      (segment) => !segment || segment === "." || segment === "..",
    ) ||
    !isWorkflowArtifactPath(path, segments)
  ) {
    throw new Error(`Unsupported workflow data path: ${path}`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface DecodedWorkflowDataFiles {
  readonly files: ReadonlyMap<string, string>;
  readonly conflictPath?: string;
}

function decodeWorkflowDataFiles(value: unknown): DecodedWorkflowDataFiles {
  if (!isRecord(value)) {
    throw new Error("Expected a version 1 code-spec workflow data envelope.");
  }
  const format = value.format;
  const version = value.version;
  const inputFiles = value.files;
  if (
    format !== workflowDataFormat ||
    version !== 1 ||
    !Array.isArray(inputFiles)
  ) {
    throw new Error("Expected a version 1 code-spec workflow data envelope.");
  }

  const files = new Map<string, string>();
  let conflictPath: string | undefined;
  for (const [index, entry] of inputFiles.entries()) {
    if (!isRecord(entry)) {
      throw new Error(`Malformed workflow data file at index ${index}.`);
    }
    const path = entry.path;
    const content = entry.content;
    if (typeof path !== "string" || typeof content !== "string") {
      throw new Error(`Malformed workflow data file at index ${index}.`);
    }
    validateWorkflowDataPath(path);
    const previous = files.get(path);
    if (
      previous !== undefined &&
      previous !== content &&
      conflictPath === undefined
    ) {
      conflictPath = path;
    }
    files.set(path, content);
  }
  return {
    files,
    ...(conflictPath === undefined ? {} : { conflictPath }),
  };
}

function diagnostic(
  code: string,
  filePath: string,
  message: string,
): WorkflowDataImportResult["diagnostics"][number] {
  return { code, filePath, line: 1, message };
}

function importRefusal(
  diagnostics: WorkflowDataImportResult["diagnostics"],
): WorkflowDataRefusal {
  return new WorkflowDataRefusal(diagnostics);
}

function refusalResult(
  error: WorkflowDataRefusal,
  changes: readonly FileChange[],
): WorkflowDataImportResult {
  const preview = changes
    .map((change): FileChangePreview => ({
      path: change.path,
      action: change.expected === null ? "create" : "update",
      before: change.expected,
      after: change.content,
    }))
    .sort((left, right) => compareRepositoryText(left.path, right.path));
  return {
    preview,
    diagnostics: error.diagnostics,
    written: false,
    cleanupWarnings: [],
  };
}

function isNodeError(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

async function transactionDirectories(
  root: string,
  changes: readonly FileChange[],
): Promise<readonly string[]> {
  const missingDirectories = new Set<string>();
  for (const change of changes) {
    if (change.expected !== null || change.content === null) continue;
    const parent = dirname(resolve(root, ...change.path.split("/")));
    let current = parent;
    while (current !== root) {
      try {
        const details = await lstat(current);
        if (details.isSymbolicLink() || !details.isDirectory()) {
          throw new Error(`Import parent must be a real directory: ${current}`);
        }
        break;
      } catch (error) {
        if (!isNodeError(error, "ENOENT")) throw error;
        missingDirectories.add(relative(root, current).split(sep).join("/"));
        current = dirname(current);
      }
    }
  }
  return [...missingDirectories].sort((left, right) => {
    const depthDifference = left.split("/").length - right.split("/").length;
    return depthDifference || compareRepositoryText(left, right);
  });
}

function isIndexDiagnostic(code: string): boolean {
  return code.startsWith("SPEC_INDEX_");
}

/** Export admitted workflow artifact text from one locked and rechecked source snapshot. */
export function exportWorkflowData(
  rootDirectory: string,
  options: WorkflowDataExportOptions = {},
): Promise<WorkflowDataEnvelope> {
  return withRepositoryLock(rootDirectory, async () => {
    const snapshot = await captureRepositorySourceSnapshot(rootDirectory);
    const checked = await checkRepositoryWithSourceSnapshot(
      rootDirectory,
      snapshot,
      options.artifactObserver,
    );
    const diagnostics = checked.result.diagnostics.filter(
      ({ code }) => !isIndexDiagnostic(code),
    );
    if (diagnostics.length > 0) {
      throw new Error("Cannot export invalid workflow data.");
    }
    await assertRepositorySourceSnapshot(rootDirectory, snapshot);
    const files = snapshot.files
      .filter(({ path }) => isWorkflowArtifactPath(path))
      .sort((left, right) => compareRepositoryText(left.path, right.path))
      .map(({ path }) => ({ path, content: snapshot.contents.get(path)! }));
    return {
      format: "code-spec-workflow-data",
      version: 1,
      files,
    };
  });
}

/** Add validated artifacts without replacing existing paths, then regenerate workflow/spec.index. */
export async function importWorkflowData(
  rootDirectory: string,
  envelope: WorkflowDataEnvelope,
  options: WorkflowDataImportOptions = {},
): Promise<WorkflowDataImportResult> {
  const decoded = decodeWorkflowDataFiles(envelope);
  if (decoded.conflictPath !== undefined) {
    return refusalResult(
      importRefusal([
        diagnostic(
          "DATA_PATH_CONFLICT",
          decoded.conflictPath,
          "The envelope contains different content for the same path.",
        ),
      ]),
      [],
    );
  }

  const importedFiles = [...decoded.files]
    .map(([path, content]) => ({ path, content }))
    .sort((left, right) => compareRepositoryText(left.path, right.path));
  let proposedChanges: readonly FileChange[] = [];

  try {
    return await executeRepositoryMutation(
      rootDirectory,
      async (context) => {
        const checked = readCheckedRepositorySnapshot(context.checkedSnapshot);
        if (!checked) {
          throw new Error("Data import received an unchecked repository view.");
        }
        if (
          checked.specIndex.entryType !== "regular" &&
          checked.specIndex.entryType !== "missing"
        ) {
          throw importRefusal([
            diagnostic(
              "DATA_INDEX_NOT_REGULAR",
              "workflow/spec.index",
              "Cannot regenerate a non-regular workflow/spec.index file.",
            ),
          ]);
        }

        const changesByPath = new Map<string, FileChange>();
        let proposalSnapshot: RepositorySourceSnapshot = context.sourceSnapshot;
        for (const file of importedFiles) {
          const existing = context.sourceSnapshot.contents.get(file.path);
          if (existing !== undefined) {
            if (existing !== file.content) {
              throw importRefusal([
                diagnostic(
                  "DATA_PATH_CONFLICT",
                  file.path,
                  "An existing path has different content.",
                ),
              ]);
            }
            continue;
          }
          proposalSnapshot = await overlayRepositorySourceSnapshot(
            context.root,
            proposalSnapshot,
            file.path,
            file.content,
          );
          changesByPath.set(file.path, {
            path: file.path,
            expected: null,
            content: file.content,
          });
        }

        const specPaths = [
          ...checked.discovery.specs.map(({ path }) => path),
          ...[...changesByPath.keys()].filter((path) => path.endsWith(".spec")),
        ].sort(compareRepositoryText);
        const expectedIndex = specPaths.length
          ? `${specPaths.join("\n")}\n`
          : "";
        const currentIndex = checked.specIndex.actualContents ?? null;
        if (currentIndex !== expectedIndex) {
          changesByPath.set("workflow/spec.index", {
            path: "workflow/spec.index",
            expected: currentIndex,
            content: expectedIndex,
          });
        }

        proposedChanges = [...changesByPath.values()].sort((left, right) =>
          compareRepositoryText(left.path, right.path),
        );
        const directories = await transactionDirectories(
          context.root,
          proposedChanges,
        );
        const transactionOptions = {
          ...options.transactionOptions,
          ...(directories.length ? { createDirectories: directories } : {}),
        };

        return {
          changes: proposedChanges,
          dryRun: options.dryRun,
          transactionOptions,
          validate: async () => {
            const proposed = await checkProposedRepositoryWithSourceSnapshot(
              context.root,
              proposalSnapshot,
              context.checkedSnapshot,
              options.artifactObserver,
              { specIndexContents: expectedIndex },
            );
            if (!proposed.result.ok) {
              throw importRefusal(proposed.result.diagnostics);
            }
          },
          postcondition: async (_context, transaction) => ({
            preview: transaction.preview,
            diagnostics: [],
            written: transaction.written,
            cleanupWarnings: transaction.cleanupWarnings,
          }),
        };
      },
      {
        observer: options.mutationObserver,
        artifactObserver: options.artifactObserver,
      },
    );
  } catch (error) {
    if (error instanceof WorkflowDataRefusal) {
      return refusalResult(error, proposedChanges);
    }
    throw error;
  }
}
