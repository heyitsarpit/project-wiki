import { lstat, readFile } from "node:fs/promises";
import { dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { applyFileTransaction } from "./file-transaction.js";
import {
  formatDocument,
  SpecDocumentError,
  SpecSyntaxError,
  SpecValidationError,
} from "./formatter.js";
import { parseDocument, validateDocument, type SpecDocumentKind } from "./document.js";
import { buildSpecModel, type SpecModel } from "./spec-model.js";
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
    process.stderr.write(`${file}:${diagnostic.line}: ${diagnostic.code}: ${diagnostic.message}\n`);
  }
}

function sourceKind(file: string): SpecDocumentKind {
  return extname(file).toLowerCase() === ".md" ? "markdown" : "spec";
}

function formatWriteTarget(args: readonly string[]): string | undefined {
  const normalized = args[0] === "--" ? args.slice(1) : args;
  if (normalized[0] !== "format") return undefined;
  const rest = normalized.slice(1);
  const commandArguments = rest[0] === "--" ? rest.slice(1) : rest;
  return commandArguments[0] === "--write" ? commandArguments[1] : undefined;
}

function repositoryRootForTarget(): string {
  return resolve(process.cwd());
}

function fileTransactionRootForTarget(absoluteFile: string): string {
  const currentRoot = resolve(process.cwd());
  const relativeTarget = relative(currentRoot, absoluteFile);
  const isWithinCurrentRoot =
    relativeTarget !== ".." &&
    !relativeTarget.startsWith(`..${sep}`) &&
    !isAbsolute(relativeTarget);
  return isWithinCurrentRoot ? currentRoot : dirname(absoluteFile);
}

async function runCliUnlocked(args: readonly string[]): Promise<number> {
  const normalized = args[0] === "--" ? args.slice(1) : [...args];
  const command = normalized[0];
  const rest = normalized.slice(1);
  const commandArguments = rest[0] === "--" ? rest.slice(1) : rest;
  const formatMode =
    command === "format" && ["--check", "--write"].includes(commandArguments[0] ?? "")
      ? commandArguments.shift()
      : undefined;
  const fileArgument = commandArguments[0];
  const extraArguments = commandArguments.slice(1);
  if (
    !command ||
    !fileArgument ||
    extraArguments.length > 0 ||
    !["parse", "check", "format"].includes(command) ||
    (command !== "format" && fileArgument?.startsWith("--"))
  ) {
    process.stderr.write(`${usage()}\n`);
    return 2;
  }

  const absoluteFile = resolve(fileArgument);
  const source = await readFile(absoluteFile, "utf8");
  const document = parseDocument(source, sourceKind(absoluteFile));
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
    const readerDiagnostics = validateDocument(document).diagnostics.filter((diagnostic) =>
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
      `${JSON.stringify(modelJson(buildSpecModel(document.layout)), null, 2)}\n`,
    );
    return 0;
  }

  if (command === "check") {
    const result = validateDocument(document);
    if (result.diagnostics.length) {
      writeDiagnostics(absoluteFile, result.diagnostics);
      return 1;
    }
    process.stdout.write(`${result.model.name}: valid\n`);
    return 0;
  }

  try {
    const formatted = formatDocument(document);
    if (formatMode === "--check") {
      const clean = formatted === source;
      process.stdout.write(`${absoluteFile}: ${clean ? "formatted" : "formatting needed"}\n`);
      return clean ? 0 : 1;
    }
    if (formatMode === "--write") {
      if (formatted !== source) {
        const root = fileTransactionRootForTarget(absoluteFile);
        const targetPath = relative(root, absoluteFile).split(sep).join("/");
        if ((await lstat(absoluteFile)).isSymbolicLink()) {
          throw new Error("Refusing to replace a symbolic link; write to a regular file instead.");
        }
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

export function runCli(args: readonly string[]): Promise<number> {
  const target = formatWriteTarget(args);
  if (target === undefined) return runCliUnlocked(args);
  const root = repositoryRootForTarget();
  return withRepositoryLock(root, () => runCliUnlocked(args));
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  runCli(process.argv.slice(2))
    .then((exitCode) => {
      process.exitCode = exitCode;
    })
    .catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
}
