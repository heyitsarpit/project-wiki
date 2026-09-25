import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { formatSpec, SpecSyntaxError } from "./formatter.js";
import { parseLayout } from "./parser.js";
import { buildSpecModel } from "./spec-model.js";
import { validateSpec } from "./validator.js";

function usage(): string {
  return [
    "Usage: code-spec <parse|check|format> <file.spec>",
    "  parse   Print the typed Spec model as JSON.",
    "  check   Parse and validate the Spec.",
    "  format  Normalize line endings and trailing whitespace to canonical output.",
  ].join("\n");
}

function modelJson(source: string) {
  const model = buildSpecModel(parseLayout(source));
  return {
    name: model.name,
    header: model.header,
    sections: model.sections.map(({ kind, title, target, line }) => ({ kind, title, target, line })),
    requirements: model.requirements,
    openItems: model.openItems,
    owners: model.owners,
    invariants: model.invariants,
    operations: model.operations.map((operation) => ({
      ...operation,
      fields: Object.fromEntries(operation.fields),
    })),
    coverage: model.coverage,
    attacks: model.attacks,
    tests: model.tests,
  };
}

function writeDiagnostics(file: string, diagnostics: readonly { code: string; line: number; message: string }[]) {
  for (const diagnostic of diagnostics) {
    process.stderr.write(`${file}:${diagnostic.line}: ${diagnostic.code}: ${diagnostic.message}\n`);
  }
}

export async function runCli(args: readonly string[]): Promise<number> {
  const [command, file] = args;
  const fileArgument = args[1] === "--" ? args[2] : file;
  if (!command || !fileArgument || !["parse", "check", "format"].includes(command)) {
    process.stderr.write(`${usage()}\n`);
    return 2;
  }

  const absoluteFile = resolve(fileArgument);
  const source = await readFile(absoluteFile, "utf8");
  if (command === "parse") {
    const layout = parseLayout(source);
    if (layout.syntaxIssues.length) {
      writeDiagnostics(absoluteFile, layout.syntaxIssues.map((issue) => ({
        code: issue.kind === "lexer" ? "SYNTAX_LEXER" : "SYNTAX_PARSER",
        line: issue.line,
        message: issue.message,
      })));
      return 1;
    }
    process.stdout.write(`${JSON.stringify(modelJson(source), null, 2)}\n`);
    return 0;
  }

  if (command === "check") {
    const result = validateSpec(parseLayout(source));
    if (result.diagnostics.length) {
      writeDiagnostics(absoluteFile, result.diagnostics);
      return 1;
    }
    process.stdout.write(`${result.model.name}: valid\n`);
    return 0;
  }

  try {
    process.stdout.write(formatSpec(source));
    return 0;
  } catch (error) {
    if (error instanceof SpecSyntaxError) {
      writeDiagnostics(absoluteFile, error.issues.map((issue) => ({
        code: issue.kind === "lexer" ? "SYNTAX_LEXER" : "SYNTAX_PARSER",
        line: issue.line,
        message: issue.message,
      })));
      return 1;
    }
    throw error;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  runCli(process.argv.slice(2)).then((exitCode) => {
    process.exitCode = exitCode;
  }).catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
