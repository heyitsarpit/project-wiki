import { readFileSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { Effect, Option } from "effect";
import { Command, Flag } from "effect/unstable/cli";

import { applyFileTransaction } from "../../file-transaction.js";
import { analyzeSpecArtifact } from "../../formatter.js";
import { buildRepositoryCheckResult } from "../../repository-check.js";
import { compareRepositoryText } from "../../repository-order.js";
import {
  captureRepositorySourceSnapshot,
  discoverRepository,
  type RepositoryDiagnostic,
  type RepositoryDiscovery,
} from "../../repository.js";
import type { RepositorySourceSnapshot } from "../../repository-discovery.js";
import { withRepositoryLock } from "../../repository-lock.js";
import {
  usageError,
  versionOrHelp,
  workflow,
  writeHelpResult,
  writeWorkflowResult,
} from "../context.js";
import type { CliExecutionState, WorkflowOptions } from "../context.js";

const usage =
  "Usage: workflow write create spec --id <id> --path <repository-relative.spec> --set status=<status> --set basis=<basis> --set location=<location> [--set derives_from=<array>] [--set realized_by=<value>] [--set provides=<value>] [--file body=<path|->]";
const identifierPattern = /^[A-Za-z][A-Za-z0-9_-]*$/;

type IndexSnapshot =
  | { readonly kind: "missing" }
  | { readonly kind: "other" }
  | {
      readonly kind: "file";
      readonly device: number;
      readonly inode: number;
      readonly mode: number;
      readonly bytes: Buffer;
    };

interface ParsedFields {
  readonly values: ReadonlyMap<string, string>;
  readonly errors: readonly string[];
}

interface IndexInspection {
  readonly snapshot: IndexSnapshot;
  readonly diagnostics: readonly RepositoryDiagnostic[];
}

function parseFields(
  values: readonly string[],
  argument: string,
): ParsedFields {
  const fields = new Map<string, string>();
  const errors: string[] = [];
  for (const value of values) {
    const separator = value.indexOf("=");
    if (separator <= 0) {
      errors.push(`--${argument} must use field=value.`);
      continue;
    }
    const field = value.slice(0, separator);
    if (fields.has(field)) {
      errors.push(`--${argument} ${field} may be provided only once.`);
      continue;
    }
    fields.set(field, value.slice(separator + 1));
  }
  return { values: fields, errors };
}

function failUsage(state: CliExecutionState, message: string): void {
  state.exitCode = usageError(message, `${usage}\n`);
}

function createHelp(options: WorkflowOptions, state: CliExecutionState): void {
  state.exitCode = writeHelpResult(
    {
      ok: true,
      command: "write create spec help",
      usage: usage.slice("Usage: ".length),
    },
    options,
    `${usage}\n`,
  );
}

function validRepositorySpecPath(path: string): boolean {
  if (
    !path ||
    path.includes("\\") ||
    path.startsWith("/") ||
    /^[A-Za-z]:/.test(path)
  ) {
    return false;
  }
  const segments = path.split("/");
  if (
    !path.endsWith(".spec") ||
    segments.some(
      (segment) => !segment || segment === "." || segment === "..",
    ) ||
    segments.some(
      (segment) =>
        segment === ".git" || segment === "node_modules" || segment === "dist",
    )
  ) {
    return false;
  }
  return (
    path !== "src/language/generated" &&
    !path.startsWith("src/language/generated/") &&
    path !== "test/fixtures" &&
    !path.startsWith("test/fixtures/")
  );
}

function buildSource(
  id: string,
  fields: ReadonlyMap<string, string>,
  body: string,
): string {
  const lines = [
    `spec ${id}`,
    `status ${fields.get("status")}`,
    `basis ${fields.get("basis")}`,
    `location ${fields.get("location")}`,
  ];
  for (const field of ["derives_from", "realized_by", "provides"]) {
    const value = fields.get(field);
    if (value !== undefined) lines.push(`${field} ${value}`);
  }
  const normalizedBody = body.replace(/\r\n?/g, "\n").replace(/^\n+|\n+$/g, "");
  return `${lines.join("\n")}\n${normalizedBody ? `\n${normalizedBody}\n` : ""}`;
}

function readFieldFile(value: string): Promise<string> {
  return value === "-"
    ? Promise.resolve(readFileSync(0, "utf8"))
    : readFile(resolve(value), "utf8");
}

function isNodeError(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (isNodeError(error, "ENOENT")) return false;
    throw error;
  }
}

async function inspectIndex(
  root: string,
  discovery: RepositoryDiscovery,
): Promise<IndexInspection> {
  const path = `${root}/spec.index`;
  let snapshot: IndexSnapshot;
  try {
    const details = await lstat(path);
    snapshot =
      details.isSymbolicLink() || !details.isFile()
        ? { kind: "other" }
        : {
            kind: "file",
            device: details.dev,
            inode: details.ino,
            mode: details.mode & 0o777,
            bytes: await readFile(path),
          };
  } catch (error) {
    if (!isNodeError(error, "ENOENT")) throw error;
    snapshot = { kind: "missing" };
  }
  const expected = Buffer.from(
    discovery.specs.length
      ? `${discovery.specs.map(({ path: specPath }) => specPath).join("\n")}\n`
      : "",
    "utf8",
  );
  let diagnostic: RepositoryDiagnostic | undefined;
  if (snapshot.kind === "missing") {
    diagnostic = {
      filePath: "spec.index",
      line: 1,
      code: "SPEC_INDEX_MISSING",
      message: "spec.index is missing; run workflow repair index.",
    };
  } else if (snapshot.kind === "other") {
    diagnostic = {
      filePath: "spec.index",
      line: 1,
      code: "SPEC_INDEX_NOT_REGULAR",
      message: "spec.index must be a regular file.",
    };
  } else if (!snapshot.bytes.equals(expected)) {
    diagnostic = {
      filePath: "spec.index",
      line: 1,
      code: "SPEC_INDEX_STALE",
      message:
        "spec.index does not match discovered .spec paths; run workflow repair index.",
    };
  }
  return { snapshot, diagnostics: diagnostic ? [diagnostic] : [] };
}

function sameIndexSnapshot(
  actual: IndexSnapshot,
  expected: IndexSnapshot,
): boolean {
  if (actual.kind !== expected.kind) return false;
  if (actual.kind !== "file" || expected.kind !== "file") return true;
  return (
    actual.device === expected.device &&
    actual.inode === expected.inode &&
    actual.mode === expected.mode &&
    actual.bytes.equals(expected.bytes)
  );
}

async function assertIndexState(
  root: string,
  expected: IndexSnapshot,
  updated: string,
): Promise<void> {
  const path = `${root}/spec.index`;
  let actual: IndexSnapshot;
  try {
    const details = await lstat(path);
    actual =
      details.isSymbolicLink() || !details.isFile()
        ? { kind: "other" }
        : {
            kind: "file",
            device: details.dev,
            inode: details.ino,
            mode: details.mode & 0o777,
            bytes: await readFile(path),
          };
  } catch (error) {
    if (!isNodeError(error, "ENOENT")) throw error;
    actual = { kind: "missing" };
  }
  const isUpdatedIndex =
    expected.kind === "file" &&
    actual.kind === "file" &&
    actual.mode === expected.mode &&
    actual.bytes.toString("utf8") === updated;
  if (!sameIndexSnapshot(actual, expected) && !isUpdatedIndex) {
    throw new Error("Repository source changed after preflight: spec.index");
  }
}

function reportDiagnostics(diagnostics: readonly RepositoryDiagnostic[]): void {
  const noun = diagnostics.length === 1 ? "diagnostic" : "diagnostics";
  process.stderr.write(
    `Repository check found ${diagnostics.length} ${noun}:\n${diagnostics
      .map(
        ({ filePath, line, code, message }) =>
          `${filePath}:${line}: ${code}: ${message}`,
      )
      .join("\n")}\n`,
  );
}

function artifactDiagnostics(
  discovery: RepositoryDiscovery,
  extra: readonly RepositoryDiagnostic[] = [],
) {
  return buildRepositoryCheckResult(discovery, extra).diagnostics;
}

function localDiagnostics(path: string, source: string) {
  const analysis = analyzeSpecArtifact(source, { filePath: path });
  const diagnostics: RepositoryDiagnostic[] = [
    ...analysis.layout.syntaxIssues.map((issue) => {
      const span = analysis.layout.lines.find(
        ({ number }) => number === issue.line,
      )?.span;
      return {
        code: issue.kind === "lexer" ? "SYNTAX_LEXER" : "SYNTAX_PARSER",
        filePath: path,
        line: issue.line,
        message: issue.message,
        ...(span ? { start: span.start, end: span.end } : {}),
      };
    }),
    ...analysis.diagnostics.map(({ code, line, message, start, end }) => ({
      code,
      filePath: path,
      line,
      message,
      ...(start === undefined ? {} : { start }),
      ...(end === undefined ? {} : { end }),
    })),
  ];
  return { model: analysis.model, diagnostics, formatted: analysis.formatted };
}

function sourceSnapshotAssertion(
  root: string,
  snapshot: RepositorySourceSnapshot,
  targetPath: string,
  targetContent: string,
  indexSnapshot: IndexSnapshot,
  updatedIndex: string,
): () => Promise<void> {
  const expectedContents = new Map(snapshot.contents);
  const expectedPaths = snapshot.files.map(({ path }) => path);
  return async () => {
    const current = await captureRepositorySourceSnapshot(root);
    const currentPaths = current.files.map(({ path }) => path);
    const targetPresent = current.contents.has(targetPath);
    const wanted = targetPresent
      ? [...expectedPaths, targetPath].sort(compareRepositoryText)
      : expectedPaths;
    if (
      currentPaths.length !== wanted.length ||
      currentPaths.some((path, index) => path !== wanted[index])
    ) {
      throw new Error("Repository source inventory changed after preflight.");
    }
    for (const [path, content] of expectedContents) {
      if (current.contents.get(path) !== content)
        throw new Error(`Repository source changed after preflight: ${path}`);
    }
    if (targetPresent && current.contents.get(targetPath) !== targetContent) {
      throw new Error(
        `Repository source changed after preflight: ${targetPath}`,
      );
    }
    await assertIndexState(root, indexSnapshot, updatedIndex);
  };
}

async function transactionDirectory(
  root: string,
  targetPath: string,
): Promise<readonly string[]> {
  const parent = dirname(targetPath).replaceAll("\\", "/");
  const segments = parent === "." ? [] : parent.split("/");
  let current = root;
  let missing: string | undefined;
  for (const segment of segments) {
    current = `${current}/${segment}`;
    try {
      const details = await lstat(current);
      if (details.isSymbolicLink() || !details.isDirectory()) {
        throw new Error(`Mutation parent must be a real directory: ${segment}`);
      }
    } catch (error) {
      if (!isNodeError(error, "ENOENT")) throw error;
      if (missing !== undefined || segment !== segments.at(-1)) {
        throw new Error(
          `Cannot create ${targetPath}: parent directory ${parent} must exist before the transaction.`,
        );
      }
      missing = parent;
    }
  }
  return missing ? [missing] : [];
}

class CreateRefusal extends Error {}

async function createSpec(
  id: string,
  path: string,
  source: string,
  root: string,
): Promise<{ readonly cleanupWarnings: readonly string[] }> {
  return withRepositoryLock(root, async () => {
    const snapshot = await captureRepositorySourceSnapshot(root);
    const discovery = await discoverRepository(root, snapshot);
    const index = await inspectIndex(root, discovery);
    const currentDiagnostics = artifactDiagnostics(
      discovery,
      index.diagnostics,
    );
    if (currentDiagnostics.length) {
      reportDiagnostics(currentDiagnostics);
      throw new CreateRefusal();
    }
    const idCollision = discovery.specs.find(({ model }) => model.name === id);
    if (idCollision) {
      process.stderr.write(
        `Conflict: spec ID ${id} already exists at ${idCollision.path}.\n`,
      );
      throw new CreateRefusal();
    }
    const target = resolve(root, ...path.split("/"));
    if (await pathExists(target)) {
      process.stderr.write(`Conflict: spec path already exists at ${path}.\n`);
      throw new CreateRefusal();
    }

    const parsed = localDiagnostics(path, source);
    const content =
      parsed.diagnostics.length === 0 ? parsed.formatted! : source;
    const proposed: RepositoryDiscovery = {
      ...discovery,
      specs: [
        ...discovery.specs,
        { path, model: parsed.model, diagnostics: parsed.diagnostics },
      ].sort((left, right) => compareRepositoryText(left.path, right.path)),
    };
    const proposedDiagnostics = artifactDiagnostics(proposed);
    if (proposedDiagnostics.length) {
      reportDiagnostics(proposedDiagnostics);
      throw new CreateRefusal();
    }

    if (index.snapshot.kind !== "file") {
      throw new Error("spec.index changed after preflight.");
    }
    const indexContent = Buffer.from(
      `${proposed.specs.map(({ path: specPath }) => specPath).join("\n")}\n`,
      "utf8",
    ).toString("utf8");
    const createDirectories = await transactionDirectory(root, path);
    const assertReadSnapshot = sourceSnapshotAssertion(
      root,
      snapshot,
      path,
      content,
      index.snapshot,
      indexContent,
    );
    const transaction = await applyFileTransaction(
      root,
      [
        { path, expected: null, content },
        {
          path: "spec.index",
          expected: index.snapshot.bytes.toString("utf8"),
          content: indexContent,
        },
      ],
      { createDirectories, assertReadSnapshot },
    );
    return { cleanupWarnings: transaction.cleanupWarnings };
  });
}

export function makeCreateSpecCommand(state: CliExecutionState) {
  return Command.make(
    "spec",
    {
      id: Flag.string("id").pipe(
        Flag.atMost(1),
        Flag.map((values) => Option.fromNullishOr(values[0])),
      ),
      path: Flag.string("path").pipe(
        Flag.atMost(1),
        Flag.map((values) => Option.fromNullishOr(values[0])),
      ),
      set: Flag.atLeast(Flag.string("set"), 0),
      file: Flag.atLeast(Flag.string("file"), 0),
    },
    (input) =>
      Effect.gen(function* () {
        const options = yield* workflow;
        if (versionOrHelp(options, state, () => createHelp(options, state)))
          return;
        const id = Option.getOrUndefined(input.id);
        const path = Option.getOrUndefined(input.path);
        const setters = parseFields(input.set, "set");
        const files = parseFields(input.file, "file");
        const fields = setters.values;
        if (!id) {
          failUsage(state, "--id is required.");
          return;
        }
        if (!identifierPattern.test(id)) {
          failUsage(state, `Invalid spec ID "${id}".`);
          return;
        }
        if (!path) {
          failUsage(state, "--path is required.");
          return;
        }
        if (!validRepositorySpecPath(path)) {
          failUsage(state, `Invalid spec path "${path}".`);
          return;
        }
        if (setters.errors.length || files.errors.length) {
          failUsage(state, [...setters.errors, ...files.errors][0]!);
          return;
        }

        const invalidSet = [...fields.keys()].find(
          (field) =>
            !new Set([
              "status",
              "basis",
              "location",
              "derives_from",
              "realized_by",
              "provides",
            ]).has(field),
        );
        if (invalidSet) {
          failUsage(
            state,
            `Field ${invalidSet} is not valid for spec creation.`,
          );
          return;
        }
        const invalidFile = [...files.values.keys()].find(
          (field) => field !== "body",
        );
        if (invalidFile) {
          failUsage(
            state,
            `File field ${invalidFile} is not valid for spec creation.`,
          );
          return;
        }
        const missing = ["status", "basis", "location"].filter(
          (field) => !fields.has(field),
        );
        if (missing.length) {
          failUsage(
            state,
            `${missing.join(" and ")} ${missing.length === 1 ? "is" : "are"} required.`,
          );
          return;
        }
        const rootFlag = Option.getOrUndefined(options.root);
        if (rootFlag === "") {
          failUsage(state, "--root requires a directory path.");
          return;
        }
        const root = resolve(rootFlag ?? process.cwd());

        yield* Effect.tryPromise({
          try: async () => {
            const body = files.values.has("body")
              ? await readFieldFile(files.values.get("body")!)
              : "";
            const source = buildSource(id, fields, body);
            return createSpec(id, path, source, root);
          },
          catch: (error) => error,
        }).pipe(
          Effect.match({
            onFailure: (error) => {
              if (error instanceof CreateRefusal) {
                state.exitCode = 1;
                return;
              }
              process.stderr.write(
                `${error instanceof Error ? error.message : String(error)}\n`,
              );
              state.exitCode = 1;
            },
            onSuccess: ({ cleanupWarnings }) => {
              const warningFields =
                cleanupWarnings.length === 0
                  ? {}
                  : options.json
                    ? { warnings: cleanupWarnings }
                    : {};
              if (!options.json)
                for (const warning of cleanupWarnings)
                  process.stderr.write(`Warning: ${warning}\n`);
              writeWorkflowResult(
                {
                  ok: true,
                  command: "write create spec",
                  id: `@spec.${id}`,
                  path,
                  ...warningFields,
                },
                {
                  json: options.json,
                  human: `Created spec @spec.${id} at ${path}.\n`,
                },
              );
              state.exitCode = 0;
            },
          }),
        );
      }),
  ).pipe(
    Command.withDescription(
      "Create one distributed specification file and update spec.index atomically.",
    ),
  );
}
