import { lstat, readFile, realpath } from "node:fs/promises";
import {
  basename,
  dirname,
  extname,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath } from "node:url";

import {
  analyzeSpecDocument,
  formatDocument,
  SpecDocumentError,
  SpecSyntaxError,
  SpecValidationError,
  type SpecArtifactCodecObserver,
} from "./formatter.js";
import { parseDocument, type SpecDocumentKind } from "./document.js";
import type { SpecModel } from "./spec-model.js";
import {
  checkProposedRepositoryWithSourceSnapshot,
  readCheckedRepositorySnapshot,
  type CheckedRepositorySnapshot,
} from "./checked-repository.js";
import {
  overlayRepositorySourceSnapshot,
  type RepositoryDiagnostic,
  type RepositorySourceSnapshot,
} from "./repository-discovery.js";
import {
  executeRepositoryMutation,
  type RepositoryMutationObserver,
} from "./repository-mutation.js";

function usage(): string {
  return [
    "Usage: code-spec <parse|check|format> [--check|--write] <file.spec|file.md>",
    "  parse   Print the typed Spec model as JSON.",
    "  check   Parse and validate the Spec.",
    "  format  Print canonical output; --indent-width <2|4> selects spaces (default: 4).",
    "          Use --check or --write for explicit file actions.",
    "          .md input formats only the single fenced spec block.",
  ].join("\n");
}

function modelJson(model: SpecModel) {
  return {
    name: model.name,
    header: model.header,
    sections: model.sections.map(({ kind, title, target, line }) => ({
      kind,
      title,
      target,
      line,
    })),
    requirements: model.requirements,
    openItems: model.openItems,
    modelDefinitions: model.modelDefinitions,
    owners: model.owners,
    invariants: model.invariants,
    operations: model.operations.map((operation) => ({
      ...operation,
      fields: Object.fromEntries(operation.fields),
    })),
    coverage: model.coverage,
    attacks: model.attacks,
    tests: model.tests,
    composition: model.composition
      ? {
          flow: model.composition.flow,
          uses: model.composition.uses.map((use) => ({
            ...use,
            fields: Object.fromEntries(use.fields),
          })),
          boundaries: model.composition.boundaries.map((boundary) => ({
            ...boundary,
            fields: Object.fromEntries(boundary.fields),
          })),
        }
      : undefined,
  };
}

function writeDiagnostics(
  file: string,
  diagnostics: readonly { code: string; line: number; message: string }[],
) {
  for (const diagnostic of diagnostics) {
    process.stderr.write(
      `${file}:${diagnostic.line}: ${diagnostic.code}: ${diagnostic.message}\n`,
    );
  }
}

function sourceKind(file: string): SpecDocumentKind {
  return extname(file).toLowerCase() === ".md" ? "markdown" : "spec";
}

interface CliInvocation {
  readonly command: string | undefined;
  readonly formatMode: string | undefined;
  readonly indentationWidth: 2 | 4 | undefined;
  readonly fileArgument: string | undefined;
  readonly extraArguments: readonly string[];
  readonly valid: boolean;
}

function parseCliInvocation(args: readonly string[]): CliInvocation {
  const normalized = args[0] === "--" ? args.slice(1) : args;
  const command = normalized[0];
  const rest = normalized.slice(1);
  const rawArguments = rest[0] === "--" ? rest.slice(1) : rest;
  let formatMode: string | undefined;
  let indentationWidth: 2 | 4 | undefined;
  let validArguments = true;
  let sawIndentationWidth = false;
  const positionalArguments: string[] = [];
  for (let index = 0; index < rawArguments.length; index += 1) {
    const argument = rawArguments[index]!;
    if (command === "format" && ["--check", "--write"].includes(argument)) {
      if (formatMode !== undefined) validArguments = false;
      else formatMode = argument;
      continue;
    }
    if (argument === "--indent-width") {
      const value = rawArguments[index + 1];
      if (
        command !== "format" ||
        sawIndentationWidth ||
        (value !== "2" && value !== "4")
      ) {
        validArguments = false;
        if (value !== undefined && !value.startsWith("--")) index += 1;
      } else {
        sawIndentationWidth = true;
        indentationWidth = value === "2" ? 2 : 4;
        index += 1;
      }
      continue;
    }
    if (argument.startsWith("--")) {
      validArguments = false;
      continue;
    }
    positionalArguments.push(argument);
  }
  const fileArgument = positionalArguments[0];
  const extraArguments = positionalArguments.slice(1);
  const valid = Boolean(
    command &&
    fileArgument &&
    validArguments &&
    extraArguments.length === 0 &&
    ["parse", "check", "format"].includes(command) &&
    !(command !== "format" && fileArgument.startsWith("--")),
  );
  return {
    command,
    formatMode,
    indentationWidth,
    fileArgument,
    extraArguments,
    valid,
  };
}

interface PreparedWriteTarget {
  readonly absoluteFile: string;
  readonly displayFile: string;
  readonly repositoryRoot: string;
}

async function repositoryRootForTargetDirectory(
  targetDirectory: string,
): Promise<string> {
  let directory = targetDirectory;
  while (true) {
    try {
      const marker = await lstat(join(directory, ".git"));
      if (
        !marker.isSymbolicLink() &&
        (marker.isDirectory() || marker.isFile())
      ) {
        return directory;
      }
    } catch (error) {
      if (
        typeof error !== "object" ||
        error === null ||
        !("code" in error) ||
        (error.code !== "ENOENT" && error.code !== "ENOTDIR")
      ) {
        throw error;
      }
    }
    const parent = dirname(directory);
    if (parent === directory) return targetDirectory;
    directory = parent;
  }
}

async function prepareWriteTarget(
  fileArgument: string,
): Promise<PreparedWriteTarget> {
  const requestedFile = resolve(fileArgument);
  const canonicalDirectory = await realpath(dirname(requestedFile));
  const absoluteFile = join(canonicalDirectory, basename(requestedFile));
  return {
    absoluteFile,
    displayFile: requestedFile,
    repositoryRoot: await repositoryRootForTargetDirectory(canonicalDirectory),
  };
}

type CliFormatDiagnostic = {
  readonly code: string;
  readonly line: number;
  readonly message: string;
};

interface LegacyFormatWriteResult {
  readonly exitCode: number;
  readonly output?: string;
  readonly diagnostics?: readonly CliFormatDiagnostic[];
}

function formatWriteDiagnostics(
  error: unknown,
): CliFormatDiagnostic[] | undefined {
  if (error instanceof SpecSyntaxError) {
    return error.issues.map((issue) => ({
      code: issue.kind === "lexer" ? "SYNTAX_LEXER" : "SYNTAX_PARSER",
      line: issue.line,
      message: issue.message,
    }));
  }
  if (error instanceof SpecDocumentError) {
    return error.issues.map(({ code, line, message }) => ({
      code,
      line,
      message,
    }));
  }
  if (error instanceof SpecValidationError) {
    return error.diagnostics.map(({ code, line, message }) => ({
      code,
      line,
      message,
    }));
  }
  return undefined;
}

async function assertCheckedIndexUnchanged(
  root: string,
  checkedSnapshot: ReturnType<typeof readCheckedRepositorySnapshot>,
): Promise<void> {
  const indexState = checkedSnapshot?.specIndex;
  if (!indexState) {
    throw new Error("Mutation coordinator received an unchecked index state.");
  }
  const indexPath = join(root, "spec.index");
  let details;
  try {
    details = await lstat(indexPath);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      if (indexState.entryType === "missing") return;
      throw new Error("File changed after preflight: spec.index");
    }
    throw error;
  }
  if (
    indexState.entryType !== "regular" ||
    details.isSymbolicLink() ||
    !details.isFile()
  ) {
    throw new Error("File changed after preflight: spec.index");
  }
  if ((await readFile(indexPath, "utf8")) !== indexState.actualContents) {
    throw new Error("File changed after preflight: spec.index");
  }
}

function repositoryDiagnosticKey(diagnostic: RepositoryDiagnostic): string {
  return JSON.stringify([
    diagnostic.code,
    diagnostic.filePath,
    diagnostic.line,
    diagnostic.message,
    diagnostic.start,
    diagnostic.end,
  ]);
}

async function validateProposedRepository(
  root: string,
  snapshot: RepositorySourceSnapshot,
  changes: readonly {
    readonly path: string;
    readonly content: string | null;
  }[],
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

async function runLegacyFormatWrite(
  target: PreparedWriteTarget,
  observer?: SpecArtifactCodecObserver,
  mutationObserver?: RepositoryMutationObserver,
  indentationWidth?: 2 | 4,
): Promise<number> {
  const relativePath = relative(target.repositoryRoot, target.absoluteFile)
    .split(sep)
    .join("/");
  const result = await executeRepositoryMutation<LegacyFormatWriteResult>(
    target.repositoryRoot,
    async (context) => {
      const details = await lstat(target.absoluteFile);
      if (details.isSymbolicLink()) {
        throw new Error(
          "Refusing to replace a symbolic link; write to a regular file instead.",
        );
      }
      if (!details.isFile()) {
        throw new Error("Format target must be a regular file.");
      }
      const source = context.sourceSnapshot.contents.get(relativePath);
      if (source === undefined) {
        throw new Error(
          `Format target is not a repository source artifact: ${relativePath}`,
        );
      }

      const document = parseDocument(
        source,
        sourceKind(target.displayFile),
        observer?.onLayoutParse
          ? () => observer.onLayoutParse!("spec")
          : undefined,
      );
      const diagnostics: CliFormatDiagnostic[] = [
        ...document.documentIssues.map(({ code, line, message }) => ({
          code,
          line,
          message,
        })),
        ...document.layout.syntaxIssues.map((issue) => ({
          code: issue.kind === "lexer" ? "SYNTAX_LEXER" : "SYNTAX_PARSER",
          line: issue.line,
          message: issue.message,
        })),
      ];
      let formatted: string | undefined;
      if (diagnostics.length === 0) {
        try {
          formatted = formatDocument(
            document,
            observer,
            indentationWidth === undefined ? undefined : { indentationWidth },
          );
        } catch (error) {
          const formatDiagnostics = formatWriteDiagnostics(error);
          if (!formatDiagnostics) throw error;
          diagnostics.push(...formatDiagnostics);
        }
      }
      const changes =
        diagnostics.length === 0 &&
        formatted !== undefined &&
        formatted !== source
          ? [{ path: relativePath, expected: source, content: formatted }]
          : [];
      const checkedData = readCheckedRepositorySnapshot(
        context.checkedSnapshot,
      );
      if (!checkedData) {
        throw new Error("Mutation coordinator received an unchecked snapshot.");
      }

      return {
        changes,
        assertReadSnapshot: () =>
          assertCheckedIndexUnchanged(context.root, checkedData),
        validate: async (_mutationContext, proposed) => {
          if (diagnostics.length > 0) return;
          const current = await validateProposedRepository(
            context.root,
            context.sourceSnapshot,
            proposed,
            context.checkedSnapshot,
          );
          const prior = new Set(
            context.checkedSnapshot.result.diagnostics
              .filter(({ code }) => !code.startsWith("SPEC_INDEX_"))
              .map(repositoryDiagnosticKey),
          );
          const introduced = current.filter(
            (issue) => !prior.has(repositoryDiagnosticKey(issue)),
          );
          if (introduced.length > 0) {
            throw new Error(
              introduced
                .map(
                  ({ filePath, line, code, message }) =>
                    `${filePath}:${line}: ${code}: ${message}`,
                )
                .join("\n"),
            );
          }
        },
        postcondition: async (_mutationContext, transaction, committed) => {
          if (transaction.written !== committed.length > 0) {
            throw new Error("Format postcondition did not match its proposal.");
          }
          if (diagnostics.length > 0) {
            return { exitCode: 1, diagnostics };
          }
          return {
            exitCode: 0,
            output: `${target.displayFile}: ${committed.length > 0 ? "formatted" : "already formatted"}\n`,
          };
        },
      };
    },
    { observer: mutationObserver },
  );

  if (result.diagnostics) {
    writeDiagnostics(target.displayFile, result.diagnostics);
  } else if (result.output) {
    process.stdout.write(result.output);
  }
  return result.exitCode;
}

async function runCliUnlocked(
  args: readonly string[],
  observer?: SpecArtifactCodecObserver,
): Promise<number> {
  const invocation = parseCliInvocation(args);
  const { command, formatMode, fileArgument } = invocation;
  if (!invocation.valid || !command || !fileArgument) {
    process.stderr.write(`${usage()}\n`);
    return 2;
  }

  const absoluteFile = resolve(fileArgument);
  const targetFile = absoluteFile;
  const source = await readFile(targetFile, "utf8");
  const document = parseDocument(
    source,
    sourceKind(absoluteFile),
    observer?.onLayoutParse ? () => observer.onLayoutParse!("spec") : undefined,
  );
  const documentIssues = document.documentIssues.map((issue) => ({
    code: issue.code,
    line: issue.line,
    message: issue.message,
  }));
  const syntaxIssues = document.layout.syntaxIssues.map((issue) => ({
    code: issue.kind === "lexer" ? "SYNTAX_LEXER" : "SYNTAX_PARSER",
    line: issue.line,
    message: issue.message,
  }));

  if (command === "parse") {
    if (documentIssues.length || syntaxIssues.length) {
      writeDiagnostics(absoluteFile, [...documentIssues, ...syntaxIssues]);
      return 1;
    }
    const analysis = analyzeSpecDocument(document, observer);
    const readerDiagnostics = analysis.diagnostics.filter((diagnostic) =>
      [
        "UNKNOWN_TOP_LEVEL",
        "UNQUALIFIED_REFERENCE",
        "REFERENCE_SYNTAX",
        "REFERENCE_TARGET",
        "REFERENCE_SCOPE",
      ].includes(diagnostic.code),
    );
    if (readerDiagnostics.length) {
      writeDiagnostics(absoluteFile, readerDiagnostics);
      return 1;
    }
    process.stdout.write(
      `${JSON.stringify(modelJson(analysis.model), null, 2)}\n`,
    );
    return 0;
  }

  if (command === "check") {
    const analysis = analyzeSpecDocument(document, observer);
    if (analysis.diagnostics.length) {
      writeDiagnostics(absoluteFile, analysis.diagnostics);
      return 1;
    }
    process.stdout.write(`${analysis.model.name}: valid\n`);
    return 0;
  }

  try {
    const formatted = formatDocument(
      document,
      observer,
      invocation.indentationWidth === undefined
        ? undefined
        : { indentationWidth: invocation.indentationWidth },
    );
    if (formatMode === "--check") {
      const clean = formatted === source;
      process.stdout.write(
        `${absoluteFile}: ${clean ? "formatted" : "formatting needed"}\n`,
      );
      return clean ? 0 : 1;
    }
    process.stdout.write(formatted);
    return 0;
  } catch (error) {
    if (error instanceof SpecSyntaxError) {
      writeDiagnostics(
        absoluteFile,
        error.issues.map((issue) => ({
          code: issue.kind === "lexer" ? "SYNTAX_LEXER" : "SYNTAX_PARSER",
          line: issue.line,
          message: issue.message,
        })),
      );
      return 1;
    }
    if (error instanceof SpecDocumentError) {
      writeDiagnostics(absoluteFile, error.issues);
      return 1;
    }
    if (error instanceof SpecValidationError) {
      writeDiagnostics(absoluteFile, error.diagnostics);
      return 1;
    }
    throw error;
  }
}

export function runCli(
  args: readonly string[],
  observer?: SpecArtifactCodecObserver,
  mutationObserver?: RepositoryMutationObserver,
): Promise<number> {
  const invocation = parseCliInvocation(args);
  if (
    !invocation.valid ||
    invocation.command !== "format" ||
    invocation.formatMode !== "--write"
  ) {
    return runCliUnlocked(args, observer);
  }
  if (!invocation.fileArgument) return runCliUnlocked(args, observer);
  return prepareWriteTarget(invocation.fileArgument).then((target) =>
    runLegacyFormatWrite(
      target,
      observer,
      mutationObserver,
      invocation.indentationWidth,
    ),
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
) {
  runCli(process.argv.slice(2))
    .then((exitCode) => {
      process.exitCode = exitCode;
    })
    .catch((error: unknown) => {
      process.stderr.write(
        `${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exitCode = 1;
    });
}
