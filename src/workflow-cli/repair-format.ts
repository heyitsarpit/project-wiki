import { lstat } from "node:fs/promises";
import {
  basename,
  extname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from "node:path";

import {
  formatDocument,
  SpecDocumentError,
  SpecSyntaxError,
  SpecValidationError,
} from "../formatter.js";
import { parseDocument } from "../document.js";
import {
  applyFileTransaction,
  type FileChange,
  type FileTransactionOptions,
} from "../file-transaction.js";
import {
  assertRepositorySourceSnapshot,
  captureRepositorySourceSnapshot,
} from "../repository.js";
import { withRepositoryLock } from "../repository-lock.js";
import {
  formatEpicTask,
  formatPhaseTasks,
  formatPlan,
  WorkflowArtifactFormatError,
} from "../workflow-artifacts.js";

export interface WorkflowFormatDiagnostic {
  readonly code: string;
  readonly filePath: string;
  readonly line: number;
  readonly message: string;
}

export interface WorkflowFormatResult {
  readonly files: readonly string[];
  readonly written: boolean;
  readonly cleanupWarnings: readonly string[];
}

interface FormattedCandidate {
  readonly path: string;
  readonly source: string;
  readonly formatted?: string;
  readonly diagnostics: readonly WorkflowFormatDiagnostic[];
}

function formatDiagnostics(
  filePath: string,
  error: unknown,
): WorkflowFormatDiagnostic[] {
  if (error instanceof SpecSyntaxError) {
    return error.issues.map((issue) => ({
      code: issue.kind === "lexer" ? "SYNTAX_LEXER" : "SYNTAX_PARSER",
      filePath,
      line: issue.line,
      message: issue.message,
    }));
  }
  if (error instanceof SpecDocumentError) {
    return error.issues.map(({ code, line, message }) => ({
      code,
      filePath,
      line,
      message,
    }));
  }
  if (error instanceof SpecValidationError) {
    return error.diagnostics.map(({ code, line, message }) => ({
      code,
      filePath,
      line,
      message,
    }));
  }
  if (error instanceof WorkflowArtifactFormatError) {
    return error.diagnostics.map(({ code, line, message }) => ({
      code,
      filePath,
      line,
      message,
    }));
  }
  return [
    {
      code: "FORMAT_FAILED",
      filePath,
      line: 1,
      message: error instanceof Error ? error.message : String(error),
    },
  ];
}

function formatCandidate(path: string, source: string): FormattedCandidate {
  try {
    const extension = extname(path);
    let formatted: string | undefined;
    if (extension === ".spec") {
      formatted = formatDocument(parseDocument(source, "spec"));
    } else if (extension === ".md") {
      if (!/^```spec[ \t]*$/m.test(source)) {
        return { path, source, diagnostics: [] };
      }
      formatted = formatDocument(parseDocument(source, "markdown"));
    } else if (path.startsWith("workflow/plans/") && extension === ".plan") {
      formatted = formatPlan(source, path);
    } else if (path.startsWith("workflow/tasks/") && extension === ".task") {
      formatted =
        basename(path) === "epic.task"
          ? formatEpicTask(source, path)
          : formatPhaseTasks(source, path);
    }
    return { path, source, formatted, diagnostics: [] };
  } catch (error) {
    return { path, source, diagnostics: formatDiagnostics(path, error) };
  }
}

function normalizedRelativePath(root: string, requestedPath: string): string {
  const target = resolve(root, requestedPath);
  const path = relative(root, target);
  if (path === "") return "";
  if (path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path)) {
    throw new Error(
      `Format path must stay inside the repository: ${requestedPath}`,
    );
  }
  return path.split(sep).join("/");
}

function diagnosticText(
  diagnostics: readonly WorkflowFormatDiagnostic[],
): string {
  return diagnostics
    .map(
      ({ filePath, line, code, message }) =>
        `${filePath}:${line}: ${code}: ${message}`,
    )
    .join("\n");
}

async function formatRepositoryUnlocked(
  rootDirectory: string,
  options: {
    readonly path?: string;
    readonly write: boolean;
    readonly transactionOptions?: Pick<FileTransactionOptions, "removeBackup">;
  },
): Promise<WorkflowFormatResult> {
  const root = resolve(rootDirectory);
  const snapshot = await captureRepositorySourceSnapshot(root);
  const candidates = snapshot.files.map((file) =>
    formatCandidate(file.path, snapshot.contents.get(file.path)!),
  );
  const diagnostics = candidates.flatMap((candidate) => candidate.diagnostics);
  if (diagnostics.length > 0) {
    throw new Error(diagnosticText(diagnostics));
  }

  const selectedPath =
    options.path === undefined
      ? undefined
      : normalizedRelativePath(root, options.path);
  const selected =
    selectedPath === undefined || selectedPath === ""
      ? candidates
      : candidates.filter(({ path }) => path === selectedPath);
  if (selectedPath && selected.length === 0) {
    throw new Error(
      `No workflow artifact can be formatted at ${selectedPath}.`,
    );
  }

  const changes: FileChange[] = selected.flatMap((candidate) =>
    candidate.formatted !== undefined &&
    candidate.formatted !== candidate.source
      ? [
          {
            path: candidate.path,
            expected: candidate.source,
            content: candidate.formatted,
          },
        ]
      : [],
  );
  const files = changes.map(({ path }) => path);

  if (!options.write || changes.length === 0) {
    await assertRepositorySourceSnapshot(root, snapshot);
    return { files, written: false, cleanupWarnings: [] };
  }

  for (const { path } of changes) {
    const details = await lstat(resolve(root, path));
    if (details.isSymbolicLink() || !details.isFile()) {
      throw new Error(`Format target must be a regular file: ${path}`);
    }
  }

  const mutablePaths = new Set(changes.map(({ path }) => path));
  const transaction = await applyFileTransaction(root, changes, {
    ...options.transactionOptions,
    assertReadSnapshot: () =>
      assertRepositorySourceSnapshot(root, snapshot, mutablePaths),
  });
  return {
    files,
    written: transaction.written,
    cleanupWarnings: transaction.cleanupWarnings,
  };
}

/** Format all repository artifacts, or validate and format one repository-relative path. */
export function formatWorkflowRepository(
  rootDirectory: string,
  options: {
    readonly path?: string;
    readonly write: boolean;
    readonly transactionOptions?: Pick<FileTransactionOptions, "removeBackup">;
  },
): Promise<WorkflowFormatResult> {
  return withRepositoryLock(rootDirectory, () =>
    formatRepositoryUnlocked(rootDirectory, options),
  );
}

/** Report formatter diagnostics with stable paths for the CLI error stream. */
export function formatWorkflowError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
