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

import { applyFileTransaction } from "./file-transaction.js";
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
import { withRepositoryLock } from "./repository-lock.js";

function usage(): string {
  return [
    "Usage: code-spec <parse|check|format> [--check|--write] <file.spec|file.md>",
    "  parse   Print the typed Spec model as JSON.",
    "  check   Parse and validate the Spec.",
    "  format  Print canonical output; use --check or --write for explicit file actions.",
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
  readonly fileArgument: string | undefined;
  readonly extraArguments: readonly string[];
  readonly valid: boolean;
}

function parseCliInvocation(args: readonly string[]): CliInvocation {
  const normalized = args[0] === "--" ? args.slice(1) : args;
  const command = normalized[0];
  const rest = normalized.slice(1);
  const commandArguments = [...(rest[0] === "--" ? rest.slice(1) : rest)];
  const formatMode =
    command === "format" &&
    ["--check", "--write"].includes(commandArguments[0] ?? "")
      ? commandArguments.shift()
      : undefined;
  const fileArgument = commandArguments[0];
  const extraArguments = commandArguments.slice(1);
  const valid = Boolean(
    command &&
    fileArgument &&
    extraArguments.length === 0 &&
    ["parse", "check", "format"].includes(command) &&
    !(command !== "format" && fileArgument.startsWith("--")),
  );
  return { command, formatMode, fileArgument, extraArguments, valid };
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

async function runCliUnlocked(
  args: readonly string[],
  preparedWriteTarget?: PreparedWriteTarget,
  observer?: SpecArtifactCodecObserver,
): Promise<number> {
  const invocation = parseCliInvocation(args);
  const { command, formatMode, fileArgument } = invocation;
  if (!invocation.valid || !command || !fileArgument) {
    process.stderr.write(`${usage()}\n`);
    return 2;
  }

  const absoluteFile =
    preparedWriteTarget?.displayFile ?? resolve(fileArgument);
  const targetFile = preparedWriteTarget?.absoluteFile ?? absoluteFile;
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
    const formatted = formatDocument(document, observer);
    if (formatMode === "--check") {
      const clean = formatted === source;
      process.stdout.write(
        `${absoluteFile}: ${clean ? "formatted" : "formatting needed"}\n`,
      );
      return clean ? 0 : 1;
    }
    if (formatMode === "--write") {
      if (formatted !== source) {
        const root = preparedWriteTarget?.repositoryRoot;
        if (root === undefined) {
          throw new Error(
            "A repository lock is required before formatting a file in place.",
          );
        }
        const targetPath = relative(root, targetFile).split(sep).join("/");
        await applyFileTransaction(root, [
          { path: targetPath, expected: source, content: formatted },
        ]);
      }
      process.stdout.write(
        `${absoluteFile}: ${formatted === source ? "already formatted" : "formatted"}\n`,
      );
      return 0;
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

export type CliRepositoryLock = <A>(
  rootDirectory: string,
  operation: () => Promise<A>,
) => Promise<A>;

export function runCli(
  args: readonly string[],
  lockRepository: CliRepositoryLock = withRepositoryLock,
  observer?: SpecArtifactCodecObserver,
): Promise<number> {
  const invocation = parseCliInvocation(args);
  if (
    !invocation.valid ||
    invocation.command !== "format" ||
    invocation.formatMode !== "--write"
  ) {
    return runCliUnlocked(args, undefined, observer);
  }
  if (!invocation.fileArgument)
    return runCliUnlocked(args, undefined, observer);
  return prepareWriteTarget(invocation.fileArgument).then((target) =>
    lockRepository(target.repositoryRoot, async () => {
      if ((await lstat(target.absoluteFile)).isSymbolicLink()) {
        throw new Error(
          "Refusing to replace a symbolic link; write to a regular file instead.",
        );
      }
      return runCliUnlocked(args, target, observer);
    }),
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
