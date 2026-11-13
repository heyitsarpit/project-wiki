import { readFileSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { Effect, Option } from "effect";
import { Command, Flag } from "effect/unstable/cli";

import {
  executeRepositoryMutation,
  type RepositoryMutationObserver,
} from "../../repository-mutation.js";
import { analyzeSpecArtifact } from "../../formatter.js";
import { buildRepositoryCheckResult } from "../../repository-check.js";
import { compareRepositoryText } from "../../repository-order.js";
import type {
  RepositoryDiagnostic,
  RepositoryDiscovery,
} from "../../repository.js";
import {
  usageError,
  versionOrHelp,
  workflow,
  writeHelpResult,
  writeWorkflowResult,
} from "../context.js";
import type { CliExecutionState, WorkflowOptions } from "../context.js";
import { cmd, usage as usageLine } from "../program.js";
import { parseSourceFields } from "../field-values.js";
import type { WorkflowApplicationService } from "../../workflow-application.js";
import { validRepositorySpecPath } from "../../workflow-create-validation.js";
import {
  CreateRefusal,
  createIdentityMismatchDiagnostic,
  writeCreateRefusal,
} from "../../workflow-create-errors.js";

const usage = usageLine(
  "create spec --id <id> --path <repository-relative.spec> --set status=<status> --set basis=<basis> --set location=<location> [--set derives_from=<array>] [--set realized_by=<value>] [--set provides=<value>] [--file body=<path|->]",
);
const identifierPattern = /^[A-Za-z][A-Za-z0-9_-]*$/;

const listFields: ReadonlySet<string> = new Set(["derives_from"]);

function stringFlag(
  name: string,
  metavar: string,
  description: string,
  required: boolean,
): Flag.Flag<Option.Option<string>> {
  const base = Flag.string(name).pipe(
    Flag.withMetavar(metavar),
    Flag.withDescription(description),
  );
  if (required) {
    return Flag.between<string>(
      1,
      1,
    )(base).pipe(
      Flag.map((items): Option.Option<string> => Option.some(items[0]!)),
    );
  }
  return Flag.between<string>(
    0,
    1,
  )(base).pipe(
    Flag.map((items): Option.Option<string> => Option.fromNullishOr(items[0])),
  );
}

function failUsage(state: CliExecutionState, message: string): void {
  state.exitCode = usageError(message, `${usage}\n`);
}

function createHelp(options: WorkflowOptions, state: CliExecutionState): void {
  state.exitCode = writeHelpResult(
    {
      ok: true,
      command: "create spec help",
      usage: usage.slice("Usage: ".length),
    },
    options,
    `${usage}\n`,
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
  return {
    model: analysis.model,
    layout: analysis.layout,
    diagnostics,
    formatted: analysis.formatted,
  };
}

async function transactionDirectory(
  root: string,
  targetPath: string,
): Promise<readonly string[]> {
  const parent = dirname(targetPath).replaceAll("\\", "/");
  const segments = parent === "." ? [] : parent.split("/");
  let current = root;
  let relativeCurrent = "";
  const missing: string[] = [];
  for (const segment of segments) {
    current = `${current}/${segment}`;
    relativeCurrent = relativeCurrent ? `${relativeCurrent}/${segment}` : segment;
    if (missing.length > 0) {
      missing.push(relativeCurrent);
      continue;
    }
    try {
      const details = await lstat(current);
      if (details.isSymbolicLink() || !details.isDirectory()) {
        throw new Error(`Mutation parent must be a real directory: ${segment}`);
      }
    } catch (error) {
      if (!isNodeError(error, "ENOENT")) throw error;
      missing.push(relativeCurrent);
    }
  }
  return missing;
}

export async function createSpec(
  id: string,
  path: string,
  source: string,
  root: string,
  observer?: RepositoryMutationObserver,
): Promise<{ readonly cleanupWarnings: readonly string[] }> {
  return executeRepositoryMutation(
    root,
    async (context) => {
      const discovery = context.checkedSnapshot.discovery;
      if (!context.checkedSnapshot.result.ok) {
        throw new CreateRefusal(
          undefined,
          context.checkedSnapshot.result.diagnostics,
        );
      }
      const currentDiagnostics = artifactDiagnostics(discovery);
      if (currentDiagnostics.length) {
        throw new CreateRefusal(undefined, currentDiagnostics);
      }
      const idCollision = discovery.specs.find(
        ({ model }) => model.name === id,
      );
      if (idCollision) {
        throw new CreateRefusal(
          `Conflict: spec ID ${id} already exists at ${idCollision.path}.`,
        );
      }
      const target = resolve(root, ...path.split("/"));
      if (await pathExists(target)) {
        throw new CreateRefusal(
          `Conflict: spec path already exists at ${path}.`,
        );
      }

      const parsed = localDiagnostics(path, source);
      if (parsed.model.name && parsed.model.name !== id) {
        const identityLine = parsed.layout.lines.find(({ content }) =>
          new RegExp(`^spec\\s+${parsed.model.name}\\s*$`).test(content.trim()),
        );
        throw new CreateRefusal(undefined, [
          createIdentityMismatchDiagnostic(
            "Spec",
            path,
            id,
            parsed.model.name,
            identityLine?.number ?? 1,
            identityLine?.span,
          ),
        ]);
      }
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

      const createDirectories = await transactionDirectory(root, path);
      return {
        changes: [{ path, expected: null, content }],
        transactionOptions: { createDirectories },
        validate: async () => {
          if (proposedDiagnostics.length) {
            throw new CreateRefusal(undefined, proposedDiagnostics);
          }
        },
        postcondition: async (_mutationContext, transaction) => {
          const createdSpec = transaction.preview.some(
            (change) => change.path === path && change.action === "create",
          );
          if (!createdSpec) {
            throw new Error(`Create postcondition failed for ${path}.`);
          }
          return { cleanupWarnings: transaction.cleanupWarnings };
        },
      };
    },
    observer ? { observer } : undefined,
  );
}

export function makeCreateSpecCommand(
  state: CliExecutionState,
  applicationService: WorkflowApplicationService,
  jsonHelp = false,
) {
  return Command.make(
    "spec",
    {
      id: stringFlag(
        "id",
        "ID",
        "Required stable identifier for the new specification.",
        !jsonHelp,
      ),
      path: stringFlag(
        "path",
        "PATH",
        "Required repository-relative path ending in .spec.",
        !jsonHelp,
      ),
      set: Flag.atLeast(
        Flag.string("set").pipe(
          Flag.withMetavar("FIELD=VALUE"),
          Flag.withDescription(
            "Set specification fields; status, basis, and location are required.",
          ),
        ),
        jsonHelp ? 0 : 1,
      ),
      file: Flag.atLeast(
        Flag.string("file").pipe(
          Flag.withMetavar("body=PATH|-"),
          Flag.withDescription(
            "Read an optional specification body from a file or stdin.",
          ),
        ),
        0,
      ),
    },
    (input) =>
      Effect.gen(function* () {
        const options = yield* workflow;
        if (versionOrHelp(options, state, () => createHelp(options, state)))
          return;
        const id = Option.getOrUndefined(input.id);
        const path = Option.getOrUndefined(input.path);
        const setters = parseSourceFields(input.set, "set", listFields);
        const files = parseSourceFields(input.file, "file", listFields);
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
            return applicationService.execute({
              version: 1,
              op: "write.create.spec",
              root,
              input: { id, path, source },
            });
          },
          catch: (error) => error,
        }).pipe(
          Effect.match({
            onFailure: (error) => {
              if (error instanceof CreateRefusal) {
                writeCreateRefusal(error, options.json);
                state.exitCode = 1;
                return;
              }
              process.stderr.write(
                `${error instanceof Error ? error.message : String(error)}\n`,
              );
              state.exitCode = 1;
            },
            onSuccess: (result) => {
              if (!result.ok) {
                if (result.error.code === "WRITE_REFUSED") {
                  writeCreateRefusal(result.error, options.json);
                } else {
                  process.stderr.write(`${result.error.message}\n`);
                }
                state.exitCode = 1;
                return;
              }
              const {
                id: resultId,
                path: resultPath,
                cleanupWarnings,
              } = result.data;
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
                  command: "create spec",
                  id: resultId,
                  path: resultPath,
                  ...warningFields,
                },
                {
                  json: options.json,
                  human: `Created spec ${resultId} at ${resultPath}.\n`,
                },
              );
              state.exitCode = 0;
            },
          }),
        );
      }),
  ).pipe(
    Command.withDescription(
      `Create one specification file.`,
    ),
    Command.withExamples([
      {
        command: cmd(
          "create spec --id Runtime --path wiki/specs/runtime/Runtime.spec --set status=proposed --set basis=contract --set location=runtime",
        ),
        description: "Create a specification with its required header fields.",
      },
    ]),
  );
}
