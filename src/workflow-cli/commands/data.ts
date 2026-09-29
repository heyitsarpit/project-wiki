import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { Effect, Option, Result, Schema } from "effect";
import { Command, Flag } from "effect/unstable/cli";

import type {
  WorkflowApplicationService,
  WorkflowRequest,
} from "../../workflow-application.js";
import { WorkflowDataEnvelopeSchema } from "../../workflow-data.js";
import type { WorkflowDataEnvelope } from "../../workflow-data.js";
import {
  dataExportUsage,
  dataImportUsage,
  dataUsage,
  usageError,
  versionOrHelp,
  workflow,
  writeHelpResult,
  writeWorkflowResult,
} from "../context.js";
import type { CliExecutionState, WorkflowOptions } from "../context.js";

const dataDescription = "Import and export portable workflow data.";
const exportDescription =
  "Export workflow artifacts as a portable versioned JSON envelope.";
const exportOutputDescription =
  "Write the envelope to a file instead of printing it to standard output.";
const exportExamples = [
  {
    command: "workflow data export --root ./repo",
    description: "Print the workflow data envelope to standard output.",
  },
  {
    command: "workflow data export --output ./backup.json --root ./repo",
    description: "Write the envelope to a file.",
  },
] as const;
const importDescription =
  "Import a versioned workflow data envelope from standard input.";
const importExamples = [
  {
    command: "cat backup.json | workflow data import --dry-run --root ./repo",
    description: "Preview imported files without writing them.",
  },
] as const;

function commandHelp(
  usage: string,
  description: string,
  parameters: readonly string[],
  examples: ReadonlyArray<{
    readonly command: string;
    readonly description: string;
  }>,
): string {
  return [
    usage,
    "",
    `Description: ${description}`,
    ...parameters,
    "",
    "Examples:",
    ...examples.map(
      ({ command, description: exampleDescription }) =>
        `  ${command} — ${exampleDescription}`,
    ),
    "",
  ].join("\n");
}

async function readStandardInput(): Promise<string> {
  process.stdin.setEncoding("utf8");
  const chunks: string[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
  }
  return chunks.join("");
}

function dataRoot(
  options: WorkflowOptions,
  state: CliExecutionState,
): string | undefined {
  const root = Option.getOrUndefined(options.root);
  if (root === "") {
    state.exitCode = usageError("--root requires a directory path.", dataUsage);
    return undefined;
  }
  return resolve(root ?? process.cwd());
}

function dataHelp(options: WorkflowOptions, state: CliExecutionState): void {
  state.exitCode = writeHelpResult(
    {
      ok: true,
      command: "data help",
      subcommands: ["export", "import"],
    },
    options,
    commandHelp(dataUsage, dataDescription, [], exportExamples.slice(0, 1)),
  );
}

function exportHelp(options: WorkflowOptions, state: CliExecutionState): void {
  state.exitCode = writeHelpResult(
    { ok: true, command: "data export help", usage: dataExportUsage },
    options,
    commandHelp(
      dataExportUsage,
      exportDescription,
      [`Option: --output <file> — ${exportOutputDescription}`],
      exportExamples,
    ),
  );
}

function importHelp(options: WorkflowOptions, state: CliExecutionState): void {
  state.exitCode = writeHelpResult(
    { ok: true, command: "data import help", usage: dataImportUsage },
    options,
    commandHelp(
      dataImportUsage,
      importDescription,
      ["Option: --dry-run — Preview changes without writing files."],
      importExamples,
    ),
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function exportHandler(
  input: { readonly output: Option.Option<string> },
  options: WorkflowOptions,
  state: CliExecutionState,
  applicationService: WorkflowApplicationService,
): Effect.Effect<void> {
  if (versionOrHelp(options, state, () => exportHelp(options, state)))
    return Effect.void;
  const output = Option.getOrUndefined(input.output);
  if (output === "") {
    return Effect.sync(() => {
      state.exitCode = usageError(
        "--output requires a file path.",
        dataExportUsage,
      );
    });
  }
  const root = dataRoot(options, state);
  if (!root) return Effect.void;

  const request: Extract<WorkflowRequest, { readonly op: "data.export" }> = {
    version: 1,
    op: "data.export",
    root,
  };
  return Effect.tryPromise({
    try: async () => {
      const result = await applicationService.execute(request);
      if (result.op !== request.op) {
        throw new Error("Workflow data service returned a mismatched result.");
      }
      if ("error" in result) throw new Error(result.error.message);
      if (!result.ok) throw new Error("Workflow data export failed.");

      const serialized = `${JSON.stringify(result.data, null, 2)}\n`;
      if (output === undefined) {
        process.stdout.write(serialized);
      } else {
        const outputPath = resolve(output);
        await writeFile(outputPath, serialized, "utf8");
        writeWorkflowResult(
          {
            ok: true,
            command: "data export",
            root,
            output: outputPath,
            fileCount: result.data.files.length,
          },
          {
            json: options.json,
            human: `Exported ${result.data.files.length} workflow file${result.data.files.length === 1 ? "" : "s"} to ${outputPath}.\n`,
          },
        );
      }
      return undefined;
    },
    catch: (error) => error,
  }).pipe(
    Effect.match({
      onFailure: (error) => {
        process.stderr.write(`${errorMessage(error)}\n`);
        state.exitCode = 1;
      },
      onSuccess: () => {
        state.exitCode = 0;
      },
    }),
  );
}

function decodeEnvelope(input: string): WorkflowDataEnvelope {
  let value: unknown;
  try {
    value = JSON.parse(input) as unknown;
  } catch {
    throw new Error("Input must contain one JSON workflow data envelope.");
  }
  const decoded = Schema.decodeUnknownResult(WorkflowDataEnvelopeSchema)(value);
  if (Result.isFailure(decoded)) {
    throw new Error("Expected a version 1 code-spec workflow data envelope.");
  }
  return decoded.success;
}

function importHandler(
  input: { readonly dryRun: boolean },
  options: WorkflowOptions,
  state: CliExecutionState,
  applicationService: WorkflowApplicationService,
): Effect.Effect<void> {
  if (versionOrHelp(options, state, () => importHelp(options, state)))
    return Effect.void;
  const root = dataRoot(options, state);
  if (!root) return Effect.void;

  const requestBase = { version: 1 as const, op: "data.import" as const, root };
  return Effect.tryPromise({
    try: async () => {
      const envelope = decodeEnvelope(await readStandardInput());
      const request: Extract<WorkflowRequest, { readonly op: "data.import" }> =
        {
          ...requestBase,
          input: { envelope, dryRun: input.dryRun },
        };
      const result = await applicationService.execute(request);
      if (result.op !== request.op) {
        throw new Error("Workflow data service returned a mismatched result.");
      }
      if ("error" in result) throw new Error(result.error.message);

      const human = result.ok
        ? result.data.written
          ? `Import wrote ${result.data.preview.length} file${result.data.preview.length === 1 ? "" : "s"}.\n`
          : input.dryRun && result.data.preview.length > 0
            ? `Import would change ${result.data.preview.length} file${result.data.preview.length === 1 ? "" : "s"}.\n`
            : "No workflow data changes are needed.\n"
        : `Import found ${result.data.diagnostics.length} ${result.data.diagnostics.length === 1 ? "diagnostic" : "diagnostics"}:\n${result.data.diagnostics
            .map(
              ({ filePath, line, code, message }) =>
                `${filePath}:${line}: ${code}: ${message}`,
            )
            .join("\n")}\n`;
      writeWorkflowResult(
        {
          ok: result.ok,
          command: "data import",
          root,
          ...result.data,
        },
        { json: options.json, human },
      );
      return result.ok;
    },
    catch: (error) => error,
  }).pipe(
    Effect.match({
      onFailure: (error) => {
        process.stderr.write(`${errorMessage(error)}\n`);
        state.exitCode = 1;
      },
      onSuccess: (ok) => {
        state.exitCode = ok ? 0 : 1;
      },
    }),
  );
}

function optionalStringFlag(name: string) {
  return Flag.string(name).pipe(
    Flag.atMost(1),
    Flag.map((values) => Option.fromNullishOr(values[0])),
  );
}

export function makeDataCommand(
  state: CliExecutionState,
  applicationService: WorkflowApplicationService,
) {
  const dataExport = Command.make(
    "export",
    {
      output: optionalStringFlag("output").pipe(
        Flag.withDescription(exportOutputDescription),
      ),
    },
    (input) =>
      Effect.gen(function* () {
        const options = yield* workflow;
        yield* exportHandler(input, options, state, applicationService);
      }),
  ).pipe(
    Command.withDescription(exportDescription),
    Command.withExamples(exportExamples),
  );

  const dataImport = Command.make(
    "import",
    {
      dryRun: Flag.boolean("dry-run").pipe(
        Flag.withDescription("Preview changes without writing files."),
        Flag.withDefault(false),
      ),
    },
    (input) =>
      Effect.gen(function* () {
        const options = yield* workflow;
        yield* importHandler(input, options, state, applicationService);
      }),
  ).pipe(
    Command.withDescription(importDescription),
    Command.withExamples(importExamples),
  );

  return Command.make("data", {}, () =>
    Effect.gen(function* () {
      const options = yield* workflow;
      if (versionOrHelp(options, state, () => dataHelp(options, state))) return;
      state.exitCode = usageError(dataUsage);
    }),
  ).pipe(
    Command.withDescription(dataDescription),
    Command.withExamples(exportExamples.slice(0, 1)),
    Command.withSubcommands([dataExport, dataImport]),
  );
}
