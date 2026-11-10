import { lstat, readFile } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";

import {
  formatDocument,
  formatSpec,
  SpecDocumentError,
  SpecSyntaxError,
  SpecValidationError,
  type SpecArtifactCodecObserver,
  validateSpecArtifact,
  validateSpecDocument,
} from "../formatter.js";
import { parseDocument } from "../document.js";
import { parseLayout } from "../parser.js";
import {
  type FileChange,
  type FileTransactionOptions,
} from "../file-transaction.js";
import {
  checkProposedRepositoryWithSourceSnapshot,
  readCheckedRepositorySnapshot,
  type CheckedRepositorySnapshot,
} from "../checked-repository.js";
import {
  assertRepositorySourceSnapshot,
  captureRepositorySourceSnapshot,
  overlayRepositorySourceSnapshot,
  type RepositoryDiscovery,
  type RepositoryDiagnostic,
  type RepositorySourceSnapshot,
} from "../repository-discovery.js";
import { withRepositoryLock } from "../repository-lock.js";
import {
  executeRepositoryMutation,
  type RepositoryMutationObserver,
} from "../repository-mutation.js";
import {
  analyzeEpicArtifact,
  analyzeEpicLogArtifact,
  analyzePhaseTasksArtifact,
  analyzePlanArtifact,
  parseEpicLog,
  parseEpicTask,
  parsePhaseTasks,
  workflowTaskFileKind,
  parsePlan,
  WorkflowArtifactFormatError,
} from "../workflow-artifacts.js";
import { formatMarkdownTables } from "../markdown-table-formatter.js";
import type { RepositoryArtifactCodecObserver } from "../repository-discovery.js";

export interface WorkflowFormatDiagnostic {
  readonly code: string;
  readonly filePath: string;
  readonly line: number;
  readonly message: string;
  readonly start?: number;
  readonly end?: number;
}

export interface WorkflowFormatResult {
  readonly files: readonly string[];
  readonly written: boolean;
  readonly cleanupWarnings: readonly string[];
}

export interface WorkflowFormatOptions {
  readonly path?: string;
  readonly indentationWidth?: 2 | 4;
  readonly write: boolean;
  readonly transactionOptions?: Pick<FileTransactionOptions, "removeBackup">;
  readonly assertReadSnapshot?: () => Promise<void>;
  readonly mutationObserver?: RepositoryMutationObserver;
  readonly workflowArtifactCodecObserver?: RepositoryArtifactCodecObserver;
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
    return error.diagnostics.map(({ code, line, message, start, end }) => ({
      code,
      filePath,
      line,
      message,
      ...(start === undefined ? {} : { start }),
      ...(end === undefined ? {} : { end }),
    }));
  }
  if (error instanceof WorkflowArtifactFormatError) {
    return error.diagnostics.map(({ code, line, message, start, end }) => ({
      code,
      filePath,
      line,
      message,
      ...(start === undefined ? {} : { start }),
      ...(end === undefined ? {} : { end }),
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

function specObserver(
  path: string,
  observer?: RepositoryArtifactCodecObserver,
): SpecArtifactCodecObserver {
  return {
    filePath: path,
    ...(observer?.onSchemaDecode
      ? { onSchemaDecode: () => observer.onSchemaDecode!("spec") }
      : {}),
    ...(observer?.onFormat
      ? { onFormat: () => observer.onFormat!("spec") }
      : {}),
  };
}

function validateWorkflowCandidate(
  path: string,
  source: string,
  observer?: RepositoryArtifactCodecObserver,
): FormattedCandidate {
  const extension = extname(path);
  let kind: "plan" | "epic" | "phase-tasks";
  let diagnostics: ReturnType<typeof parsePlan>["diagnostics"];
  if (path.startsWith("workflow/plans/") && extension === ".plan") {
    kind = "plan";
    observer?.onLayoutParse?.(kind);
    diagnostics = parsePlan(source, path).diagnostics;
  } else if (path.startsWith("workflow/tasks/") && extension === ".task") {
    const fileKind = workflowTaskFileKind(path);
    kind = fileKind === "phase-tasks" ? "phase-tasks" : "epic";
    observer?.onLayoutParse?.(kind);
    diagnostics = (
      fileKind === "epic"
        ? parseEpicTask(source, path)
        : fileKind === "epic-log"
          ? parseEpicLog(source, path)
          : parsePhaseTasks(source, path)
    ).diagnostics;
  } else {
    return { path, source, diagnostics: [] };
  }
  observer?.onSchemaDecode?.(kind);
  if (diagnostics.length > 0) {
    const lineByNumber = new Map(
      parseLayout(source).lines.map((line) => [line.number, line]),
    );
    throw new WorkflowArtifactFormatError(
      diagnostics.map((diagnostic) => {
        const line = lineByNumber.get(diagnostic.line);
        return line
          ? { ...diagnostic, start: line.span.start, end: line.span.end }
          : diagnostic;
      }),
    );
  }
  return { path, source, diagnostics: [] };
}

function formatCandidate(
  path: string,
  source: string,
  observer?: RepositoryArtifactCodecObserver,
  indentationWidth: 2 | 4 = 4,
  render = true,
): FormattedCandidate {
  try {
    const extension = extname(path);
    let formatted: string | undefined;
    if (extension === ".spec") {
      const sourceObserver = specObserver(path, observer);
      const codecObserver = {
        ...sourceObserver,
        ...(observer?.onLayoutParse
          ? { onLayoutParse: () => observer.onLayoutParse!("spec") }
          : {}),
      };
      if (render) {
        formatted = formatSpec(source, codecObserver, { indentationWidth });
      } else {
        const analysis = validateSpecArtifact(source, codecObserver);
        if (analysis.layout.syntaxIssues.length)
          throw new SpecSyntaxError(analysis.layout.syntaxIssues);
        if (analysis.diagnostics.length)
          throw new SpecValidationError(analysis.diagnostics);
      }
    } else if (extension === ".md") {
      const fencedSpec = /^```spec[ \t]*$/m.test(source);
      if (path.startsWith("workflow/") && !fencedSpec) {
        if (render) formatted = formatMarkdownTables(source);
      } else if (!fencedSpec) {
        return { path, source, diagnostics: [] };
      } else {
        const sourceObserver = specObserver(path, observer);
        const document = parseDocument(
          source,
          "markdown",
          observer?.onLayoutParse
            ? () => observer.onLayoutParse!("spec")
            : undefined,
        );
        if (render) {
          formatted = formatDocument(document, sourceObserver, {
            indentationWidth,
          });
        } else {
          if (document.documentIssues.length)
            throw new SpecDocumentError(document.documentIssues);
          const analysis = validateSpecDocument(document, sourceObserver);
          if (analysis.layout.syntaxIssues.length)
            throw new SpecSyntaxError(analysis.layout.syntaxIssues);
          if (analysis.diagnostics.length)
            throw new SpecValidationError(analysis.diagnostics);
        }
      }
    } else if (path.startsWith("workflow/plans/") && extension === ".plan") {
      if (!render) return validateWorkflowCandidate(path, source, observer);
      const analysis = analyzePlanArtifact(source, path, observer, {
        indentationWidth,
      });
      if (analysis.diagnostics.length)
        throw new WorkflowArtifactFormatError(analysis.diagnostics);
      formatted = analysis.formatted!;
    } else if (path.startsWith("workflow/tasks/") && extension === ".task") {
      if (!render) return validateWorkflowCandidate(path, source, observer);
      const fileKind = workflowTaskFileKind(path);
      const analysis =
        fileKind === "epic"
          ? analyzeEpicArtifact(source, path, observer, { indentationWidth })
          : fileKind === "epic-log"
            ? analyzeEpicLogArtifact(source, path, observer, {
                indentationWidth,
              })
            : analyzePhaseTasksArtifact(source, path, observer, {
                indentationWidth,
              });
      if (analysis.diagnostics.length)
        throw new WorkflowArtifactFormatError(analysis.diagnostics);
      formatted = analysis.formatted!;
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

function workflowDiagnosticsByPath(
  discovery: RepositoryDiscovery,
): ReadonlyMap<string, readonly RepositoryDiagnostic[]> {
  const artifacts = [
    ...discovery.plans,
    ...discovery.epics,
    ...discovery.logs,
    ...discovery.phases,
  ];
  return new Map(
    artifacts.map(({ path, diagnostics }) => [path, diagnostics] as const),
  );
}

export class WorkflowFormatError extends Error {
  constructor(readonly diagnostics: readonly WorkflowFormatDiagnostic[]) {
    super(diagnosticText(diagnostics));
    this.name = "WorkflowFormatError";
  }
}

function formatPlan(
  root: string,
  sourceSnapshot: RepositorySourceSnapshot,
  options: Pick<
    WorkflowFormatOptions,
    "path" | "indentationWidth" | "workflowArtifactCodecObserver"
  > & {
    readonly checkedWorkflowDiagnostics?: ReadonlyMap<
      string,
      readonly RepositoryDiagnostic[]
    >;
  },
): {
  readonly files: readonly string[];
  readonly changes: readonly FileChange[];
} {
  let selectedPath: string | undefined;
  let selectionError: unknown;
  let selectionFailed = false;
  if (options.path !== undefined) {
    try {
      selectedPath = normalizedRelativePath(root, options.path);
    } catch (error) {
      selectionFailed = true;
      selectionError = error;
    }
  }
  const selectedCandidateExists = sourceSnapshot.files.some(
    ({ path }) => path === selectedPath,
  );
  const renderAll =
    selectedPath === undefined ||
    selectedPath === "" ||
    selectionFailed ||
    !selectedCandidateExists;
  const candidates = sourceSnapshot.files.map((file) => {
    const source = sourceSnapshot.contents.get(file.path)!;
    const render = renderAll || file.path === selectedPath;
    const checkedDiagnostics = options.checkedWorkflowDiagnostics?.get(
      file.path,
    );
    if (!render && checkedDiagnostics !== undefined) {
      return {
        path: file.path,
        source,
        diagnostics: checkedDiagnostics.map(
          ({ code, filePath, line, message, start, end }) => ({
            code,
            filePath,
            line,
            message,
            ...(start === undefined ? {} : { start }),
            ...(end === undefined ? {} : { end }),
          }),
        ),
      };
    }
    return formatCandidate(
      file.path,
      source,
      options.workflowArtifactCodecObserver,
      options.indentationWidth,
      render,
    );
  });
  const diagnostics = candidates.flatMap((candidate) => candidate.diagnostics);
  if (diagnostics.length > 0) {
    throw new WorkflowFormatError(diagnostics);
  }
  if (selectionFailed) throw selectionError;
  const selected =
    selectedPath === undefined || selectedPath === ""
      ? candidates
      : candidates.filter(({ path }) => path === selectedPath);
  if (selectedPath && selected.length === 0) {
    throw new Error(
      `No workflow artifact can be formatted at ${selectedPath}.`,
    );
  }

  const changes = selected.flatMap((candidate) =>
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
  return { files: changes.map(({ path }) => path), changes };
}

async function validateProposedRepository(
  root: string,
  snapshot: RepositorySourceSnapshot,
  changes: readonly FileChange[],
  previousCheckedSnapshot: CheckedRepositorySnapshot,
): Promise<readonly RepositoryDiagnostic[]> {
  let proposed = snapshot;
  for (const change of changes) {
    if (change.content === null) continue;
    proposed = await overlayRepositorySourceSnapshot(
      root,
      proposed,
      change.path,
      change.content,
    );
  }
  const checked = await checkProposedRepositoryWithSourceSnapshot(
    root,
    proposed,
    previousCheckedSnapshot,
  );
  return checked.result.diagnostics.filter(
    ({ code }) => !code.startsWith("SPEC_INDEX_"),
  );
}

async function assertCheckedIndexUnchanged(
  root: string,
  checkedSnapshot: ReturnType<typeof readCheckedRepositorySnapshot>,
): Promise<void> {
  const indexState = checkedSnapshot?.specIndex;
  if (!indexState) {
    throw new Error("Mutation coordinator received an unchecked index state.");
  }
  const indexPath = resolve(root, "workflow/spec.index");
  let details;
  try {
    details = await lstat(indexPath);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      if (indexState.entryType === "missing") return;
      throw new Error("File changed after preflight: workflow/spec.index");
    }
    throw error;
  }
  if (
    indexState.entryType !== "regular" ||
    details.isSymbolicLink() ||
    !details.isFile()
  ) {
    throw new Error("File changed after preflight: workflow/spec.index");
  }
  if ((await readFile(indexPath, "utf8")) !== indexState.actualContents) {
    throw new Error("File changed after preflight: workflow/spec.index");
  }
}

function diagnosticKey(diagnostic: RepositoryDiagnostic): string {
  return JSON.stringify([
    diagnostic.code,
    diagnostic.filePath,
    diagnostic.line,
    diagnostic.message,
    diagnostic.start,
    diagnostic.end,
  ]);
}

function newRepositoryDiagnostics(
  previous: readonly RepositoryDiagnostic[],
  current: readonly RepositoryDiagnostic[],
): WorkflowFormatDiagnostic[] {
  const previousKeys = new Set(
    previous
      .filter(({ code }) => !code.startsWith("SPEC_INDEX_"))
      .map(diagnosticKey),
  );
  return current
    .filter((diagnostic) => !previousKeys.has(diagnosticKey(diagnostic)))
    .map((diagnostic) => ({
      code: diagnostic.code,
      filePath: diagnostic.filePath,
      line: diagnostic.line,
      message: diagnostic.message,
      ...(diagnostic.start === undefined ? {} : { start: diagnostic.start }),
      ...(diagnostic.end === undefined ? {} : { end: diagnostic.end }),
    }));
}

async function formatRepositoryUnlocked(
  rootDirectory: string,
  options: {
    readonly path?: string;
    readonly indentationWidth?: 2 | 4;
    readonly workflowArtifactCodecObserver?: RepositoryArtifactCodecObserver;
  },
): Promise<WorkflowFormatResult> {
  const root = resolve(rootDirectory);
  const snapshot = await captureRepositorySourceSnapshot(root);
  const { files } = formatPlan(root, snapshot, options);
  await assertRepositorySourceSnapshot(root, snapshot);
  return { files, written: false, cleanupWarnings: [] };
}

async function formatRepositoryMutation(
  rootDirectory: string,
  options: WorkflowFormatOptions,
): Promise<WorkflowFormatResult> {
  return executeRepositoryMutation(
    rootDirectory,
    async (context) => {
      const { root, sourceSnapshot } = context;
      const checkedData = readCheckedRepositorySnapshot(
        context.checkedSnapshot,
      );
      if (!checkedData) {
        throw new Error("Mutation coordinator received an unchecked snapshot.");
      }
      const { files, changes } = formatPlan(root, sourceSnapshot, {
        ...options,
        checkedWorkflowDiagnostics: workflowDiagnosticsByPath(
          checkedData.discovery,
        ),
      });
      return {
        changes,
        transactionOptions: options.transactionOptions,
        assertReadSnapshot: async () => {
          await options.assertReadSnapshot?.();
          await assertCheckedIndexUnchanged(root, checkedData);
        },
        validate: async (_mutationContext, proposed) => {
          const current = await validateProposedRepository(
            root,
            sourceSnapshot,
            proposed,
            context.checkedSnapshot,
          );
          const diagnostics = newRepositoryDiagnostics(
            context.checkedSnapshot.result.diagnostics,
            current,
          );
          if (diagnostics.length > 0) {
            throw new WorkflowFormatError(diagnostics);
          }
        },
        postcondition: async (_mutationContext, transaction, committed) => {
          const shouldWrite = committed.length > 0;
          if (transaction.written !== shouldWrite) {
            throw new Error("Format postcondition did not match its proposal.");
          }
          return {
            files,
            written: transaction.written,
            cleanupWarnings: transaction.cleanupWarnings,
          };
        },
      };
    },
    { observer: options.mutationObserver },
  );
}

/** Format all repository artifacts, or validate and format one repository-relative path. */
export function formatWorkflowRepository(
  rootDirectory: string,
  options: WorkflowFormatOptions,
): Promise<WorkflowFormatResult> {
  if (options.write) return formatRepositoryMutation(rootDirectory, options);
  return withRepositoryLock(rootDirectory, () =>
    formatRepositoryUnlocked(rootDirectory, options),
  );
}

/** Report formatter diagnostics with stable paths for the CLI error stream. */
export function formatWorkflowError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
