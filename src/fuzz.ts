import { RECORDS_DIR, recordsPath } from "./records-dir.js";
import assert from "node:assert/strict";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  lstat,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

import {
  analyzeEpicArtifact,
  analyzePhaseTasksArtifact,
  analyzePlanArtifact,
  decodeWorkflowModelProjection,
  formatPhaseTasks,
  parseEpicTask,
  parsePhaseTasks,
  parsePlan,
} from "./workflow-artifacts.js";
import { analyzeSpecArtifact } from "./formatter.js";
import type { RepositoryDiscovery } from "./repository.js";
import { withRepositoryLock } from "./repository-lock.js";
import { executeRepositoryMutation } from "./repository-mutation.js";
import {
  validateRepository,
  getEpicProgressDetail,
  getPhaseProgressDetail,
  getTaskReadinessDetail,
  getTaskReadinessSummaries,
  getEpicProgress,
  getNextTask,
  getTaskReadiness,
  InvalidRepositoryError,
} from "./repository-graph.js";
import { checkRepositoryWithDiscovery } from "./repository-check.js";
import {
  applyFileTransaction,
  type FileChange,
  type FileTransactionOptions,
  type FileTransactionResult,
} from "./file-transaction.js";
import { parseLayout } from "./parser.js";
import { buildSpecModel, decodeSpecModelProjection } from "./spec-model.js";
import { runWorkflowCli } from "./workflow-cli.js";
import { helpText } from "./workflow-cli/context.js";
import { CLI_NAME, cmd } from "./workflow-cli/program.js";
import { runIncrementalParityTrace } from "./test/helpers/incremental-parity.js";

export type FuzzBoundaryId =
  | "syntax-multiline"
  | "schema-diagnostics"
  | "reference-graph"
  | "checked-reference-graph"
  | "cli-argv-path"
  | "repository-lock"
  | "transaction-fault"
  | "coordinator-transaction-fault"
  | "incremental-parity";

export interface FuzzCaseIdentity {
  readonly seed: number;
  readonly boundary: FuzzBoundaryId;
  readonly caseIndex: number;
}

export interface FuzzBoundaryDefinition {
  readonly id: FuzzBoundaryId;
  readonly kind: "memory" | "temporary";
  readonly routineCases: number;
  readonly extendedCases: number;
}

export const FUZZ_BOUNDARIES: readonly FuzzBoundaryDefinition[] = [
  {
    id: "syntax-multiline",
    kind: "memory",
    routineCases: 64,
    extendedCases: 1_000,
  },
  {
    id: "schema-diagnostics",
    kind: "memory",
    routineCases: 64,
    extendedCases: 1_000,
  },
  {
    id: "reference-graph",
    kind: "memory",
    routineCases: 64,
    extendedCases: 1_000,
  },
  {
    id: "checked-reference-graph",
    kind: "temporary",
    routineCases: 4,
    extendedCases: 16,
  },
  {
    id: "cli-argv-path",
    kind: "temporary",
    routineCases: 4,
    extendedCases: 128,
  },
  {
    id: "repository-lock",
    kind: "temporary",
    routineCases: 4,
    extendedCases: 128,
  },
  {
    id: "transaction-fault",
    kind: "temporary",
    routineCases: 4,
    extendedCases: 128,
  },
  {
    id: "coordinator-transaction-fault",
    kind: "temporary",
    routineCases: 4,
    extendedCases: 128,
  },
  {
    id: "incremental-parity",
    kind: "temporary",
    routineCases: 4,
    extendedCases: 8,
  },
];

export const ROUTINE_SEEDS = [1, 24_301, 12_648_430] as const;
const MAX_CASE_INPUT_BYTES = 8_192;
const MAX_GENERATED_TEXT_BYTES = 4_096;
const MAX_GENERATED_DEPTH = 6;
const MAX_GENERATED_COLLECTION = 12;

export interface CaseRandom {
  nextUint(): number;
  int(maxExclusive: number): number;
  bool(): boolean;
  pick<T>(items: readonly T[]): T;
}

export type FuzzTreeEntrySnapshot =
  | { readonly kind: "directory"; readonly mode: number }
  | { readonly kind: "file"; readonly mode: number; readonly content: string }
  | { readonly kind: "symlink"; readonly target: string };

/** The random stream is a pure function of the complete replay identity. */
export function createCaseRandom(
  seed: number,
  boundary: FuzzBoundaryId,
  caseIndex: number,
): CaseRandom {
  let state = 0x811c9dc5;
  const identity = `${seed >>> 0}\u0000${boundary}\u0000${caseIndex}`;
  for (const character of identity) {
    state = Math.imul(state ^ character.codePointAt(0)!, 0x01000193) >>> 0;
  }
  state ^= state >>> 16;
  if (state === 0) state = 0x6d2b79f5;

  const nextUint = (): number => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state;
  };
  return {
    nextUint,
    int(maxExclusive) {
      if (
        !Number.isInteger(maxExclusive) ||
        maxExclusive < 1 ||
        maxExclusive > 0x1_0000_0000
      ) {
        throw new RangeError(`Invalid fuzz random bound: ${maxExclusive}`);
      }
      return nextUint() % maxExclusive;
    },
    bool() {
      return (nextUint() & 1) === 1;
    },
    pick<T>(items: readonly T[]): T {
      if (!items.length)
        throw new RangeError("Cannot choose from an empty fuzz collection.");
      return items[nextUint() % items.length]!;
    },
  };
}

export type FuzzCommand =
  | { readonly mode: "profile"; readonly profile: "routine" | "extended" }
  | {
      readonly mode: "case";
      readonly seed: number;
      readonly boundary: FuzzBoundaryId;
      readonly caseIndex: number;
    }
  | { readonly mode: "help" };

export class FuzzUsageError extends Error {
  override readonly name = "FuzzUsageError";
}

function boundaryById(value: string): FuzzBoundaryDefinition | undefined {
  return FUZZ_BOUNDARIES.find(({ id }) => id === value);
}

/** Parse only the documented replay form, so a typo cannot silently broaden the run. */
export function parseFuzzArguments(args: readonly string[]): FuzzCommand {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    return { mode: "help" };
  }
  if (args.length === 0) return { mode: "profile", profile: "routine" };

  let extended = false;
  const seen = new Set<string>();
  const values = new Map<string, string>();
  for (const argument of args) {
    if (argument === "--extended") {
      if (extended)
        throw new FuzzUsageError("--extended may be specified once.");
      extended = true;
      continue;
    }
    const match = /^--(seed|boundary|case)=([^=]+)$/.exec(argument);
    if (!match)
      throw new FuzzUsageError(
        `Unknown or malformed fuzz argument: ${argument}`,
      );
    const [, key, value] = match;
    if (seen.has(key!))
      throw new FuzzUsageError(`--${key} may be specified once.`);
    seen.add(key!);
    values.set(key!, value!);
  }

  if (extended) {
    if (values.size)
      throw new FuzzUsageError(
        "--extended cannot be combined with single-case replay.",
      );
    return { mode: "profile", profile: "extended" };
  }
  if (values.size !== 3) {
    throw new FuzzUsageError(
      "Single-case replay requires --seed, --boundary, and --case.",
    );
  }

  const seedText = values.get("seed")!;
  const caseText = values.get("case")!;
  if (!/^[1-9]\d*$/.test(seedText) || !/^(?:0|[1-9]\d*)$/.test(caseText)) {
    throw new FuzzUsageError(
      "Seed and case index must be unsigned decimal integers.",
    );
  }
  const seed = Number(seedText);
  const caseIndex = Number(caseText);
  if (!Number.isSafeInteger(seed) || seed > 0xffff_ffff) {
    throw new FuzzUsageError("--seed must be between 1 and 4294967295.");
  }
  if (!Number.isSafeInteger(caseIndex)) {
    throw new FuzzUsageError("--case must be a safe non-negative integer.");
  }

  const boundary = boundaryById(values.get("boundary")!);
  if (!boundary) {
    throw new FuzzUsageError(
      `Boundary is not implemented: ${values.get("boundary")}`,
    );
  }
  if (caseIndex >= boundary.extendedCases) {
    throw new FuzzUsageError(
      `--case for ${boundary.id} must be between 0 and ${boundary.extendedCases - 1}.`,
    );
  }
  return { mode: "case", seed, boundary: boundary.id, caseIndex };
}

interface FuzzCaseContext {
  readonly seed: number;
  readonly boundary: FuzzBoundaryId;
  readonly caseIndex: number;
  readonly random: CaseRandom;
  readonly sandboxRoot?: string;
  captureInput(
    input: unknown,
    stillFails?: (candidate: string) => boolean | Promise<boolean>,
  ): void;
  getInput(): string | undefined;
  getShrinkVerifier():
    | ((candidate: string) => boolean | Promise<boolean>)
    | undefined;
}

function makeContext(
  seed: number,
  boundary: FuzzBoundaryId,
  caseIndex: number,
  sandboxRoot?: string,
): FuzzCaseContext {
  let input: string | undefined;
  let shrinkVerifier:
    | ((candidate: string) => boolean | Promise<boolean>)
    | undefined;
  return {
    seed,
    boundary,
    caseIndex,
    random: createCaseRandom(seed, boundary, caseIndex),
    ...(sandboxRoot !== undefined ? { sandboxRoot } : {}),
    captureInput(value, stillFails) {
      const encoded =
        typeof value === "string" ? value : JSON.stringify(value, null, 2);
      if (encoded === undefined)
        throw new TypeError("Fuzz input must serialize to text.");
      const bytes = Buffer.byteLength(encoded, "utf8");
      if (bytes > MAX_CASE_INPUT_BYTES) {
        throw new RangeError(
          `Generated fuzz input is ${bytes} bytes; maximum is ${MAX_CASE_INPUT_BYTES}.`,
        );
      }
      input = encoded;
      shrinkVerifier = stillFails;
    },
    getInput() {
      return input;
    },
    getShrinkVerifier() {
      return shrinkVerifier;
    },
  };
}

function encodedCandidate(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

function recordValue(input: unknown): Record<string, unknown> | undefined {
  if (typeof input !== "object" || input === null || Array.isArray(input))
    return undefined;
  return input as Record<string, unknown>;
}

function transactionScenarioWithChanges(
  record: Record<string, unknown>,
  changes: readonly FileChange[],
): Record<string, unknown> {
  const expectedBefore = Object.fromEntries(
    changes.flatMap((change) =>
      change.expected === null ? [] : [[change.path, change.expected]],
    ),
  );
  const expectedAfter = Object.fromEntries(
    changes.flatMap((change) =>
      change.content === null ? [] : [[change.path, change.content]],
    ),
  );
  const expectedActions = changes
    .map((change) => ({
      path: change.path,
      action:
        change.content === null
          ? "delete"
          : change.expected === null
            ? "create"
            : "update",
    }))
    .sort((left, right) =>
      left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
    );
  return { ...record, changes, expectedBefore, expectedAfter, expectedActions };
}

type WorkflowSchemaKind = "plan" | "epic" | "phase-tasks";

interface ExpectedWorkflowSchemaDiagnostic {
  readonly code: "WORKFLOW_MODEL_SCHEMA";
  readonly filePath: string;
  readonly line: number;
  readonly path: string;
}

interface WorkflowSchemaScenario {
  readonly kind: WorkflowSchemaKind;
  readonly filePath: string;
  readonly projection: unknown;
  readonly expected: {
    readonly admitted: boolean;
    readonly diagnostics: readonly ExpectedWorkflowSchemaDiagnostic[];
  };
}

interface ExpectedSpecSchemaDiagnostic {
  readonly code: "SPEC_MODEL_SCHEMA";
  readonly line: number;
  readonly path: string;
}

interface SpecSchemaScenario {
  readonly kind: "spec-schema";
  readonly source: string;
  readonly projection: unknown;
  readonly expected: {
    readonly admitted: boolean;
    readonly diagnostics: readonly ExpectedSpecSchemaDiagnostic[];
  };
}

type SchemaDiagnosticsScenario = WorkflowSchemaScenario | SpecSchemaScenario;

function schemaDiagnosticPath(message: string): string {
  const match = / at (model(?:\.[A-Za-z0-9_-]+|\[\d+\])*)\.$/.exec(message);
  return match?.[1] ?? "<missing-schema-path>";
}

function schemaScenarioForCase(
  random: CaseRandom,
  caseIndex: number,
): WorkflowSchemaScenario {
  const mode = caseIndex % 6;
  const id = `${mode < 2 ? "Plan" : mode < 4 ? "Epic" : "Task"}${random.int(100_000)}`;
  const invalid = mode % 2 === 1;
  const title = `Generated ${randomWord(random)}`;
  const invalidLine = mode < 2 ? 23 : mode < 4 ? 29 : 41;

  if (mode < 2) {
    const filePath = `${RECORDS_DIR}/plans/${id}.plan`;
    return {
      kind: "plan",
      filePath,
      projection: {
        kind: "plan",
        id,
        line: 1,
        filePath,
        title,
        status: "active",
        goal: `First paragraph ${randomWord(random)}.\n\nSecond paragraph ${randomWord(random)}.`,
        outcomes: [
          { id: "O1", title: `Outcome ${randomWord(random)}`, line: 11 },
        ],
        decisions: invalid
          ? [
              {
                id: "D1",
                title: "Decision",
                description: 42,
                line: invalidLine,
              },
            ]
          : [{ id: "D1", title: `Decision ${randomWord(random)}`, line: 13 }],
        constraints: [],
        questions: [],
        verification: [],
      },
      expected: {
        admitted: !invalid,
        diagnostics: invalid
          ? [
              {
                code: "WORKFLOW_MODEL_SCHEMA",
                filePath,
                line: invalidLine,
                path: "model.decisions[0].description",
              },
            ]
          : [],
      },
    };
  }

  if (mode < 4) {
    const epicId = id;
    const filePath = `${RECORDS_DIR}/tasks/${epicId}/epic.task`;
    return {
      kind: "epic",
      filePath,
      projection: {
        kind: "epic",
        id: epicId,
        line: 1,
        filePath,
        title,
        status: "active",
        description: `Epic context ${randomWord(random)}.\n\nAdditional context ${randomWord(random)}.`,
        blockedBy: [
          {
            kind: "task",
            epicId: "PriorEpic",
            taskId: invalid ? 17 : "T2A",
            value: "@task.PriorEpic.T2A",
            line: invalidLine,
          },
        ],
        derivesFrom: [
          {
            kind: "plan",
            planId: "RebuildWorkflow",
            objectId: "O1",
            value: "@plan.RebuildWorkflow.O1",
            line: 31,
          },
        ],
      },
      expected: {
        admitted: !invalid,
        diagnostics: invalid
          ? [
              {
                code: "WORKFLOW_MODEL_SCHEMA",
                filePath,
                line: invalidLine,
                path: "model.blockedBy[0].taskId",
              },
            ]
          : [],
      },
    };
  }

  const epicId = `Epic${random.int(100_000)}`;
  const phaseId = "P1";
  const filePath = `${RECORDS_DIR}/tasks/${epicId}/${phaseId}.task`;
  const commentLine = invalidLine;
  return {
    kind: "phase-tasks",
    filePath,
    projection: {
      kind: "phase-tasks",
      epicId,
      id: phaseId,
      line: 1,
      filePath,
      title,
      tasks: [
        {
          id: "T1",
          title: `Task ${randomWord(random)}`,
          status: "open",
          priority: "medium",
          parent: [],
          blockedBy: [],
          derivesFrom: [],
          satisfies: [],
          labels: ["generated", randomWord(random)],
          comments: [
            {
              timestamp: "2026-09-27",
              text: invalid
                ? 0
                : `Progress ${randomWord(random)}.\n\nNext paragraph.`,
              line: commentLine,
            },
          ],
          line: 37,
        },
      ],
    },
    expected: {
      admitted: !invalid,
      diagnostics: invalid
        ? [
            {
              code: "WORKFLOW_MODEL_SCHEMA",
              filePath,
              line: commentLine,
              path: "model.tasks[0].comments[0].text",
            },
          ]
        : [],
    },
  };
}

function makeSpecSchemaScenario(
  source: string,
  invalid: boolean,
): SpecSchemaScenario {
  const model = buildSpecModel(parseLayout(source));
  const requirementIndex = model.roots.findIndex(
    (root) => root.content === "requirements",
  );
  const requirements = model.roots[requirementIndex];
  assert.ok(requirements, "generated Spec schema case includes requirements");
  const record = requirements.children[0];
  assert.ok(record, "generated Spec schema case includes a requirement");
  const sourceField = record.children[0];
  assert.ok(sourceField, "generated requirement includes a source field");
  const path = "model.roots[0].children[0].children[0].content";
  const compactModel = {
    ...model,
    sections: [],
    lines: [],
    roots: [requirements],
    declarations: [],
    references: [],
    requirements: [],
    openItems: [],
    modelDefinitions: [],
    invariants: [],
    operations: [],
    coverage: [],
    attacks: [],
    tests: [],
    owners: [],
  };
  const projection: unknown = invalid
    ? {
        ...compactModel,
        roots: [
          {
            ...requirements,
            children: [
              {
                ...record,
                children: [{ ...sourceField, content: 42 }],
              },
            ],
          },
        ],
      }
    : compactModel;

  return {
    kind: "spec-schema",
    source,
    projection,
    expected: {
      admitted: !invalid,
      diagnostics: invalid
        ? [{ code: "SPEC_MODEL_SCHEMA", line: sourceField.line, path }]
        : [],
    },
  };
}

function specSchemaScenarioForCase(
  random: CaseRandom,
  invalid: boolean,
): SpecSchemaScenario {
  const word = randomWord(random);
  const source = [
    "spec FuzzSchema",
    "status proposed",
    "basis inferred",
    "location design/spec.md",
    "requirements",
    "    R1",
    `        source generated ${word}`,
    `        must preserve the projected model ${word}`,
    "tests",
    `    T1 verifies generated ${word}`,
  ].join("\n");
  return makeSpecSchemaScenario(source, invalid);
}

export function schemaDiagnosticsScenarioForCase(
  random: CaseRandom,
  caseIndex: number,
): SchemaDiagnosticsScenario {
  const schemaSlot = caseIndex % 8;
  if (schemaSlot >= 6)
    return specSchemaScenarioForCase(random, schemaSlot === 7);
  return schemaScenarioForCase(random, caseIndex);
}

function minimalSchemaScenario(
  scenario: WorkflowSchemaScenario,
): WorkflowSchemaScenario {
  const invalid = !scenario.expected.admitted;
  const line = scenario.expected.diagnostics[0]?.line ?? 2;
  const path = scenario.expected.diagnostics[0]?.path;
  const filename = basename(scenario.filePath);
  const id = filename.replace(/\.(?:plan|task)$/, "");

  if (scenario.kind === "plan") {
    return {
      ...scenario,
      projection: {
        kind: "plan",
        id,
        line: 1,
        filePath: scenario.filePath,
        title: "X",
        goal: "X",
        outcomes: [],
        decisions:
          invalid && path === "model.decisions[0].description"
            ? [{ id: "D1", title: "X", description: 0, line }]
            : [],
        constraints: [],
        questions: [],
        verification: [],
      },
    };
  }

  if (scenario.kind === "epic") {
    const epicId = scenario.filePath.split("/")[2] ?? "Epic";
    return {
      ...scenario,
      projection: {
        kind: "epic",
        id: epicId,
        line: 1,
        filePath: scenario.filePath,
        title: "X",
        status: "active",
        blockedBy:
          invalid && path === "model.blockedBy[0].taskId"
            ? [
                {
                  kind: "task",
                  epicId: "E",
                  taskId: 0,
                  value: "@task.E.T1",
                  line,
                },
              ]
            : [],
        derivesFrom: [],
      },
    };
  }

  const epicId = scenario.filePath.split("/")[2] ?? "Epic";
  return {
    ...scenario,
    projection: {
      kind: "phase-tasks",
      epicId,
      id: id || "P1",
      line: 1,
      filePath: scenario.filePath,
      title: "X",
      tasks:
        invalid && path === "model.tasks[0].comments[0].text"
          ? [
              {
                id: "T1",
                title: "X",
                status: "open",
                priority: "medium",
                parent: [],
                blockedBy: [],
                derivesFrom: [],
                satisfies: [],
                labels: [],
                comments: [{ timestamp: "2026-09-27", text: 0, line }],
                line: 3,
              },
            ]
          : [],
    },
  };
}

function minimalSpecSchemaScenario(
  scenario: SpecSchemaScenario,
): SpecSchemaScenario {
  const source = [
    "spec X",
    "status proposed",
    "basis inferred",
    "location x",
    "requirements",
    "    R1",
    "        source x",
    "        must x",
  ].join("\n");
  return makeSpecSchemaScenario(source, !scenario.expected.admitted);
}

function minimalSchemaDiagnosticsScenario(
  scenario: SchemaDiagnosticsScenario,
): SchemaDiagnosticsScenario {
  return scenario.kind === "spec-schema"
    ? minimalSpecSchemaScenario(scenario)
    : minimalSchemaScenario(scenario);
}

function assertWorkflowSchemaScenario(scenario: WorkflowSchemaScenario): void {
  const decode = () => {
    switch (scenario.kind) {
      case "plan":
        return decodeWorkflowModelProjection(
          "plan",
          scenario.projection,
          scenario.filePath,
        );
      case "epic":
        return decodeWorkflowModelProjection(
          "epic",
          scenario.projection,
          scenario.filePath,
        );
      case "phase-tasks":
        return decodeWorkflowModelProjection(
          "phase-tasks",
          scenario.projection,
          scenario.filePath,
        );
    }
  };
  const result = decode();
  const repeated = decode();
  assert.deepEqual(repeated, result, "schema diagnostics must be repeatable");
  assert.equal(result.admitted, scenario.expected.admitted);
  if (scenario.expected.admitted) {
    assert.ok(result.admitted);
    assert.deepEqual(
      result.model,
      scenario.projection,
      "valid schema decoding must preserve model data",
    );
  }
  assert.deepEqual(
    result.diagnostics.map(({ code, filePath, line, message }) => ({
      code,
      filePath,
      line,
      path: schemaDiagnosticPath(message),
    })),
    scenario.expected.diagnostics,
  );
}

function specSchemaDiagnosticPath(message: string): string {
  const match = / at (model\.roots(?:\.[A-Za-z0-9_-]+|\[\d+\])*)\.$/.exec(
    message,
  );
  return match?.[1] ?? "<missing-schema-path>";
}

function assertSpecSchemaScenario(scenario: SpecSchemaScenario): void {
  let decodeCount = 0;
  const decode = () =>
    decodeSpecModelProjection(scenario.projection, (kind) => {
      assert.equal(kind, "spec");
      decodeCount += 1;
    });
  const result = decode();
  const repeated = decode();
  assert.equal(
    decodeCount,
    2,
    "Spec schema admission should be observed once per decode",
  );
  assert.deepEqual(
    repeated,
    result,
    "Spec schema diagnostics must be repeatable",
  );
  assert.equal(result.admitted, scenario.expected.admitted);
  if (scenario.expected.admitted) {
    assert.deepEqual(
      result.model,
      scenario.projection,
      "valid Spec schema decoding must preserve model data",
    );
  }
  assert.deepEqual(
    result.diagnostics.map(({ code, line, message }) => ({
      code,
      line,
      path: specSchemaDiagnosticPath(message),
    })),
    scenario.expected.diagnostics,
  );
}

function workflowSchemaScenarioStillFails(candidate: string): boolean {
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(candidate) as Record<string, unknown>;
  } catch {
    return false;
  }
  if (
    (value.kind !== "plan" &&
      value.kind !== "epic" &&
      value.kind !== "phase-tasks") ||
    typeof value.filePath !== "string" ||
    !value.expected ||
    typeof value.expected !== "object" ||
    !("admitted" in value.expected) ||
    !Array.isArray((value.expected as { diagnostics?: unknown }).diagnostics)
  ) {
    return false;
  }
  try {
    assertWorkflowSchemaScenario(value as unknown as WorkflowSchemaScenario);
    return false;
  } catch {
    return true;
  }
}

function schemaDiagnosticsScenarioStillFails(candidate: string): boolean {
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(candidate) as Record<string, unknown>;
  } catch {
    return false;
  }
  if (value.kind !== "spec-schema")
    return workflowSchemaScenarioStillFails(candidate);
  const expected = recordValue(value.expected);
  if (
    typeof value.source !== "string" ||
    !("projection" in value) ||
    !expected ||
    typeof expected.admitted !== "boolean" ||
    !Array.isArray(expected.diagnostics) ||
    expected.diagnostics.some((diagnostic) => {
      const entry = recordValue(diagnostic);
      return (
        !entry ||
        entry.code !== "SPEC_MODEL_SCHEMA" ||
        !Number.isSafeInteger(entry.line) ||
        (entry.line as number) < 1 ||
        typeof entry.path !== "string"
      );
    })
  ) {
    return false;
  }
  try {
    assertSpecSchemaScenario(value as unknown as SpecSchemaScenario);
    return false;
  } catch {
    return true;
  }
}

export function verifySchemaDiagnosticsScenarioForShrinking(
  candidate: string,
): boolean {
  return schemaDiagnosticsScenarioStillFails(candidate);
}

interface RepositoryLockScenario {
  readonly kind: "repository-lock";
  readonly mode: number;
  readonly useAlias: boolean;
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  resolve(value: T): void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

async function awaitLockBarrier<T>(
  promise: Promise<T>,
  label: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Lock barrier did not fire: ${label}`)),
          2_000,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function assertRepositoryLockScenario(
  scenario: RepositoryLockScenario,
  sandboxRoot: string,
): Promise<void> {
  if (
    !Number.isInteger(scenario.mode) ||
    scenario.mode < 0 ||
    scenario.mode > 3
  ) {
    throw new TypeError("Invalid repository-lock fuzz mode.");
  }
  const caseRoot = join(sandboxRoot, "repository-lock-case");
  const root = join(caseRoot, "repo");
  const alias = join(caseRoot, "repo-alias");
  await rm(caseRoot, { recursive: true, force: true });
  await mkdir(root, { recursive: true });
  await symlink(root, alias, "dir");

  const events: string[] = [];
  const firstEntered = deferred<void>();
  const releaseFirst = deferred<void>();
  const contended = deferred<void>();
  const secondEntered = deferred<void>();
  const controller = scenario.mode === 0 ? undefined : new AbortController();

  const first = withRepositoryLock(root, async () => {
    events.push("first:start");
    firstEntered.resolve(undefined);
    await releaseFirst.promise;
    if (scenario.mode === 2) {
      events.push("first:throw");
      throw new Error("fuzz injected protected-operation failure");
    }
    events.push("first:end");
  });
  const firstResult = first.then(
    () => ({ ok: true as const }),
    (error: unknown) => ({ ok: false as const, error }),
  );

  let second: Promise<void> | undefined;
  try {
    await awaitLockBarrier(firstEntered.promise, "first writer entered");
    second = withRepositoryLock(
      scenario.useAlias ? alias : root,
      async () => {
        events.push("second:start");
        secondEntered.resolve(undefined);
        events.push("second:end");
      },
      {
        onContended: () => contended.resolve(undefined),
        ...(controller ? { signal: controller.signal } : {}),
      },
    );

    const observed = await awaitLockBarrier(
      Promise.race([
        contended.promise.then(() => "contended" as const),
        secondEntered.promise.then(() => "entered" as const),
      ]),
      "queued writer contention or unexpected entry",
    );
    assert.equal(
      observed,
      "contended",
      "the second writer must encounter the held OS lock",
    );
    assert.equal(events.includes("second:start"), false);

    if (scenario.mode !== 0) {
      controller!.abort(new Error("fuzz cancelled waiting writer"));
      const secondResult = await awaitLockBarrier(
        second.then(
          () => "resolved" as const,
          () => "rejected" as const,
        ),
        "cancelled waiter settled",
      );
      assert.equal(secondResult, "rejected");
      assert.equal(events.includes("second:start"), false);

      releaseFirst.resolve(undefined);
      const firstOutcome = await firstResult;
      if (scenario.mode === 2) {
        assert.equal(firstOutcome.ok, false);
        if (!firstOutcome.ok) {
          assert.ok(firstOutcome.error instanceof Error);
          assert.match(
            firstOutcome.error.message,
            /fuzz injected protected-operation failure/,
          );
        }
      } else {
        assert.deepEqual(firstOutcome, { ok: true });
      }
      await withRepositoryLock(root, async () => {
        events.push("third:start");
        events.push("third:end");
      });
      const firstTerminal = scenario.mode === 2 ? "first:throw" : "first:end";
      assert.deepEqual(events, [
        "first:start",
        firstTerminal,
        "third:start",
        "third:end",
      ]);
    } else {
      releaseFirst.resolve(undefined);
      assert.deepEqual(await firstResult, { ok: true });
      await second;
      assert.deepEqual(events, [
        "first:start",
        "first:end",
        "second:start",
        "second:end",
      ]);
    }

    const stateHome = process.env.XDG_STATE_HOME;
    assert.ok(stateHome);
    const lockDirectory = join(stateHome, "workflow", "locks");
    const lockFiles = await readdir(lockDirectory);
    assert.equal(
      lockFiles.length,
      1,
      "a symlink alias must resolve to the same lock identity",
    );
    assert.deepEqual(
      await readdir(root),
      [],
      "lock files stay outside the repository",
    );
  } finally {
    releaseFirst.resolve(undefined);
    if (second) await Promise.allSettled([second]);
    await Promise.allSettled([firstResult]);
  }
}

function repositoryLockScenarioStillFails(
  candidate: string,
  sandboxRoot: string,
): Promise<boolean> {
  let scenario: RepositoryLockScenario;
  try {
    scenario = JSON.parse(candidate) as RepositoryLockScenario;
  } catch {
    return Promise.resolve(false);
  }
  if (
    scenario.kind !== "repository-lock" ||
    !Number.isInteger(scenario.mode) ||
    scenario.mode < 0 ||
    scenario.mode > 3 ||
    typeof scenario.useAlias !== "boolean"
  ) {
    return Promise.resolve(false);
  }
  return assertRepositoryLockScenario(scenario, sandboxRoot).then(
    () => false,
    () => true,
  );
}

/** Return stable, smaller boundary-shaped inputs to make a failing case easier to inspect. */
export function shrinkFuzzInput(
  boundary: FuzzBoundaryId,
  input: string,
): readonly string[] {
  const candidates: string[] = [];
  const add = (value: unknown): void => {
    const encoded = encodedCandidate(value);
    if (Buffer.byteLength(encoded, "utf8") < Buffer.byteLength(input, "utf8")) {
      candidates.push(encoded);
    }
  };

  let parsed: unknown;
  try {
    parsed = JSON.parse(input) as unknown;
  } catch {
    parsed = undefined;
  }
  const record = recordValue(parsed);
  if (boundary === "syntax-multiline") {
    if (record?.kind === "artifact-codec") {
      for (const candidate of shrinkArtifactCodecScenario(record))
        add(candidate);
    } else {
      const source =
        record && typeof record.source === "string" ? record.source : input;
      const lines = source.split(/\r?\n/);
      if (
        record &&
        typeof record.goal === "string" &&
        Number.isInteger(record.mode)
      ) {
        const goalStart = lines.findIndex((line) => line === "    goal");
        const goalEnd =
          goalStart < 0
            ? -1
            : lines.findIndex(
                (line, index) =>
                  index > goalStart &&
                  line.trim() !== "" &&
                  line.startsWith("    ") &&
                  !line.startsWith("        "),
              );
        if (goalStart >= 0 && goalEnd > goalStart + 2) {
          const originalGoalLines = lines.slice(goalStart + 1, goalEnd);
          const paragraphEnd = originalGoalLines.findIndex(
            (line) => line.trim() === "",
          );
          const keepCount =
            paragraphEnd > 0
              ? paragraphEnd
              : Math.max(2, Math.ceil(originalGoalLines.length / 2));
          const reducedLines = originalGoalLines.slice(0, keepCount);
          const reducedGoal = reducedLines
            .map((line) =>
              line.trim() === "" ? "" : line.slice("        ".length),
            )
            .join("\n");
          const reducedSource = [
            ...lines.slice(0, goalStart + 1),
            ...reducedLines,
            ...lines.slice(goalEnd),
          ].join("\n");
          add({ ...record, goal: reducedGoal, source: reducedSource });
        }
      } else if (lines.length > 2) {
        for (const reducedSource of [
          lines.slice(0, Math.max(2, Math.ceil(lines.length / 2))).join("\n"),
          lines
            .filter((line, index) => index < 4 || line.trim() === "")
            .join("\n"),
        ]) {
          if (record) add({ ...record, source: reducedSource });
          else add(reducedSource);
        }
      }
    }
  } else if (record) {
    if (boundary === "schema-diagnostics") {
      try {
        add(
          minimalSchemaDiagnosticsScenario(
            record as unknown as SchemaDiagnosticsScenario,
          ),
        );
      } catch {
        // Malformed saved inputs are not shrinkable.
      }
    } else if (boundary === "repository-lock") {
      if (
        Number.isInteger(record.mode) &&
        typeof record.useAlias === "boolean" &&
        typeof record.kind === "string"
      ) {
        add({
          kind: "repository-lock",
          mode: record.mode,
          useAlias: record.useAlias,
        });
      }
    } else if (boundary === "reference-graph") {
      if (record.kind === "valid-random" && Array.isArray(record.tasks)) {
        const tasks = record.tasks as GeneratedTask[];
        if (tasks.length > 1) {
          const reducedTasks = tasks.slice(
            0,
            Math.max(1, Math.ceil(tasks.length / 2)),
          );
          const taskLines = reducedTasks.flatMap(taskStatusLines);
          const phaseSource = [
            "phase P1",
            "    title Generated P1 phase",
            "    tasks",
            ...taskLines,
            "",
          ].join("\n");
          const phases = record.phases as readonly Record<string, unknown>[];
          add({
            ...record,
            tasks: reducedTasks,
            phases: phases.map((phase) => ({ ...phase, source: phaseSource })),
            expected: graphOracle(reducedTasks),
          });
        }
      } else {
        const shortenTitle = (source: string): string =>
          source
            .replace(/^    title .*$/gm, "    title X")
            .replace(/^            title .*$/gm, "            title X");
        if (
          record.kind === "invalid-phase" &&
          typeof record.phase === "string"
        ) {
          add({ ...record, phase: shortenTitle(record.phase) });
        }
        if (Array.isArray(record.epics)) {
          add({
            ...record,
            epics: (record.epics as readonly Record<string, unknown>[]).map(
              (epic) =>
                typeof epic.source === "string"
                  ? { ...epic, source: shortenTitle(epic.source) }
                  : epic,
            ),
          });
        }
        if (Array.isArray(record.phases)) {
          add({
            ...record,
            phases: (record.phases as readonly Record<string, unknown>[]).map(
              (phase) =>
                typeof phase.source === "string"
                  ? { ...phase, source: shortenTitle(phase.source) }
                  : phase,
            ),
          });
        }
        if (Array.isArray(record.phases)) {
          for (let index = 0; index < record.phases.length; index += 1) {
            const phaseRecord = recordValue(record.phases[index]);
            if (!phaseRecord || typeof phaseRecord.source !== "string")
              continue;
            if (record.kind === "valid-random") continue;
            const shortened = shortenTitle(phaseRecord.source);
            if (shortened !== phaseRecord.source) {
              add({
                ...record,
                phases: record.phases.map((item, phaseIndex) =>
                  phaseIndex === index
                    ? { ...phaseRecord, source: shortened }
                    : item,
                ),
              });
            }
          }
        }
      }
    } else if (
      boundary === "checked-reference-graph" &&
      (record.kind === "checked-reference-graph" ||
        record.kind === "checked-invalid-reference-graph") &&
      Array.isArray(record.tasks)
    ) {
      const tasks = record.tasks as GeneratedTask[];
      if (tasks.length > 1) {
        const reducedTasks = tasks.slice(
          0,
          Math.max(1, Math.ceil(tasks.length / 2)),
        );
        add({
          ...record,
          tasks: reducedTasks,
          ...(record.kind === "checked-reference-graph"
            ? { expected: graphOracle(reducedTasks) }
            : {}),
        });
      }
    } else if (boundary === "cli-argv-path") {
      const args = record.args;
      if (Array.isArray(args)) {
        if (args.length > 2) {
          add({
            ...record,
            args: args.slice(0, Math.max(2, Math.ceil(args.length / 2))),
          });
        }
        if (args.length > 1)
          add({ ...record, args: args.slice(0, args.length - 1) });
      }
    } else {
      const changes = record.changes;
      if (Array.isArray(changes) && changes.length > 1) {
        if (
          record.failure === null &&
          [1, 2, 3].includes(Number(record.mode))
        ) {
          const reduced = changes.slice(
            0,
            Math.max(1, Math.ceil(changes.length / 2)),
          ) as FileChange[];
          add(transactionScenarioWithChanges(record, reduced));
          add(
            transactionScenarioWithChanges(
              record,
              changes.slice(0, changes.length - 1) as FileChange[],
            ),
          );
        }
        const shortened = changes.map((item) => {
          const change = recordValue(item);
          if (!change || typeof change.path !== "string") return item;
          return {
            ...change,
            ...(typeof change.expected === "string" ? { expected: "old" } : {}),
            ...(typeof change.content === "string" ? { content: "new" } : {}),
          };
        }) as FileChange[];
        add(transactionScenarioWithChanges(record, shortened));
      }
    }
  }

  const unique = [...new Set(candidates)];
  unique.sort(
    (left, right) =>
      Buffer.byteLength(left, "utf8") - Buffer.byteLength(right, "utf8") ||
      (left < right ? -1 : left > right ? 1 : 0),
  );
  return unique.slice(0, 8);
}

export interface CaptureFuzzFailureOptions {
  readonly identity: FuzzCaseIdentity;
  readonly input: string;
  readonly cause: unknown;
  readonly fixtureDirectory: string;
  readonly stillFails?: (candidate: string) => boolean | Promise<boolean>;
}

export interface CaptureFuzzFailureResult {
  readonly error: Error;
  readonly fixturePath: string;
  readonly created: boolean;
  readonly minimizedInput: string;
  readonly verifiedShrinkCandidates: readonly string[];
}

/** Greedily accept the shortest deterministic reduction that still fails the same oracle. */
export async function minimizeFuzzInput(
  boundary: FuzzBoundaryId,
  input: string,
  stillFails: (candidate: string) => boolean | Promise<boolean>,
): Promise<{ readonly input: string; readonly reductions: readonly string[] }> {
  let current = input;
  const reductions: string[] = [];
  while (true) {
    let accepted: string | undefined;
    for (const candidate of shrinkFuzzInput(boundary, current)) {
      if (await stillFails(candidate)) {
        accepted = candidate;
        break;
      }
    }
    if (accepted === undefined) break;
    current = accepted;
    reductions.push(accepted);
  }
  return { input: current, reductions };
}

/** Persist a reproducible counterexample with create-exclusive semantics. */
export async function captureFuzzFailure(
  options: CaptureFuzzFailureOptions,
): Promise<CaptureFuzzFailureResult> {
  const identity: FuzzCaseIdentity = {
    seed: options.identity.seed,
    boundary: options.identity.boundary,
    caseIndex: options.identity.caseIndex,
  };
  const { input, cause, fixtureDirectory } = options;
  const minimized = options.stillFails
    ? await minimizeFuzzInput(identity.boundary, input, options.stillFails)
    : { input, reductions: [] as readonly string[] };
  const replay = `nub run fuzz --seed=${identity.seed} --boundary=${identity.boundary} --case=${identity.caseIndex}`;
  const causeName = cause instanceof Error ? cause.name : typeof cause;
  const causeMessage = cause instanceof Error ? cause.message : String(cause);
  const fixturePath = join(
    fixtureDirectory,
    `seed-${identity.seed}-case-${identity.caseIndex}.json`,
  );
  const fixture = {
    identity,
    replay,
    input,
    minimizedInput: minimized.input,
    verifiedShrinkCandidates: minimized.reductions,
    cause: { name: causeName, message: causeMessage },
  };
  let created = false;
  let captureError: string | undefined;
  try {
    await mkdir(fixtureDirectory, { recursive: true });
    const handle = await open(fixturePath, "wx", 0o600);
    try {
      await handle.writeFile(`${JSON.stringify(fixture, null, 2)}\n`, "utf8");
      created = true;
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (
      !(
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "EEXIST"
      )
    ) {
      captureError = error instanceof Error ? error.message : String(error);
    }
  }
  const originalStack = cause instanceof Error ? cause.stack : undefined;
  const status = captureError
    ? `Counterexample fixture could not be captured: ${captureError}`
    : created
      ? `Counterexample fixture captured: ${fixturePath}`
      : `Counterexample fixture already exists and was not overwritten: ${fixturePath}`;
  const error = new Error(
    [
      `Fuzz case failed: seed=${identity.seed}, boundary=${identity.boundary}, case=${identity.caseIndex}`,
      `Replay: ${replay}`,
      "Full generated input:",
      input,
      `Cause: ${causeMessage}`,
      ...(minimized.input !== input
        ? ["Verified minimized failing input:", minimized.input]
        : []),
      status,
      ...(fixture.verifiedShrinkCandidates.length
        ? [
            "Verified deterministic shrink reductions:",
            ...fixture.verifiedShrinkCandidates,
          ]
        : []),
      ...(originalStack ? [originalStack] : []),
    ].join("\n"),
    { cause },
  );
  return {
    error,
    fixturePath,
    created,
    minimizedInput: minimized.input,
    verifiedShrinkCandidates: minimized.reductions,
  };
}

async function wrapCaseFailure(
  context: FuzzCaseContext,
  cause: unknown,
): Promise<Error> {
  const result = await captureFuzzFailure({
    identity: context,
    input: context.getInput() ?? "(input generation failed before capture)",
    cause,
    fixtureDirectory: join(
      process.cwd(),
      "test",
      "fixtures",
      "fuzz",
      context.boundary,
    ),
    ...(context.getShrinkVerifier()
      ? { stillFails: context.getShrinkVerifier() }
      : {}),
  });
  return result.error;
}

function randomWord(random: CaseRandom): string {
  const alphabet = [
    "a",
    "Z",
    "7",
    "claim",
    "route",
    "canary",
    "café",
    "λ",
    "🧭",
    "naïve",
    "A_B",
    "edge-case",
    "x:y",
  ] as const;
  const count = 1 + random.int(5);
  return Array.from({ length: count }, () => random.pick(alphabet)).join(" ");
}

function boundedParagraphs(random: CaseRandom): readonly string[] {
  const paragraphCount = 1 + random.int(4);
  const paragraphs: string[] = [];
  for (let paragraph = 0; paragraph < paragraphCount; paragraph += 1) {
    const lines =
      paragraph === 0
        ? 2 + random.int(MAX_GENERATED_COLLECTION - 1)
        : 1 + random.int(MAX_GENERATED_COLLECTION);
    paragraphs.push(
      Array.from({ length: lines }, () => randomWord(random)).join("\n"),
    );
  }
  const byteLength = Buffer.byteLength(paragraphs.join("\n\n"), "utf8");
  if (byteLength > MAX_GENERATED_TEXT_BYTES) {
    throw new RangeError(
      `Generated multiline text exceeded ${MAX_GENERATED_TEXT_BYTES} bytes.`,
    );
  }
  return paragraphs;
}

type ArtifactCodecKind = "spec" | "plan" | "epic" | "phase-tasks";
type ArtifactCodecVariant = "round-trip" | "nesting" | "arrays" | "domain";

interface ArtifactCodecFuzzScenario {
  readonly kind: "artifact-codec";
  readonly artifactKind: ArtifactCodecKind;
  readonly variant: ArtifactCodecVariant;
  readonly lineEnding: "lf" | "crlf";
  readonly prose: string;
  readonly arrayMembers: readonly string[];
  readonly filePath: string;
  readonly source: string;
}

const ARTIFACT_CODEC_KINDS: readonly ArtifactCodecKind[] = [
  "spec",
  "plan",
  "epic",
  "phase-tasks",
];
const ARTIFACT_CODEC_VARIANTS: readonly ArtifactCodecVariant[] = [
  "round-trip",
  "nesting",
  "arrays",
  "domain",
];

function artifactCodecPath(kind: ArtifactCodecKind): string {
  switch (kind) {
    case "spec":
      return "wiki/specs/FuzzSpec.spec";
    case "plan":
      return recordsPath("plans/FuzzPlan.plan");
    case "epic":
      return recordsPath("tasks/FuzzEpic/epic.task");
    case "phase-tasks":
      return recordsPath("tasks/FuzzEpic/P1.task");
  }
}

function appendIndentedText(
  lines: string[],
  text: string,
  indentation: number,
): void {
  for (const line of text.split("\n"))
    lines.push(line === "" ? "" : `${" ".repeat(indentation)}${line}`);
}

function artifactCodecSource(
  kind: ArtifactCodecKind,
  variant: ArtifactCodecVariant,
  prose: string,
  arrayMembers: readonly string[],
  lineEnding: "lf" | "crlf",
): string {
  const textLines = prose.split("\n");
  const lines: string[] = [];
  if (kind === "spec") {
    lines.push(
      "spec FuzzSpec",
      "basis generated fuzz case",
      "location test/fixtures/fuzz/syntax-multiline/FuzzSpec.spec",
      "status proposed",
      ...(variant === "arrays"
        ? [`derives_from [${arrayMembers.join(", ")}]`]
        : ["derives_from [@plan.Other.O1, @task.Other.T1]"]),
      "",
      "requirements",
      "    R1 Generated requirement",
      "        source generated codec input",
    );
    if (variant === "nesting") {
      lines.push(
        `            must ${textLines[0] ?? "nested requirement text"}`,
      );
    } else {
      lines.push(
        `        must ${textLines[0] ?? "generated requirement text"}`,
      );
      appendIndentedText(lines, textLines.slice(1).join("\n"), 12);
    }
    lines.push(
      "",
      "coverage",
      "    @R1",
      "        enforced_by generated codec assertion",
      "        proven_by [@T1]",
      "",
      "tests",
      "    T1 source codec retains authored prose",
      "",
    );
    if (variant === "domain") lines.splice(4, 0, "status draft");
  } else if (kind === "plan") {
    lines.push(
      "plan FuzzPlan",
      "    title Generated λ [x] \\\\ path",
      "    goal",
    );
    appendIndentedText(lines, prose, 8);
    lines.push("    outcomes", "        O1 Generated outcome");
    if (variant === "nesting") {
      lines.push("        malformed_nested");
    } else {
      lines.push("            Outcome description preserves nested prose.");
      if (variant === "arrays") {
        lines.push(...arrayMembers.map((member) => `        ${member}`));
      }
    }
    if (variant === "domain") lines.push("    title duplicate");
    lines.push("");
  } else if (kind === "epic") {
    lines.push(
      "epic FuzzEpic",
      "    title Generated λ [x] \\\\ path",
      "    status active",
      "    description",
    );
    if (variant === "nesting") {
      lines.push("malformed_nested");
    } else {
      appendIndentedText(lines, prose, 8);
    }
    lines.push(
      `    blocked_by [${variant === "arrays" ? arrayMembers.join(", ") : "@task.Other.T1, @task.Other.T2"}]`,
      "    derives_from [@plan.Other.O1, @plan.Other.D1]",
    );
    if (variant === "domain") lines.push("    status draft");
    lines.push("");
  } else {
    lines.push(
      "phase P1",
      "    title Generated λ [x] \\\\ path",
      "    tasks",
      "        T1",
      "            title Generated task",
      "            status open",
      `            priority ${variant === "domain" ? "impossible" : "medium"}`,
      `            labels [${variant === "arrays" ? arrayMembers.join(",") : "alpha,beta"}]`,
      "            blocked_by [@task.Other.T1, @task.Other.T2]",
      "            derives_from [@plan.Other.O1, @plan.Other.D1]",
      "            description",
    );
    if (variant === "nesting") {
      lines.push("            malformed_nested");
    } else {
      appendIndentedText(lines, prose, 16);
    }
    lines.push("");
  }
  return lines.join(lineEnding === "crlf" ? "\r\n" : "\n");
}

function makeArtifactCodecScenario(
  fields: Pick<
    ArtifactCodecFuzzScenario,
    "artifactKind" | "variant" | "lineEnding" | "prose" | "arrayMembers"
  >,
): ArtifactCodecFuzzScenario {
  const filePath = artifactCodecPath(fields.artifactKind);
  return {
    kind: "artifact-codec",
    ...fields,
    filePath,
    source: artifactCodecSource(
      fields.artifactKind,
      fields.variant,
      fields.prose,
      fields.arrayMembers,
      fields.lineEnding,
    ),
  };
}

function artifactArrayMembers(kind: ArtifactCodecKind): readonly string[] {
  switch (kind) {
    case "spec":
      return ["@plan.Other.O1", "", "@task.Other.T1"];
    case "epic":
      return ["@task.Other.T1", "", "@task.Other.T2"];
    case "phase-tasks":
      return ["alpha", "", "beta"];
    case "plan":
      return ["O2 Secondary outcome", "not-an-object"];
  }
}

export function artifactCodecScenarioForCase(
  random: CaseRandom,
  caseIndex: number,
): ArtifactCodecFuzzScenario {
  const kind = ARTIFACT_CODEC_KINDS[caseIndex % ARTIFACT_CODEC_KINDS.length]!;
  const variant =
    ARTIFACT_CODEC_VARIANTS[
      Math.floor(caseIndex / ARTIFACT_CODEC_KINDS.length) %
        ARTIFACT_CODEC_VARIANTS.length
    ]!;
  const prose = [
    ...boundedParagraphs(random),
    `Literal Unicode café λ 🧭; escaped \\\\ path; [brackets], commas, and "quotes".`,
  ].join("\n\n");
  const arrayMembers = variant === "arrays" ? artifactArrayMembers(kind) : [];
  return makeArtifactCodecScenario({
    artifactKind: kind,
    variant,
    lineEnding: artifactCodecLineEnding(caseIndex),
    prose,
    arrayMembers,
  });
}

function artifactCodecLineEnding(caseIndex: number): "lf" | "crlf" {
  const artifactMatrixIndex =
    Math.floor(
      caseIndex /
        (ARTIFACT_CODEC_KINDS.length * ARTIFACT_CODEC_VARIANTS.length),
    ) % 2;
  return artifactMatrixIndex === 0 ? "lf" : "crlf";
}

function artifactCodecExpectedDiagnostic(scenario: ArtifactCodecFuzzScenario):
  | readonly {
      readonly code: string;
      readonly anchor: string;
      readonly last?: boolean;
    }[]
  | undefined {
  if (scenario.variant === "round-trip") return undefined;
  if (scenario.artifactKind === "spec" && scenario.variant === "domain") {
    return [
      { code: "METADATA_CARDINALITY", anchor: "spec FuzzSpec" },
      { code: "DUPLICATE_METADATA", anchor: "status draft", last: true },
    ];
  }
  if (scenario.artifactKind === "epic" && scenario.variant === "domain") {
    return [
      { code: "DUPLICATE_EPIC_FIELD", anchor: "    status draft" },
      { code: "EPIC_STATUS_CARDINALITY", anchor: "epic FuzzEpic" },
    ];
  }
  const byKind: Readonly<
    Record<
      ArtifactCodecKind,
      Readonly<
        Record<
          Exclude<ArtifactCodecVariant, "round-trip">,
          { code: string; anchor: string; last?: boolean }
        >
      >
    >
  > = {
    spec: {
      nesting: {
        code: "REQUIREMENT_FIELDS",
        anchor: "R1 Generated requirement",
      },
      arrays: { code: "REFERENCE_SYNTAX", anchor: "derives_from" },
      domain: {
        code: "DUPLICATE_METADATA",
        anchor: "status draft",
        last: true,
      },
    },
    plan: {
      nesting: { code: "PLAN_OBJECT", anchor: "malformed_nested" },
      arrays: { code: "PLAN_OBJECT", anchor: "        not-an-object" },
      domain: { code: "DUPLICATE_PLAN_FIELD", anchor: "    title duplicate" },
    },
    epic: {
      nesting: { code: "UNKNOWN_EPIC_FIELD", anchor: "malformed_nested" },
      arrays: { code: "REFERENCE_ARRAY", anchor: "    blocked_by" },
      domain: { code: "DUPLICATE_EPIC_FIELD", anchor: "    status draft" },
    },
    "phase-tasks": {
      nesting: { code: "UNKNOWN_TASK_FIELD", anchor: "malformed_nested" },
      arrays: { code: "TASK_LABELS", anchor: "            labels" },
      domain: {
        code: "TASK_PRIORITY",
        anchor: "            priority impossible",
      },
    },
  };
  return [byKind[scenario.artifactKind][scenario.variant]];
}

function artifactCodecDiagnosticLine(
  source: string,
  expected: { readonly anchor: string; readonly last?: boolean },
): number {
  const lines = source.split(/\r?\n/);
  const matching = lines.flatMap((line, index) =>
    line.includes(expected.anchor) ? [index + 1] : [],
  );
  const line = expected.last ? matching.at(-1) : matching[0];
  assert.ok(
    line,
    `Expected diagnostic anchor ${expected.anchor} in generated source.`,
  );
  return line;
}

function analyzeArtifactCodec(
  scenario: ArtifactCodecFuzzScenario,
  observer?: {
    readonly onLayoutParse?: (kind: string) => void;
    readonly onSchemaDecode?: (kind: string) => void;
  },
) {
  switch (scenario.artifactKind) {
    case "spec":
      return analyzeSpecArtifact(scenario.source, {
        filePath: scenario.filePath,
        onLayoutParse: (kind) => observer?.onLayoutParse?.(kind),
        onSchemaDecode: (kind) => observer?.onSchemaDecode?.(kind),
      });
    case "plan":
      return analyzePlanArtifact(scenario.source, scenario.filePath, observer);
    case "epic":
      return analyzeEpicArtifact(scenario.source, scenario.filePath, observer);
    case "phase-tasks":
      return analyzePhaseTasksArtifact(
        scenario.source,
        scenario.filePath,
        observer,
      );
  }
}

function semanticValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(semanticValue);
  if (value instanceof Map) {
    return [...value.entries()]
      .sort(([left], [right]) =>
        String(left) < String(right)
          ? -1
          : String(left) > String(right)
            ? 1
            : 0,
      )
      .map(([key, item]) => [key, semanticValue(item)]);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).flatMap(([key, item]) =>
        [
          "filePath",
          "line",
          "start",
          "end",
          "span",
          "contentSpan",
          "indentation",
          "number",
        ].includes(key)
          ? []
          : [[key, semanticValue(item)]],
      ),
    );
  }
  return value;
}

function artifactCodecSemantics(
  kind: ArtifactCodecKind,
  model: unknown,
): unknown {
  if (kind !== "spec") return semanticValue(model);
  const value = model as Record<string, unknown>;
  return semanticValue({
    name: value.name,
    header: value.header,
    declarations: value.declarations,
    references: value.references,
    requirements: value.requirements,
    openItems: value.openItems,
    modelDefinitions: value.modelDefinitions,
    invariants: value.invariants,
    operations: value.operations,
    composition: value.composition,
    coverage: value.coverage,
    attacks: value.attacks,
    tests: value.tests,
    owners: value.owners,
  });
}

function schemaPathFromDiagnostic(message: string): string | undefined {
  const match = / at (model(?:\.[A-Za-z0-9_-]+|\[\d+\])*)\.$/.exec(message);
  return match?.[1];
}

function assertArtifactCodecScenario(
  scenario: ArtifactCodecFuzzScenario,
): void {
  assert.ok(
    Buffer.byteLength(scenario.source, "utf8") <= MAX_GENERATED_TEXT_BYTES,
  );
  assert.equal(scenario.filePath, artifactCodecPath(scenario.artifactKind));
  assert.match(
    scenario.prose,
    /\n\n/,
    "generated prose contains paragraph boundaries",
  );
  assert.match(
    scenario.prose,
    /café λ 🧭/,
    "generated prose exercises Unicode",
  );
  assert.match(scenario.prose, /escaped \\\\ path; \[brackets\], commas/);
  assert.equal(
    scenario.source.includes("\r\n"),
    scenario.lineEnding === "crlf",
    "generated source uses its declared line ending",
  );
  assert.equal(
    scenario.source.replaceAll("\r\n", "").includes("\n"),
    scenario.lineEnding === "lf",
    "generated source never mixes LF and CRLF",
  );
  const counts = { layout: 0, decode: 0 };
  const analysis = analyzeArtifactCodec(scenario, {
    onLayoutParse(kind) {
      assert.equal(
        kind,
        scenario.artifactKind === "phase-tasks"
          ? "phase-tasks"
          : scenario.artifactKind,
      );
      counts.layout += 1;
    },
    onSchemaDecode(kind) {
      assert.equal(
        kind,
        scenario.artifactKind === "phase-tasks"
          ? "phase-tasks"
          : scenario.artifactKind,
      );
      counts.decode += 1;
    },
  });
  assert.equal(
    counts.layout,
    1,
    "each artifact codec parses one source layout",
  );
  assert.equal(counts.decode, 1, "each artifact codec admits one Schema model");
  assert.deepEqual(analysis.layout.syntaxIssues, []);

  const expected = artifactCodecExpectedDiagnostic(scenario);
  if (!expected) {
    assert.deepEqual(analysis.diagnostics, []);
    assert.ok(analysis.formatted, "valid artifacts must have canonical text");
    assert.equal(analysis.formatted.includes("\r"), false);
    const formatted = analyzeArtifactCodec({
      ...scenario,
      source: analysis.formatted,
    });
    assert.deepEqual(formatted.diagnostics, []);
    assert.equal(
      formatted.formatted,
      analysis.formatted,
      "formatting is idempotent",
    );
    assert.deepEqual(
      artifactCodecSemantics(scenario.artifactKind, formatted.model),
      artifactCodecSemantics(scenario.artifactKind, analysis.model),
      "canonical formatting preserves admitted artifact semantics",
    );
    return;
  }

  const expectedDiagnostics = expected.map((item) => ({
    code: item.code,
    line: artifactCodecDiagnosticLine(scenario.source, item),
  }));
  assert.equal(
    analysis.formatted,
    undefined,
    "invalid artifacts are never formatted",
  );
  assert.deepEqual(
    analysis.diagnostics.map(({ code, filePath, line, message }) => ({
      code,
      filePath,
      line,
      schemaPath: schemaPathFromDiagnostic(message),
    })),
    expectedDiagnostics.map(({ code, line }) => ({
      code,
      filePath: scenario.filePath,
      line,
      schemaPath: undefined,
    })),
    "source diagnostics retain the exact artifact path and authored line",
  );
  for (const diagnostic of analysis.diagnostics) {
    const line = analysis.layout.lines.find(
      (candidate) => candidate.number === diagnostic.line,
    );
    assert.ok(
      line,
      `diagnostic line ${diagnostic.line} maps into the parsed layout`,
    );
    assert.deepEqual(
      { start: diagnostic.start, end: diagnostic.end },
      line.span,
      "diagnostic source ranges reuse Langium line spans",
    );
    assert.equal(
      scenario.source.slice(diagnostic.start, diagnostic.end),
      `${line.indentation}${line.content}`,
    );
  }
}

function artifactCodecScenarioStillFails(candidate: string): boolean {
  let scenario: ArtifactCodecFuzzScenario;
  try {
    scenario = JSON.parse(candidate) as ArtifactCodecFuzzScenario;
  } catch {
    return false;
  }
  if (
    scenario.kind !== "artifact-codec" ||
    !ARTIFACT_CODEC_KINDS.includes(scenario.artifactKind) ||
    !ARTIFACT_CODEC_VARIANTS.includes(scenario.variant) ||
    (scenario.lineEnding !== "lf" && scenario.lineEnding !== "crlf") ||
    typeof scenario.prose !== "string" ||
    !Array.isArray(scenario.arrayMembers)
  ) {
    return false;
  }
  try {
    assertArtifactCodecScenario(scenario);
    return false;
  } catch {
    return true;
  }
}

function shrinkArtifactCodecScenario(
  record: Record<string, unknown>,
): readonly ArtifactCodecFuzzScenario[] {
  if (
    !ARTIFACT_CODEC_KINDS.includes(record.artifactKind as ArtifactCodecKind) ||
    !ARTIFACT_CODEC_VARIANTS.includes(record.variant as ArtifactCodecVariant) ||
    (record.lineEnding !== "lf" && record.lineEnding !== "crlf") ||
    typeof record.prose !== "string"
  ) {
    return [];
  }
  const artifactKind = record.artifactKind as ArtifactCodecKind;
  const variant = record.variant as ArtifactCodecVariant;
  const lineEnding = record.lineEnding as "lf" | "crlf";
  const prose = record.prose;
  const members = Array.isArray(record.arrayMembers)
    ? record.arrayMembers.filter(
        (value): value is string => typeof value === "string",
      )
    : variant === "arrays"
      ? artifactArrayMembers(artifactKind)
      : [];
  const candidates: ArtifactCodecFuzzScenario[] = [];
  const candidate = (
    nextProse: string,
    nextMembers = members,
    nextLineEnding = lineEnding,
  ) =>
    candidates.push(
      makeArtifactCodecScenario({
        artifactKind,
        variant,
        lineEnding: nextLineEnding,
        prose: nextProse,
        arrayMembers: nextMembers,
      }),
    );

  const escapedUnicode = "café λ 🧭; escaped \\\\ path; [x], comma.";
  if (prose !== escapedUnicode) candidate(escapedUnicode);
  if (prose !== "x") candidate("x");
  if (lineEnding === "crlf") candidate(prose, members, "lf");
  if (variant === "arrays" && members.length > 1) {
    const emptyMember = members.find((member) => member === "");
    const malformedMember =
      artifactKind === "plan"
        ? members.find((member) => member === "not-an-object")
        : undefined;
    candidate(
      "x",
      malformedMember !== undefined
        ? [malformedMember]
        : emptyMember === undefined
          ? members.slice(0, 1)
          : [members[0]!, emptyMember],
    );
  }
  return candidates;
}

function syntaxMultilineCase(context: FuzzCaseContext): void {
  const scenario = artifactCodecScenarioForCase(
    context.random,
    context.caseIndex,
  );
  context.captureInput(scenario, artifactCodecScenarioStillFails);
  assertArtifactCodecScenario(scenario);
}

function schemaDiagnosticsCase(context: FuzzCaseContext): void {
  const scenario = schemaDiagnosticsScenarioForCase(
    context.random,
    context.caseIndex,
  );
  context.captureInput(scenario, schemaDiagnosticsScenarioStillFails);
  assert.ok(
    Buffer.byteLength(JSON.stringify(scenario), "utf8") <= MAX_CASE_INPUT_BYTES,
  );
  if (scenario.kind === "spec-schema") assertSpecSchemaScenario(scenario);
  else assertWorkflowSchemaScenario(scenario);
}

export interface GeneratedTask {
  readonly id: string;
  readonly status: "open" | "in_progress" | "review" | "done" | "tombstone";
  readonly priority: "low" | "medium" | "high" | "max";
  readonly parentIndex?: number;
  readonly blockers: readonly number[];
  readonly deferUntil?: string;
}

const ORDERED_TASK_IDS = ["T1", "T1A", "T1A1A2B", "T2", "T10", "T11"] as const;
const STATUSES = [
  "open",
  "in_progress",
  "review",
  "done",
  "tombstone",
] as const;
const PRIORITIES = ["max", "high", "medium", "low"] as const;
const DEFER_DATES = [
  undefined,
  "2026-09-25",
  "2026-09-26",
  "2026-09-27",
] as const;

function compareNaturalTaskIds(left: string, right: string): number {
  const leftSegments = left.slice(1).match(/\d+|[A-Za-z]+/g) ?? [];
  const rightSegments = right.slice(1).match(/\d+|[A-Za-z]+/g) ?? [];
  for (
    let index = 0;
    index < Math.min(leftSegments.length, rightSegments.length);
    index += 1
  ) {
    const leftSegment = leftSegments[index]!;
    const rightSegment = rightSegments[index]!;
    const leftNumeric = /^\d+$/.test(leftSegment);
    const rightNumeric = /^\d+$/.test(rightSegment);
    let comparison: number;
    if (leftNumeric && rightNumeric) {
      const normalizedLeft = leftSegment.replace(/^0+(?=\d)/, "");
      const normalizedRight = rightSegment.replace(/^0+(?=\d)/, "");
      comparison =
        normalizedLeft.length - normalizedRight.length ||
        (normalizedLeft < normalizedRight
          ? -1
          : normalizedLeft > normalizedRight
            ? 1
            : 0);
    } else {
      comparison =
        leftSegment < rightSegment ? -1 : leftSegment > rightSegment ? 1 : 0;
    }
    if (comparison !== 0) return comparison;
  }
  return leftSegments.length - rightSegments.length;
}

function shuffledTasks(
  random: CaseRandom,
  tasks: readonly GeneratedTask[],
): GeneratedTask[] {
  const result = tasks.slice();
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swapIndex = random.int(index + 1);
    [result[index], result[swapIndex]] = [result[swapIndex]!, result[index]!];
  }
  return result;
}

function generateTasks(random: CaseRandom): GeneratedTask[] {
  const count = 1 + random.int(ORDERED_TASK_IDS.length);
  const tasks: GeneratedTask[] = [];
  for (let index = 0; index < count; index += 1) {
    const parentIndex =
      index > 0 && random.int(4) !== 0 ? random.int(index) : undefined;
    const blockerCount = index === 0 ? 0 : random.int(Math.min(index, 2) + 1);
    const candidates = Array.from(
      { length: index },
      (_, candidate) => candidate,
    );
    const blockers: number[] = [];
    while (blockers.length < blockerCount) {
      const candidate = random.pick(candidates);
      if (!blockers.includes(candidate)) blockers.push(candidate);
    }
    blockers.sort((left, right) => left - right);
    const deferUntil = random.pick(DEFER_DATES);
    tasks.push({
      id: ORDERED_TASK_IDS[index]!,
      status: random.pick(STATUSES),
      priority: random.pick(PRIORITIES),
      ...(parentIndex !== undefined ? { parentIndex } : {}),
      blockers,
      ...(deferUntil !== undefined ? { deferUntil } : {}),
    });
  }
  return tasks;
}

function taskStatusLines(task: GeneratedTask, index: number): string[] {
  return [
    `        ${task.id}`,
    `            title Generated task ${index}`,
    `            status ${task.status}`,
    `            priority ${task.priority}`,
    ...(task.parentIndex !== undefined
      ? [`            parent [@${ORDERED_TASK_IDS[task.parentIndex]}]`]
      : []),
    ...(task.blockers.length
      ? [
          `            blocked_by [${task.blockers
            .map((blocker) => `@${ORDERED_TASK_IDS[blocker]}`)
            .join(", ")}]`,
        ]
      : []),
    ...(task.deferUntil ? [`            defer_until ${task.deferUntil}`] : []),
    ...(task.status === "tombstone"
      ? [
          "            deletion_reason",
          "                Deterministic fuzz tombstone",
        ]
      : []),
  ];
}

function parseGraphSources(
  epicSources: readonly { readonly id: string; readonly source: string }[],
  phaseSources: readonly {
    readonly epic: string;
    readonly id: string;
    readonly source: string;
  }[],
): RepositoryDiscovery {
  const epics = epicSources.map(({ id, source }) => {
    const path = `${RECORDS_DIR}/tasks/${id}/epic.task`;
    const parsed = parseEpicTask(source, path);
    assert.deepEqual(parsed.diagnostics, []);
    return { path, model: parsed.model, diagnostics: [] };
  });
  const phases = phaseSources.map(({ epic, id, source }) => {
    const path = `${RECORDS_DIR}/tasks/${epic}/${id}.task`;
    const parsed = parsePhaseTasks(source, path);
    assert.deepEqual(parsed.diagnostics, []);
    return { path, model: parsed.model, diagnostics: [] };
  });
  return { plans: [], epics, logs: [], phases, specs: [] };
}

function assertGraphScenario(scenario: Record<string, unknown>): void {
  if (scenario.kind === "invalid-phase") {
    assert.equal(typeof scenario.phase, "string");
    const parsed = parsePhaseTasks(
      scenario.phase as string,
      recordsPath("tasks/FuzzEpic/P1.task"),
    );
    assert.deepEqual(
      parsed.diagnostics.map(({ code }) => code).sort(),
      (scenario.expectedDiagnosticCodes as string[]).slice().sort(),
    );
    return;
  }

  if (scenario.kind === "shared-prefix-references") {
    const plan = scenario.plan as {
      readonly id: string;
      readonly source: string;
    };
    const planPath = `${RECORDS_DIR}/plans/${plan.id}.plan`;
    const parsedPlan = parsePlan(plan.source, planPath);
    assert.deepEqual(parsedPlan.diagnostics, []);
    const epicSources = scenario.epics as {
      readonly id: string;
      readonly source: string;
    }[];
    const phaseSources = scenario.phases as {
      readonly epic: string;
      readonly id: string;
      readonly source: string;
    }[];
    const discovery = parseGraphSources(epicSources, phaseSources);
    const withPlan: RepositoryDiscovery = {
      ...discovery,
      plans: [{ path: planPath, model: parsedPlan.model, diagnostics: [] }],
    };
    const expectedTargets = scenario.expectedTargets as readonly string[];
    const compactValues = discovery.phases[0]!.model.tasks[0]!.derivesFrom.map(
      ({ value }) => value,
    );
    const expandedValues = discovery.phases[1]!.model.tasks[0]!.derivesFrom.map(
      ({ value }) => value,
    );

    assert.deepEqual(compactValues, expectedTargets);
    assert.deepEqual(expandedValues, expectedTargets);
    assert.deepEqual(compactValues, expandedValues);
    assert.ok(
      discovery.phases.every((phase) =>
        phase.model.tasks[0]!.derivesFrom.every(({ kind }) => kind === "plan"),
      ),
      "derives_from retains its plan-reference direction",
    );
    assert.equal(
      discovery.phases[0]!.model.tasks[0]!.derivesFrom.length,
      expectedTargets.length,
    );
    assert.deepEqual(validateRepository(withPlan), []);

    for (const phase of phaseSources) {
      const path = `${RECORDS_DIR}/tasks/${phase.epic}/${phase.id}.task`;
      const formatted = formatPhaseTasks(phase.source, path);
      assert.equal(formatPhaseTasks(formatted, path), formatted);
    }
    return;
  }

  const epicSources = scenario.epics as {
    readonly id: string;
    readonly source: string;
  }[];
  const phaseSources = scenario.phases as {
    readonly epic: string;
    readonly id: string;
    readonly source: string;
  }[];
  const discovery = parseGraphSources(epicSources, phaseSources);
  const diagnostics = validateRepository(discovery);
  if (scenario.kind === "invalid-repository") {
    assert.deepEqual(
      diagnostics.map(({ code }) => code),
      scenario.expectedDiagnosticCodes,
    );
    return;
  }

  assert.deepEqual(diagnostics, []);
  if (scenario.kind === "valid-random") {
    const tasks = scenario.tasks as GeneratedTask[];
    const expected = graphOracle(tasks);
    assert.deepEqual(scenario.expected, expected);
    assert.equal(
      getNextTask(discovery, "2026-09-26")?.task.id,
      expected.nextTaskId,
    );
    assert.deepEqual(getEpicProgress(discovery, "FuzzEpic"), expected.progress);
    for (const expectedReadiness of expected.readinessByTask) {
      const actual = getTaskReadiness(
        discovery,
        "FuzzEpic",
        expectedReadiness.taskId,
        "2026-09-26",
      );
      assert.ok(
        actual,
        `generated task ${expectedReadiness.taskId} should resolve`,
      );
      assert.deepEqual(
        {
          ready: actual.ready,
          reasons: actual.reasons,
          unresolvedBlockers: actual.unresolvedBlockers,
        },
        {
          ready: expectedReadiness.ready,
          reasons: expectedReadiness.reasons,
          unresolvedBlockers: expectedReadiness.unresolvedBlockers,
        },
        `readiness oracle mismatch for ${expectedReadiness.taskId}`,
      );
    }
    return;
  }

  if (scenario.kind === "valid-readiness") {
    const expected = scenario.expected as {
      readonly ready: boolean;
      readonly unresolvedBlockers: readonly string[];
      readonly nextTaskId?: string;
      readonly progress: unknown;
    };
    const readiness = getTaskReadiness(
      discovery,
      "FuzzEpic",
      "T2",
      "2026-09-26",
    );
    assert.equal(readiness?.ready, expected.ready);
    assert.deepEqual(
      readiness?.unresolvedBlockers,
      expected.unresolvedBlockers,
    );
    assert.equal(
      getNextTask(discovery, "2026-09-26")?.task.id,
      expected.nextTaskId,
    );
    assert.deepEqual(getEpicProgress(discovery, "FuzzEpic"), expected.progress);
    return;
  }

  if (scenario.kind === "valid-cross-epic-blocker") {
    assert.equal(
      getTaskReadiness(discovery, "FuzzEpic", "T1", "2026-09-26")?.ready,
      true,
    );
    assert.equal(getNextTask(discovery, "2026-09-26")?.task.id, "T1");
    return;
  }
  assert.fail(`Unknown graph fuzz scenario: ${String(scenario.kind)}`);
}

function graphScenarioStillFails(candidate: string): boolean {
  let scenario: Record<string, unknown>;
  try {
    scenario = JSON.parse(candidate) as Record<string, unknown>;
  } catch {
    return false;
  }
  if (typeof scenario.kind !== "string") return false;
  if (scenario.kind === "invalid-phase") {
    if (
      typeof scenario.phase !== "string" ||
      !Array.isArray(scenario.expectedDiagnosticCodes) ||
      !scenario.expectedDiagnosticCodes.every(
        (code) => typeof code === "string",
      )
    ) {
      return false;
    }
  } else {
    if (!Array.isArray(scenario.epics) || !Array.isArray(scenario.phases))
      return false;
    if (
      !scenario.epics.every((item) => {
        const epic = recordValue(item);
        return (
          epic !== undefined &&
          typeof epic.id === "string" &&
          typeof epic.source === "string"
        );
      }) ||
      !scenario.phases.every((item) => {
        const phase = recordValue(item);
        return (
          phase !== undefined &&
          typeof phase.epic === "string" &&
          typeof phase.id === "string" &&
          typeof phase.source === "string"
        );
      })
    ) {
      return false;
    }
    if (
      scenario.kind === "valid-random" &&
      (!Array.isArray(scenario.tasks) || !recordValue(scenario.expected))
    ) {
      return false;
    }
    if (scenario.kind === "valid-readiness" && !recordValue(scenario.expected))
      return false;
    if (
      scenario.kind === "invalid-repository" &&
      (!Array.isArray(scenario.expectedDiagnosticCodes) ||
        !scenario.expectedDiagnosticCodes.every(
          (code) => typeof code === "string",
        ))
    ) {
      return false;
    }
    if (scenario.kind === "shared-prefix-references") {
      const plan = recordValue(scenario.plan);
      if (
        !plan ||
        typeof plan.id !== "string" ||
        typeof plan.source !== "string" ||
        !Array.isArray(scenario.expectedTargets) ||
        !scenario.expectedTargets.every((target) => typeof target === "string")
      ) {
        return false;
      }
    }
  }
  if (
    scenario.kind !== "invalid-phase" &&
    scenario.kind !== "shared-prefix-references"
  ) {
    try {
      const epicSources = scenario.epics as {
        readonly id: string;
        readonly source: string;
      }[];
      const phaseSources = scenario.phases as {
        readonly epic: string;
        readonly id: string;
        readonly source: string;
      }[];
      if (
        epicSources.some(
          ({ id, source }) =>
            parseEpicTask(source, `${RECORDS_DIR}/tasks/${id}/epic.task`)
              .diagnostics.length > 0,
        ) ||
        phaseSources.some(
          ({ epic, id, source }) =>
            parsePhaseTasks(source, `${RECORDS_DIR}/tasks/${epic}/${id}.task`)
              .diagnostics.length > 0,
        )
      ) {
        return false;
      }
    } catch {
      return false;
    }
  }
  try {
    assertGraphScenario(scenario);
    return false;
  } catch {
    return true;
  }
}

export function graphOracle(tasks: readonly GeneratedTask[]): {
  readonly nextTaskId?: string;
  readonly progress: {
    readonly totalLeafTasks: number;
    readonly unfinishedLeafTasks: number;
    readonly finishedLeafTasks: number;
    readonly tombstoneLeafTasks: number;
    readonly statusCounts: Record<string, number>;
  };
  readonly readinessByTask: readonly {
    readonly taskId: string;
    readonly ready: boolean;
    readonly reasons: readonly string[];
    readonly unresolvedBlockers: readonly string[];
  }[];
} {
  const children = new Set(
    tasks.flatMap((task) =>
      task.parentIndex === undefined ? [] : [task.parentIndex],
    ),
  );
  const leafIndices = tasks.flatMap((_, index) =>
    children.has(index) ? [] : [index],
  );
  const statusCounts: Record<string, number> = {};
  for (const index of leafIndices) {
    const task = tasks[index]!;
    if (task.status !== "tombstone") {
      statusCounts[task.status] = (statusCounts[task.status] ?? 0) + 1;
    }
  }
  const tombstoneLeafTasks = leafIndices.filter(
    (index) => tasks[index]!.status === "tombstone",
  ).length;
  const nonTombstoneLeaves = leafIndices.filter(
    (index) => tasks[index]!.status !== "tombstone",
  );
  const readinessByTask = tasks.map((task, index) => {
    const reasons: string[] = [];
    if (task.status !== "open") reasons.push("task-not-open");
    if (children.has(index)) reasons.push("not-leaf");
    if (task.deferUntil && task.deferUntil > "2026-09-26")
      reasons.push("deferred");
    const effectiveBlockers = new Set<number>();
    let cursor: number | undefined = index;
    while (cursor !== undefined) {
      const current: GeneratedTask = tasks[cursor]!;
      for (const blocker of current.blockers) effectiveBlockers.add(blocker);
      cursor = current.parentIndex;
    }
    const unresolvedBlockers = [...effectiveBlockers]
      .filter((blocker) => {
        const status = tasks[blocker]!.status;
        return status !== "done" && status !== "tombstone";
      })
      .map((blocker) => `@${tasks[blocker]!.id}`);
    if (unresolvedBlockers.length > 0) reasons.push("unresolved-blocker");
    return {
      taskId: task.id,
      ready: reasons.length === 0,
      reasons,
      unresolvedBlockers,
    };
  });
  const ready = tasks
    .filter((_, index) => readinessByTask[index]!.ready)
    .sort(
      (left, right) =>
        (({ max: 0, high: 1, medium: 2, low: 3 })[left.priority] ?? 4) -
          ({ max: 0, high: 1, medium: 2, low: 3 }[right.priority] ?? 4) ||
        compareNaturalTaskIds(left.id, right.id),
    );

  return {
    ...(ready[0] ? { nextTaskId: ready[0].id } : {}),
    progress: {
      totalLeafTasks: nonTombstoneLeaves.length,
      unfinishedLeafTasks: nonTombstoneLeaves.filter(
        (index) => tasks[index]!.status !== "done",
      ).length,
      finishedLeafTasks: nonTombstoneLeaves.filter(
        (index) => tasks[index]!.status === "done",
      ).length,
      tombstoneLeafTasks,
      statusCounts,
    },
    readinessByTask,
  };
}

function instrumentQueryIndexBuilds(): {
  readonly count: number;
  restore(): void;
} {
  const descriptor = Object.getOwnPropertyDescriptor(
    Array.prototype,
    "flatMap",
  );
  assert.ok(descriptor);
  const original = descriptor.value as (
    this: unknown[],
    ...args: unknown[]
  ) => unknown;
  let count = 0;
  Object.defineProperty(Array.prototype, "flatMap", {
    ...descriptor,
    value: function (this: unknown[], ...args: unknown[]) {
      count += 1;
      return Reflect.apply(original, this, args);
    },
  });
  return {
    get count() {
      return count;
    },
    restore() {
      Object.defineProperty(Array.prototype, "flatMap", descriptor);
    },
  };
}

function checkedReferenceGraphSources(
  tasks: readonly GeneratedTask[],
  includeMissingReference: boolean,
): { readonly epic: string; readonly phase: string } {
  const epic = [
    "epic FuzzEpic",
    "    title Checked generated graph Epic",
    "    status active",
    "",
  ].join("\n");
  const taskLines = tasks.flatMap(taskStatusLines);
  if (includeMissingReference) {
    const firstTaskPriority = taskLines.findIndex((line) =>
      line.startsWith("            priority "),
    );
    assert.ok(firstTaskPriority >= 0);
    taskLines.splice(
      firstTaskPriority + 1,
      0,
      "            blocked_by [@task.Missing.T9]",
    );
  }
  const phase = [
    "phase P1",
    "    title Checked generated P1 phase",
    "    tasks",
    ...taskLines,
    "",
  ].join("\n");
  return { epic, phase };
}

async function assertCheckedReferenceGraphScenario(
  scenario: Record<string, unknown>,
  sandboxRoot: string,
): Promise<void> {
  const tasks = scenario.tasks as GeneratedTask[];
  assert.ok(tasks.length > 0 && tasks.length <= ORDERED_TASK_IDS.length);
  const isInvalid = scenario.kind === "checked-invalid-reference-graph";
  assert.ok(
    isInvalid || scenario.kind === "checked-reference-graph",
    `unknown checked graph kind: ${String(scenario.kind)}`,
  );
  const { epic, phase } = checkedReferenceGraphSources(tasks, isInvalid);
  const root = join(sandboxRoot, "checked-reference-graph-repository");
  const epicPath = join(root, RECORDS_DIR, "tasks", "FuzzEpic", "epic.task");
  const phasePath = join(root, RECORDS_DIR, "tasks", "FuzzEpic", "P1.task");
  await mkdir(dirname(epicPath), { recursive: true });
  await writeFile(epicPath, epic, "utf8");
  await writeFile(phasePath, phase, "utf8");
  await mkdir(join(root, RECORDS_DIR), { recursive: true });

  const layoutParses: string[] = [];
  const schemaDecodes: string[] = [];
  const checked = await checkRepositoryWithDiscovery(root, {
    onLayoutParse(kind) {
      layoutParses.push(kind);
    },
    onSchemaDecode(kind) {
      schemaDecodes.push(kind);
    },
  });
  assert.deepEqual(layoutParses.sort(), ["epic", "phase-tasks"]);
  assert.deepEqual(schemaDecodes.sort(), ["epic", "phase-tasks"]);

  if (isInvalid) {
    assert.equal(checked.result.ok, false);
    const diagnosticLine =
      phase.split("\n").findIndex((line) => line.includes("@task.Missing.T9")) +
      1;
    assert.deepEqual(
      checked.result.diagnostics.map(({ filePath, line, code, message }) => ({
        filePath,
        line,
        code,
        message,
      })),
      [
        {
          filePath: recordsPath("tasks/FuzzEpic/P1.task"),
          line: diagnosticLine,
          code: "UNRESOLVED_TASK_REFERENCE",
          message: "Task reference @task.Missing.T9 does not resolve.",
        },
      ],
    );
    const instrumentation = instrumentQueryIndexBuilds();
    try {
      const reads = [
        () => getTaskReadinessSummaries(checked),
        () => getTaskReadinessDetail(checked, "FuzzEpic", tasks[0]!.id),
        () => getEpicProgressDetail(checked, "FuzzEpic"),
        () => getPhaseProgressDetail(checked, "FuzzEpic", "P1"),
      ];
      for (const read of reads) {
        assert.throws(read, (error: unknown) => {
          assert.ok(error instanceof InvalidRepositoryError);
          assert.deepEqual(error.diagnostics, checked.result.diagnostics);
          return true;
        });
      }
    } finally {
      instrumentation.restore();
    }
    assert.equal(
      instrumentation.count,
      0,
      "invalid checked reads expose no partial rows and build no query index",
    );
    return;
  }

  assert.equal(
    checked.result.ok,
    true,
    JSON.stringify(checked.result.diagnostics),
  );
  const expected = graphOracle(tasks);
  assert.deepEqual(scenario.expected, expected);
  const instrumentation = instrumentQueryIndexBuilds();
  let summaries: ReturnType<typeof getTaskReadinessSummaries>;
  let progress: ReturnType<typeof getEpicProgressDetail>;
  let phaseProgress: ReturnType<typeof getPhaseProgressDetail>;
  try {
    summaries = getTaskReadinessSummaries(checked, "2026-09-26");
    for (const readiness of expected.readinessByTask) {
      const actual = getTaskReadinessDetail(
        checked,
        "FuzzEpic",
        readiness.taskId,
        "2026-09-26",
      );
      assert.ok(actual, `generated task ${readiness.taskId} resolves`);
      assert.deepEqual(
        {
          ready: actual.ready,
          reasons: actual.reasons,
          unresolvedBlockers: actual.unresolvedBlockers,
        },
        {
          ready: readiness.ready,
          reasons: readiness.reasons,
          unresolvedBlockers: readiness.unresolvedBlockers,
        },
      );
    }
    progress = getEpicProgressDetail(checked, "FuzzEpic");
    phaseProgress = getPhaseProgressDetail(checked, "FuzzEpic", "P1");
  } finally {
    instrumentation.restore();
  }
  assert.equal(
    instrumentation.count,
    1,
    "all checked graph reads share one query index per admitted snapshot",
  );
  assert.deepEqual(
    summaries!.map(({ task, ready, blocked, reasons }) => ({
      taskId: task.id,
      ready,
      blocked,
      reasons,
    })),
    expected.readinessByTask.map(
      ({ taskId, ready, reasons, unresolvedBlockers }) => ({
        taskId,
        ready,
        blocked: unresolvedBlockers.length > 0,
        reasons,
      }),
    ),
  );
  const nextTask = summaries!
    .filter(({ ready }) => ready)
    .slice()
    .sort(
      (left, right) =>
        ({ max: 0, high: 1, medium: 2, low: 3 })[left.task.priority] -
          { max: 0, high: 1, medium: 2, low: 3 }[right.task.priority] ||
        compareNaturalTaskIds(left.task.id, right.task.id),
    )[0];
  assert.equal(nextTask?.task.id, expected.nextTaskId);
  assert.deepEqual(progress, expected.progress);
  assert.deepEqual(phaseProgress, expected.progress);
}

async function checkedReferenceGraphScenarioStillFails(
  candidate: string,
  sandboxRoot: string,
): Promise<boolean> {
  let scenario: Record<string, unknown>;
  try {
    scenario = JSON.parse(candidate) as Record<string, unknown>;
  } catch {
    return false;
  }
  if (
    (scenario.kind !== "checked-reference-graph" &&
      scenario.kind !== "checked-invalid-reference-graph") ||
    !Array.isArray(scenario.tasks) ||
    (!recordValue(scenario.expected) &&
      scenario.kind === "checked-reference-graph")
  ) {
    return false;
  }
  try {
    await assertCheckedReferenceGraphScenario(scenario, sandboxRoot);
    return false;
  } catch {
    return true;
  }
}

async function checkedReferenceGraphCase(
  context: FuzzCaseContext,
): Promise<void> {
  const tasks = generateTasks(context.random);
  const isInvalid = context.caseIndex % 4 === 3;
  const scenario = {
    kind: isInvalid
      ? "checked-invalid-reference-graph"
      : "checked-reference-graph",
    tasks,
    ...(!isInvalid ? { expected: graphOracle(tasks) } : {}),
  };
  context.captureInput(scenario, (candidate) =>
    checkedReferenceGraphScenarioStillFails(candidate, context.sandboxRoot!),
  );
  assert.ok(
    Buffer.byteLength(JSON.stringify(scenario), "utf8") <= MAX_CASE_INPUT_BYTES,
  );
  await assertCheckedReferenceGraphScenario(scenario, context.sandboxRoot!);
}

function referenceGraphCase(context: FuzzCaseContext): void {
  const mode = context.caseIndex % 8;
  const epicSource = [
    "epic FuzzEpic",
    "    title Generated graph Epic",
    "    status active",
    "",
  ].join("\n");
  const phase = (id: string, taskLines: readonly string[]) =>
    [
      `phase ${id}`,
      `    title Generated ${id} phase`,
      "    tasks",
      ...taskLines,
      "",
    ].join("\n");
  if (context.caseIndex % 64 === 63) {
    const candidates = ["D1", "C1", "D2", "O1", "V1"] as const;
    const selected = new Set<string>();
    const targetCount = 2 + context.random.int(3);
    while (selected.size < targetCount)
      selected.add(context.random.pick(candidates));
    const targetIds = [...selected];
    const targets = targetIds.map((id) => `@plan.FuzzPlan.${id}`);
    const planSource = [
      "plan FuzzPlan",
      "    title Generated reference plan",
      "    status active",
      "    goal",
      "        Supply stable targets for reference expansion.",
      "    outcomes",
      "        O1 Shared-prefix group targets remain ordered.",
      "    decisions",
      "        D1 The first decision is addressable.",
      "        D2 The second decision is addressable.",
      "    constraints",
      "        C1 The constraint is addressable.",
      "    verification",
      "        V1 Verification references are addressable.",
      "",
    ].join("\n");
    const taskPhase = (phaseId: string, taskId: string, references: string) =>
      phase(phaseId, [
        `        ${taskId}`,
        `            title Generated ${taskId} reference task`,
        "            status open",
        "            priority high",
        `            derives_from ${references}`,
      ]);
    const scenario = {
      kind: "shared-prefix-references",
      plan: { id: "FuzzPlan", source: planSource },
      epics: [{ id: "FuzzEpic", source: epicSource }],
      phases: [
        {
          epic: "FuzzEpic",
          id: "P1",
          source: taskPhase(
            "P1",
            "T1",
            `@plan.FuzzPlan.{${targetIds.join(",")}}`,
          ),
        },
        {
          epic: "FuzzEpic",
          id: "P2",
          source: taskPhase("P2", "T2", `[${targets.join(", ")}]`),
        },
      ],
      expectedTargets: targets,
    };
    context.captureInput(scenario, graphScenarioStillFails);
    assertGraphScenario(scenario);
    return;
  }
  if (mode <= 1) {
    if (mode === 1) {
      const parentBlockerStatus = context.random.pick([
        "done",
        "in_progress",
      ] as const);
      const epicBlockerStatus = context.random.pick([
        "done",
        "in_progress",
      ] as const);
      const blockedEpicSource = [
        "epic FuzzEpic",
        "    title Generated graph Epic",
        "    status active",
        "    blocked_by [@task.Blockers.T4]",
        "",
      ].join("\n");
      const parent = phase("P1", [
        "        T1",
        "            title Cross-phase ancestor",
        "            status in_progress",
        "            priority low",
        "            blocked_by [@task.FuzzEpic.T3]",
        "        T3",
        "            title Parent blocker",
        `            status ${parentBlockerStatus}`,
        "            priority low",
      ]);
      const blockerEpicSource = [
        "epic Blockers",
        "    title External blocker Epic",
        "    status active",
        "",
      ].join("\n");
      const blockerPhaseSource = phase("P1", [
        "        T4",
        "            title Epic blocker",
        `            status ${epicBlockerStatus}`,
        "            priority low",
      ]);
      const tiePriority = context.random.pick(PRIORITIES);
      const child = phase("P2", [
        "        T10",
        "            title Equal priority task after T2 by natural ID order",
        "            status open",
        `            priority ${tiePriority}`,
        "        T2",
        "            title Cross-phase child",
        "            status open",
        `            priority ${tiePriority}`,
        "            parent [@task.FuzzEpic.T1]",
      ]);
      const expectedReady =
        parentBlockerStatus === "done" && epicBlockerStatus === "done";
      const unresolvedBlockers = [
        ...(parentBlockerStatus === "done" ? [] : ["@task.FuzzEpic.T3"]),
        ...(epicBlockerStatus === "done" ? [] : ["@task.Blockers.T4"]),
      ];
      const statusCounts: Record<string, number> = {
        open: 2,
        [parentBlockerStatus]: 1,
      };
      const finishedCount = parentBlockerStatus === "done" ? 1 : 0;
      const readyCandidates = [
        ...(epicBlockerStatus === "done" ? ["T10"] : []),
        ...(expectedReady ? ["T2"] : []),
      ];
      const scenario = {
        kind: "valid-readiness",
        epics: [
          { id: "FuzzEpic", source: blockedEpicSource },
          { id: "Blockers", source: blockerEpicSource },
        ],
        phases: [
          { epic: "FuzzEpic", id: "P1", source: parent },
          { epic: "FuzzEpic", id: "P2", source: child },
          { epic: "Blockers", id: "P1", source: blockerPhaseSource },
        ],
        expected: {
          ready: expectedReady,
          unresolvedBlockers,
          ...(readyCandidates.length > 0
            ? { nextTaskId: readyCandidates.sort(compareNaturalTaskIds)[0] }
            : {}),
          progress: {
            totalLeafTasks: 3,
            unfinishedLeafTasks: 3 - finishedCount,
            finishedLeafTasks: finishedCount,
            tombstoneLeafTasks: 0,
            statusCounts,
          },
        },
      };
      context.captureInput(scenario, graphScenarioStillFails);
      assert.ok(
        Buffer.byteLength(JSON.stringify(scenario), "utf8") <=
          MAX_CASE_INPUT_BYTES,
      );
      assertGraphScenario(scenario);
      return;
    }

    const tasks = generateTasks(context.random);
    const phaseSource = phase(
      "P1",
      shuffledTasks(context.random, tasks).flatMap(taskStatusLines),
    );
    const oracle = graphOracle(tasks);
    const scenario = {
      kind: "valid-random",
      epics: [{ id: "FuzzEpic", source: epicSource }],
      phases: [{ epic: "FuzzEpic", id: "P1", source: phaseSource }],
      tasks,
      expected: oracle,
    };
    context.captureInput(scenario, graphScenarioStillFails);
    assert.ok(
      Buffer.byteLength(epicSource + phaseSource, "utf8") <=
        MAX_GENERATED_TEXT_BYTES,
    );
    assert.ok(tasks.length <= MAX_GENERATED_COLLECTION);
    for (let index = 0; index < tasks.length; index += 1) {
      let depth = 0;
      let parentIndex = tasks[index]!.parentIndex;
      while (parentIndex !== undefined) {
        depth += 1;
        parentIndex = tasks[parentIndex]!.parentIndex;
      }
      assert.ok(
        depth <= MAX_GENERATED_DEPTH,
        `Generated parent depth exceeded ${MAX_GENERATED_DEPTH}.`,
      );
    }
    assertGraphScenario(scenario);
    return;
  }

  const title = randomWord(context.random);
  let phaseSources: readonly { readonly id: string; readonly source: string }[];
  let expectedCodes: readonly string[];
  if (mode === 2) {
    phaseSources = [
      {
        id: "P1",
        source: phase("P1", [
          "        T1",
          `            title ${title}`,
          "            status open",
          "            priority high",
        ]),
      },
      {
        id: "P2",
        source: phase("P2", [
          "        T1",
          `            title ${title}`,
          "            status open",
          "            priority medium",
        ]),
      },
    ];
    expectedCodes = ["DUPLICATE_TASK_ID"];
  } else if (mode === 3) {
    phaseSources = [
      {
        id: "P1",
        source: phase("P1", [
          "        T1",
          `            title ${title}`,
          "            status open",
          "            priority high",
          "            blocked_by [@task.FuzzEpic.T404]",
        ]),
      },
    ];
    expectedCodes = ["UNRESOLVED_TASK_REFERENCE"];
  } else if (mode === 4) {
    const betaEpicSource = [
      "epic Beta",
      "    title Other Epic",
      "    status active",
      "",
    ].join("\n");
    const betaPhaseSource = phase("P1", [
      "        T9",
      "            title Satisfied cross-Epic blocker",
      "            status done",
      "            priority high",
    ]);
    const alphaPhaseSource = phase("P1", [
      "        T1",
      `            title ${title}`,
      "            status open",
      "            priority high",
      "            blocked_by [@task.Beta.T9]",
    ]);
    const scenario = {
      kind: "valid-cross-epic-blocker",
      epics: [
        { id: "FuzzEpic", source: epicSource },
        { id: "Beta", source: betaEpicSource },
      ],
      phases: [
        { epic: "FuzzEpic", id: "P1", source: alphaPhaseSource },
        { epic: "Beta", id: "P1", source: betaPhaseSource },
      ],
    };
    context.captureInput(scenario, graphScenarioStillFails);
    assertGraphScenario(scenario);
    return;
  } else if (mode === 5) {
    const crossEpicParent = phase("P1", [
      "        T1",
      `            title ${title}`,
      "            status open",
      "            priority high",
      "            parent [@task.Beta.T9]",
    ]);
    const scenario = {
      kind: "invalid-phase",
      phase: crossEpicParent,
      expectedDiagnosticCodes: ["TASK_PARENT_EPIC"],
    };
    context.captureInput(scenario, graphScenarioStillFails);
    assertGraphScenario(scenario);
    return;
  } else if (mode === 6) {
    phaseSources = [
      {
        id: "P1",
        source: phase("P1", [
          "        T1",
          `            title ${title}`,
          "            status open",
          "            priority high",
          "            parent [@T2]",
          "        T2",
          `            title ${title}`,
          "            status open",
          "            priority medium",
          "            parent [@T1]",
          "        T3",
          `            title ${title}`,
          "            status open",
          "            priority high",
          "            blocked_by [@T4]",
          "        T4",
          `            title ${title}`,
          "            status open",
          "            priority medium",
          "            blocked_by [@T3]",
        ]),
      },
    ];
    expectedCodes = ["TASK_PARENT_CYCLE", "TASK_BLOCKER_CYCLE"];
  } else {
    const cardinalityAndDirection = phase("P1", [
      "        T1",
      `            title ${title}`,
      "            status open",
      "            priority high",
      "        T2",
      `            title ${title}`,
      "            status open",
      "            priority medium",
      "            parent [@task.FuzzEpic.T1, @task.FuzzEpic.T3]",
      "            derives_from [@task.FuzzEpic.T1]",
      "        T3",
      `            title ${title}`,
      "            status open",
      "            priority low",
    ]);
    const scenario = {
      kind: "invalid-phase",
      phase: cardinalityAndDirection,
      expectedDiagnosticCodes: [
        "TASK_PARENT_CARDINALITY",
        "INVALID_PLAN_REFERENCE",
      ],
    };
    context.captureInput(scenario, graphScenarioStillFails);
    assertGraphScenario(scenario);
    return;
  }
  const scenario = {
    kind: "invalid-repository",
    epics: [{ id: "FuzzEpic", source: epicSource }],
    phases: phaseSources.map(({ id, source }) => ({
      epic: "FuzzEpic",
      id,
      source,
    })),
    expectedDiagnosticCodes: expectedCodes,
  };
  context.captureInput(scenario, graphScenarioStillFails);
  assert.ok(
    Buffer.byteLength(JSON.stringify(scenario), "utf8") <= MAX_CASE_INPUT_BYTES,
  );
  assertGraphScenario(scenario);
}

async function captureWorkflowCli(args: readonly string[]): Promise<{
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}> {
  let stdout = "";
  let stderr = "";
  const originalStdout = process.stdout.write.bind(process.stdout);
  const originalStderr = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    stdout +=
      typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    const callback = rest.find(
      (value): value is () => void => typeof value === "function",
    );
    callback?.();
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    stderr +=
      typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    const callback = rest.find(
      (value): value is () => void => typeof value === "function",
    );
    callback?.();
    return true;
  }) as typeof process.stderr.write;
  try {
    const exitCode = await runWorkflowCli(args);
    return { exitCode, stdout, stderr };
  } finally {
    process.stdout.write = originalStdout;
    process.stderr.write = originalStderr;
  }
}

function cliRootAlias(root: string, variant: number): string {
  switch (variant) {
    case 0:
      return root;
    case 1:
      return `${root}/`;
    case 2:
      return `${root}/.`;
    case 3:
      return `${root}/not-created/../`;
    case 4:
      return `${dirname(root)}/./${basename(root)}`;
    default:
      return `${root}/unused/../`;
  }
}

interface CliArgvScenario {
  readonly mode: number;
  readonly args: readonly string[];
  readonly rootAlias: string;
  readonly invalidRoot: string;
  readonly expectedExitCode: number;
}

function assertEffectHelpDoc(
  output: string,
  command: typeof CLI_NAME | `${typeof CLI_NAME} check`,
): void {
  assert.match(output, /^DESCRIPTION\n/);
  assert.match(output, /\nUSAGE\n/);
  assert.match(output, /\nGLOBAL FLAGS\n/);
  assert.match(output, /--help, -h/);
  assert.match(output, /--version, -v/);
  assert.match(output, /--completions <bash\|zsh\|fish\|sh>/);
  if (command === CLI_NAME) {
    assert.match(output, /Inspect and manage workflow repositories\./);
    assert.ok(output.includes(`${CLI_NAME} <subcommand> [flags]`));
    assert.match(output, /\nFLAGS\n/);
    assert.match(output, /--json\s+Emit command results as JSON\./);
    assert.match(output, /--root DIR\s+Use this repository root/);
    assert.match(output, /\nSUBCOMMANDS\n/);
    for (const subcommand of [
      "init",
      "check",
      "list",
      "show",
      "refs",
      "next",
      "create",
      "edit",
      "link",
      "unlink",
      "format",
      "cleanup",
      "migrate",
      "export",
      "import",
    ]) {
      assert.match(output, new RegExp(`\\n  ${subcommand}\\s`));
    }
  } else {
    assert.match(output, /Validate repository artifacts, graph and links\./);
    assert.ok(output.includes(`${cmd("check")} [flags] [<path>]`));
    assert.match(output, /\nARGUMENTS\n/);
    assert.match(output, /\nFLAGS\n/);
  }
}

export async function sameCanonicalPathIdentity(
  leftPath: string,
  rightPath: string,
): Promise<boolean> {
  return (await realpath(leftPath)) === (await realpath(rightPath));
}

async function assertCliScenarioResult(
  scenario: CliArgvScenario,
  result: {
    readonly exitCode: number;
    readonly stdout: string;
    readonly stderr: string;
  },
  rootAlias: string,
  invalidRoot: string,
): Promise<void> {
  assert.equal(result.exitCode, scenario.expectedExitCode);
  if (scenario.mode === 0) {
    assert.equal(result.stderr, "");
    const parsed = JSON.parse(result.stdout) as {
      ok: boolean;
      command: string;
      root: string;
      diagnostics: readonly unknown[];
    };
    assert.deepEqual(parsed, {
      ok: true,
      command: "check",
      root: resolve(rootAlias),
      diagnostics: [],
    });
  } else if (scenario.mode === 1) {
    assert.equal(result.stdout, "");
    const diagnosticPrefix = "Repository root must be a real directory: ";
    assert.ok(result.stderr.startsWith(diagnosticPrefix));
    assert.ok(result.stderr.endsWith("\n"));
    const diagnosticRoot = result.stderr.slice(diagnosticPrefix.length, -1);
    assert.equal(
      await sameCanonicalPathIdentity(diagnosticRoot, invalidRoot),
      true,
      "diagnostic root and invalid root identify the same canonical path",
    );
  } else if (
    scenario.mode === 2 ||
    scenario.mode === 3 ||
    scenario.mode === 6
  ) {
    assert.equal(result.stdout, "");
    const diagnostic =
      scenario.mode === 2
        ? "--root requires a directory path."
        : scenario.mode === 3
          ? "--root may be specified once."
          : "--json may be specified once.";
    const errorPrefix = `\nERROR\n  ${diagnostic}\n`;
    assert.ok(result.stderr.startsWith(errorPrefix));
    assertEffectHelpDoc(
      result.stderr.slice(errorPrefix.length),
      `${CLI_NAME} check`,
    );
    assert.ok(result.stderr.endsWith("\n"));
  } else if (scenario.mode === 4) {
    assert.equal(result.stdout, "");
    const errorPrefix = `\nERROR\n  Unknown subcommand "unknown-family" for "${CLI_NAME}"\n`;
    assert.ok(result.stderr.startsWith(errorPrefix));
    assertEffectHelpDoc(result.stderr.slice(errorPrefix.length), CLI_NAME);
    assert.ok(result.stderr.endsWith("\n"));
  } else if (scenario.mode === 5) {
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, helpText);
  } else {
    assert.equal(result.stdout, "");
    assert.ok(
      result.stderr.startsWith(
        `Usage: ${cmd("check [path] [--limit <N>|--all] [--json] [--root <dir>]")}\n`,
      ),
    );
    assert.ok(result.stderr.endsWith(helpText));
  }
}

async function cliScenarioStillFails(
  candidate: string,
  root: string,
  invalidRoot: string,
): Promise<boolean> {
  let scenario: CliArgvScenario;
  try {
    scenario = JSON.parse(candidate) as CliArgvScenario;
  } catch {
    return false;
  }
  if (
    !Number.isInteger(scenario.mode) ||
    !Array.isArray(scenario.args) ||
    !scenario.args.every((argument) => typeof argument === "string") ||
    typeof scenario.rootAlias !== "string" ||
    !Number.isInteger(scenario.expectedExitCode)
  ) {
    return false;
  }
  const expectedExitCode =
    scenario.mode === 0 || scenario.mode === 5
      ? 0
      : scenario.mode === 1
        ? 1
        : 2;
  if (scenario.expectedExitCode !== expectedExitCode) return false;
  const normalizedRootAlias = scenario.rootAlias.replaceAll(
    "$ROOT/repo space Ω",
    root,
  );
  const rootOption = scenario.args.indexOf("--root");
  const validShape =
    scenario.mode === 0
      ? scenario.args.includes("check") &&
        scenario.args.includes("--json") &&
        (scenario.args.includes(scenario.rootAlias) ||
          (rootOption >= 0 &&
            scenario.args[rootOption + 1] === scenario.rootAlias))
      : scenario.mode === 1
        ? scenario.args[0] === "check" &&
          rootOption >= 0 &&
          scenario.args[rootOption + 1] === "$INVALID_ROOT"
        : scenario.mode === 2
          ? scenario.args[0] === "check" &&
            scenario.args[1] === "--root" &&
            (scenario.args.length === 2 ||
              scenario.args.join(" ") === "check --root --json")
          : scenario.mode === 3
            ? scenario.args.filter((argument) => argument === "--root")
                .length === 2 &&
              scenario.args.includes("check") &&
              scenario.args.every(
                (argument, index) =>
                  argument !== "--root" || index + 1 < scenario.args.length,
              )
            : scenario.mode === 4
              ? scenario.args.length === 1
                ? scenario.args[0] === "unknown-family"
                : scenario.args[0] === "unknown-family" &&
                  rootOption >= 0 &&
                  scenario.args[rootOption + 1] === "$ROOT/repo space Ω"
              : scenario.mode === 5
                ? scenario.args.length === 0
                : scenario.mode === 6
                  ? scenario.args.filter((argument) => argument === "--json")
                      .length === 2 && scenario.args.includes("check")
                  : scenario.mode === 7 &&
                    scenario.args[0] === "check" &&
                    scenario.args.includes(scenario.rootAlias) &&
                    rootOption >= 0 &&
                    scenario.args[rootOption + 1] === "$ROOT/repo space Ω";
  if (!validShape) return false;
  try {
    const args = scenario.args.map((argument) =>
      argument
        .replaceAll("$ROOT/repo space Ω", root)
        .replaceAll("$INVALID_ROOT", invalidRoot),
    );
    const before = await snapshotTree(root);
    const result = await captureWorkflowCli(args);
    assert.deepEqual(await snapshotTree(root), before);
    await assertCliScenarioResult(
      scenario,
      result,
      normalizedRootAlias,
      invalidRoot,
    );
    return false;
  } catch {
    return true;
  }
}

async function cliArgvPathCase(context: FuzzCaseContext): Promise<void> {
  // The three routine seeds together visit every argv mode in their four cases.
  const mode = ((context.seed % 8) + context.caseIndex * 3) % 8;
  const root = join(context.sandboxRoot!, "repo space Ω");
  const rootAlias = cliRootAlias(root, context.random.int(6));
  const style = context.random.int(4);
  const invalidRootDirectory = join(
    context.sandboxRoot!,
    `invalid-root-case-${context.caseIndex}`,
  );
  const invalidRoot = join(invalidRootDirectory, "not a repository Ω");
  if (mode === 1) {
    const invalidRootTarget = join(
      invalidRootDirectory,
      "not a repository target Ω",
    );
    await mkdir(invalidRootDirectory);
    await writeFile(invalidRootTarget, "not a directory\n", "utf8");
    await symlink(invalidRootTarget, invalidRoot);
  }
  const args =
    mode === 0
      ? style === 0
        ? ["--json", "check", "--root", rootAlias]
        : style === 1
          ? ["check", "--root", rootAlias, "--json"]
          : style === 2
            ? ["--", "check", "--root", rootAlias, "--json"]
            : ["check", rootAlias, "--json"]
      : mode === 1
        ? ["check", "--root", invalidRoot, "--json"]
        : mode === 2
          ? ["check", "--root", "--json"]
          : mode === 3
            ? ["check", "--root", root, "--root", root]
            : mode === 4
              ? ["unknown-family", "--root", root]
              : mode === 5
                ? []
                : mode === 6
                  ? ["check", "--root", root, "--json", "--json"]
                  : ["check", rootAlias, "--root", root];
  const scenario: CliArgvScenario = {
    mode,
    args: args
      .map((argument) => argument.replaceAll(root, "$ROOT/repo space Ω"))
      .map((argument) => argument.replaceAll(invalidRoot, "$INVALID_ROOT")),
    rootAlias: rootAlias.replaceAll(root, "$ROOT/repo space Ω"),
    invalidRoot: "$INVALID_ROOT",
    expectedExitCode: mode === 0 || mode === 5 ? 0 : mode === 1 ? 1 : 2,
  };
  context.captureInput(scenario, (candidate) =>
    cliScenarioStillFails(candidate, root, invalidRoot),
  );
  const before = await snapshotTree(root);
  const result = await captureWorkflowCli(args);
  assert.deepEqual(
    await snapshotTree(root),
    before,
    "workflow check must not write repository files",
  );
  await assertCliScenarioResult(scenario, result, rootAlias, invalidRoot);
}

function transactionText(random: CaseRandom, label: string): string {
  const pieces = [label, randomWord(random), randomWord(random)];
  const separator = random.pick(["\n", "\r\n", "\n\n"] as const);
  const suffix = random.pick(["", "\n", "\r\n"] as const);
  const text = pieces.join(separator) + suffix;
  if (Buffer.byteLength(text, "utf8") > MAX_GENERATED_TEXT_BYTES) {
    throw new RangeError("Transaction fuzz content exceeded its byte bound.");
  }
  return text;
}

export async function snapshotTree(
  root: string,
): Promise<Record<string, FuzzTreeEntrySnapshot>> {
  const result: Record<string, FuzzTreeEntrySnapshot> = {};
  async function visit(directory: string, prefix = ""): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((left, right) =>
      left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
    );
    for (const entry of entries) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolutePath = join(directory, entry.name);
      const metadata = await lstat(absolutePath);
      if (metadata.isSymbolicLink()) {
        setTreeSnapshotEntry(result, path, {
          kind: "symlink",
          target: await readlink(absolutePath),
        });
      } else if (metadata.isDirectory()) {
        setTreeSnapshotEntry(result, path, {
          kind: "directory",
          mode: metadata.mode & 0o7777,
        });
        await visit(absolutePath, path);
      } else if (metadata.isFile()) {
        setTreeSnapshotEntry(result, path, {
          kind: "file",
          mode: metadata.mode & 0o7777,
          content: await readFile(absolutePath, "utf8"),
        });
      }
    }
  }
  await visit(root);
  return result;
}

export function assertCompleteTreeState(
  actual: Readonly<Record<string, FuzzTreeEntrySnapshot>>,
  expected: Readonly<Record<string, FuzzTreeEntrySnapshot>>,
): void {
  assert.deepEqual(
    actual,
    expected,
    "filesystem tree differs by path, kind, mode, content, or link target",
  );
}

function cloneTreeSnapshot(
  snapshot: Readonly<Record<string, FuzzTreeEntrySnapshot>>,
): Record<string, FuzzTreeEntrySnapshot> {
  return Object.fromEntries(Object.entries(snapshot));
}

function setTreeSnapshotEntry(
  snapshot: Record<string, FuzzTreeEntrySnapshot>,
  path: string,
  entry: FuzzTreeEntrySnapshot,
): void {
  Object.defineProperty(snapshot, path, {
    value: entry,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export function expectedTreeAfterChanges(
  before: Readonly<Record<string, FuzzTreeEntrySnapshot>>,
  changes: readonly FileChange[],
): Record<string, FuzzTreeEntrySnapshot> {
  const expected = cloneTreeSnapshot(before);
  const defaultFileMode = 0o666 & ~process.umask();
  for (const change of changes) {
    if (change.content === null) {
      delete expected[change.path];
      continue;
    }
    const previous = Object.hasOwn(before, change.path)
      ? before[change.path]
      : undefined;
    assert.ok(
      !previous || previous.kind === "file",
      `transaction target ${change.path} is not a file`,
    );
    setTreeSnapshotEntry(expected, change.path, {
      kind: "file",
      mode:
        previous?.kind === "file"
          ? previous.mode
          : change.mode !== undefined
            ? change.mode
            : defaultFileMode,
      content: change.content,
    });
  }
  return expected;
}

function assertTargetFileContents(
  snapshot: Readonly<Record<string, FuzzTreeEntrySnapshot>>,
  contents: Readonly<Record<string, string>>,
): void {
  for (const [path, content] of Object.entries(contents)) {
    assert.ok(
      Object.hasOwn(snapshot, path),
      `transaction target ${path} should be present`,
    );
    assert.equal(
      snapshot[path]?.kind,
      "file",
      `transaction target ${path} should be a file`,
    );
    assert.equal(
      snapshotFileContent(snapshot, path),
      content,
      `transaction target ${path} content`,
    );
  }
}

async function prepareTransactionSentinels(root: string): Promise<void> {
  const emptyDirectory = join(root, "__fuzz_sentinel_empty");
  const modeFile = join(root, "__fuzz_sentinel_mode.txt");
  await mkdir(emptyDirectory);
  await chmod(emptyDirectory, 0o750);
  await writeFile(modeFile, "preserve sentinel mode\n", "utf8");
  await chmod(modeFile, 0o600);
  await symlink("__fuzz_sentinel_mode.txt", join(root, "__fuzz_sentinel_link"));
}

function snapshotFileContent(
  snapshot: Readonly<Record<string, FuzzTreeEntrySnapshot>>,
  path: string,
): string | undefined {
  const entry = snapshot[path];
  return entry?.kind === "file" ? entry.content : undefined;
}

async function prepareTransactionScenario(
  scenario: Record<string, unknown>,
  root: string,
  coordinator = false,
): Promise<void> {
  await prepareTransactionSentinels(root);
  if (coordinator) {
    await mkdir(join(root, RECORDS_DIR), { recursive: true });
  }
  const changes = scenario.changes as FileChange[];
  const parents = new Set(changes.map(({ path }) => dirname(join(root, path))));
  for (const parent of parents) {
    if (parent !== root) await mkdir(parent, { recursive: true });
  }
  const expectedBefore = scenario.expectedBefore as Record<string, string>;
  for (const [path, content] of Object.entries(expectedBefore)) {
    const absolute = join(root, path);
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, content, "utf8");
    await chmod(absolute, 0o640);
  }
}

function assertTransactionRollbackTree(
  actual: Readonly<Record<string, FuzzTreeEntrySnapshot>>,
  before: Readonly<Record<string, FuzzTreeEntrySnapshot>>,
  changes: readonly FileChange[],
  options: {
    readonly conflictPath?: string;
    readonly incompleteRollback?: boolean;
  } = {},
): void {
  const expected = cloneTreeSnapshot(before);
  const exceptionalPath =
    options.conflictPath ??
    (options.incompleteRollback
      ? changes
          .filter(({ expected: expectedContent }) => expectedContent !== null)
          .map(({ path }) => path)
          .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
          .at(-1)
      : undefined);
  if (!exceptionalPath) {
    assertCompleteTreeState(actual, expected);
    return;
  }

  const backupPaths = Object.keys(actual).filter(
    (path) =>
      path.startsWith(`${exceptionalPath}.codex-`) && path.endsWith(".bak"),
  );
  assert.equal(
    backupPaths.length,
    1,
    `expected exactly one recovery backup for ${exceptionalPath}`,
  );
  const backupPath = backupPaths[0]!;
  const originalEntry = Object.hasOwn(before, exceptionalPath)
    ? before[exceptionalPath]
    : undefined;
  assert.ok(
    originalEntry?.kind === "file",
    `expected ${exceptionalPath} to have a file baseline`,
  );
  setTreeSnapshotEntry(expected, backupPath, originalEntry);

  if (options.incompleteRollback) {
    delete expected[exceptionalPath];
  } else {
    setTreeSnapshotEntry(expected, exceptionalPath, {
      ...originalEntry,
      content: "fuzz external concurrent edit",
    });
  }
  assertCompleteTreeState(actual, expected);
}

type FuzzTransactionOptions = Omit<
  FileTransactionOptions,
  "assertReadSnapshot" | "dryRun"
>;

async function applyFuzzTransaction(
  root: string,
  changes: readonly FileChange[],
  options: FuzzTransactionOptions,
  coordinator: boolean,
  stages: string[],
): Promise<FileTransactionResult> {
  if (!coordinator) return applyFileTransaction(root, changes, options);
  return executeRepositoryMutation(
    root,
    async () => ({
      changes,
      transactionOptions: options,
      validate: async () => undefined,
      postcondition: async (_context, transaction) => transaction,
    }),
    { observer: { onStage: (stage) => stages.push(stage) } },
  );
}

async function assertTransactionScenarioOutcome(
  scenario: Record<string, unknown>,
  root: string,
  coordinator = false,
): Promise<void> {
  const changes = scenario.changes as FileChange[];
  const expectedBefore = scenario.expectedBefore as Record<string, string>;
  const expectedAfter = scenario.expectedAfter as Record<string, string>;
  const expectedActions = scenario.expectedActions as readonly {
    readonly path: string;
    readonly action: string;
  }[];
  const before = await snapshotTree(root);
  assertTargetFileContents(before, expectedBefore);
  const stages: string[] = [];
  const options: FuzzTransactionOptions = {
    probeHardLinkSupport: async () => {},
  };
  const expectedCoordinatorStages = [
    "lock-acquired",
    "snapshot-captured",
    "checked-admitted",
    "proposal-built",
    "validated",
    "transaction-applied",
    "postcondition-verified",
  ];

  const failure = recordValue(scenario.failure);
  if (!failure) {
    const result = await applyFuzzTransaction(
      root,
      changes,
      options,
      coordinator,
      stages,
    );
    assert.equal(result.written, changes.length > 0);
    assert.deepEqual(
      result.preview.map(({ path, action }) => ({ path, action })),
      expectedActions,
    );
    const actual = await snapshotTree(root);
    assertCompleteTreeState(actual, expectedTreeAfterChanges(before, changes));
    assertTargetFileContents(actual, expectedAfter);
    if (coordinator) assert.deepEqual(stages, expectedCoordinatorStages);
    return;
  }

  const stageFailureAt =
    typeof failure.stageInstallCall === "number"
      ? failure.stageInstallCall
      : undefined;
  const backupRenameFailureAt =
    typeof failure.backupRenameCall === "number"
      ? failure.backupRenameCall
      : undefined;
  const conflictPath =
    typeof failure.externalEdit === "string" ? failure.externalEdit : undefined;
  const incompleteRollback = failure.incompleteRollback === true;
  let stageInstallCalls = 0;
  let backupRenameCalls = 0;
  let backupRestoreCalls = 0;
  const faultOptions: FuzzTransactionOptions = {
    ...options,
    renameFile: async (from, to) => {
      backupRenameCalls += 1;
      if (backupRenameCalls === backupRenameFailureAt) {
        throw new Error(
          `fuzz injected backup rename failure at ${backupRenameFailureAt}`,
        );
      }
      await rename(from, to);
    },
    linkFile: async (from, to) => {
      if (from.endsWith(".tmp")) {
        stageInstallCalls += 1;
        if (stageInstallCalls === stageFailureAt) {
          throw new Error(
            `fuzz injected stage link failure at ${stageFailureAt}`,
          );
        }
      }
      if (from.endsWith(".bak")) {
        backupRestoreCalls += 1;
        if (incompleteRollback && backupRestoreCalls === 1) {
          throw new Error("fuzz injected rollback restore failure");
        }
      }
      await link(from, to);
      if (conflictPath && from.endsWith(".tmp") && stageInstallCalls === 1) {
        await writeFile(
          join(root, conflictPath),
          "fuzz external concurrent edit",
          "utf8",
        );
      }
    },
  };
  await assert.rejects(
    applyFuzzTransaction(root, changes, faultOptions, coordinator, stages),
    (error: unknown) => {
      if (incompleteRollback || conflictPath) {
        assert.ok(error instanceof AggregateError);
        assert.match(error.message, /rollback was incomplete/);
        assert.ok(
          error.errors.some(
            (item) =>
              item instanceof Error &&
              /fuzz injected stage link failure/.test(item.message),
          ),
        );
        if (incompleteRollback) {
          assert.ok(
            error.errors.some(
              (item) =>
                item instanceof Error &&
                /fuzz injected rollback restore failure/.test(item.message),
            ),
          );
        }
      } else {
        assert.ok(error instanceof Error);
        assert.match(
          error.message,
          backupRenameFailureAt !== undefined
            ? /fuzz injected backup rename failure/
            : /fuzz injected stage link failure/,
        );
      }
      return true;
    },
  );
  if (coordinator) {
    assert.deepEqual(stages, [
      "lock-acquired",
      "snapshot-captured",
      "checked-admitted",
      "proposal-built",
      "validated",
    ]);
  }
  const actual = await snapshotTree(root);
  assertTransactionRollbackTree(actual, before, changes, {
    ...(conflictPath ? { conflictPath } : {}),
    ...(incompleteRollback ? { incompleteRollback: true } : {}),
  });
}

async function transactionScenarioStillFails(
  candidate: string,
  sandboxRoot: string,
  coordinator = false,
): Promise<boolean> {
  let scenario: Record<string, unknown>;
  try {
    scenario = JSON.parse(candidate) as Record<string, unknown>;
  } catch {
    return false;
  }
  if (!Array.isArray(scenario.changes)) return false;
  if (coordinator && scenario.kind !== "coordinator-transaction-fault") {
    return false;
  }
  if (!coordinator && scenario.kind !== undefined) return false;
  const changes = scenario.changes as FileChange[];
  if (
    changes.some(
      (change) =>
        typeof change !== "object" ||
        change === null ||
        typeof change.path !== "string" ||
        change.path.length === 0 ||
        change.path.includes("\\") ||
        change.path.startsWith("/") ||
        change.path
          .split("/")
          .some((segment) => segment === ".." || segment === "." || !segment) ||
        (change.expected !== null && typeof change.expected !== "string") ||
        (change.content !== null && typeof change.content !== "string"),
    )
  ) {
    return false;
  }
  const rebuilt = transactionScenarioWithChanges(scenario, changes);
  try {
    assert.deepEqual(rebuilt.expectedBefore, scenario.expectedBefore);
    assert.deepEqual(rebuilt.expectedAfter, scenario.expectedAfter);
    assert.deepEqual(rebuilt.expectedActions, scenario.expectedActions);
  } catch {
    return false;
  }
  const failure = recordValue(scenario.failure);
  if (scenario.failure !== null && failure === undefined) return false;
  if (failure) {
    if (
      (failure.stageInstallCall !== undefined &&
        (typeof failure.stageInstallCall !== "number" ||
          !Number.isInteger(failure.stageInstallCall) ||
          failure.stageInstallCall < 1)) ||
      (failure.backupRenameCall !== undefined &&
        (typeof failure.backupRenameCall !== "number" ||
          !Number.isInteger(failure.backupRenameCall) ||
          failure.backupRenameCall < 1)) ||
      (failure.externalEdit !== undefined &&
        typeof failure.externalEdit !== "string") ||
      (failure.incompleteRollback !== undefined &&
        typeof failure.incompleteRollback !== "boolean") ||
      (failure.stageInstallCall === undefined &&
        failure.backupRenameCall === undefined) ||
      (failure.stageInstallCall !== undefined &&
        failure.backupRenameCall !== undefined)
    ) {
      return false;
    }
    const existing = changes.filter(({ expected }) => expected !== null);
    const installs = changes.filter(({ content }) => content !== null);
    if (
      typeof failure.stageInstallCall === "number" &&
      (failure.stageInstallCall < 1 ||
        failure.stageInstallCall > installs.length)
    ) {
      return false;
    }
    if (
      typeof failure.backupRenameCall === "number" &&
      (failure.backupRenameCall < 1 ||
        failure.backupRenameCall > existing.length)
    ) {
      return false;
    }
    if (
      typeof failure.externalEdit === "string" &&
      !existing.some((change) => change.path === failure.externalEdit)
    ) {
      return false;
    }
    if (
      failure.externalEdit !== undefined &&
      failure.stageInstallCall === undefined
    )
      return false;
    if (
      failure.incompleteRollback === true &&
      failure.stageInstallCall === undefined
    )
      return false;
  }
  const root = await mkdtemp(join(sandboxRoot, "counterexample-"));
  try {
    await prepareTransactionScenario(scenario, root, coordinator);
  } catch {
    await rm(root, { recursive: true, force: true });
    return false;
  }
  try {
    await assertTransactionScenarioOutcome(scenario, root, coordinator);
    return false;
  } catch {
    return true;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

export async function verifyTransactionScenarioForShrinking(
  candidate: string,
  sandboxRoot: string,
): Promise<boolean> {
  return transactionScenarioStillFails(candidate, sandboxRoot);
}

export async function verifyCoordinatorTransactionScenarioForShrinking(
  candidate: string,
  sandboxRoot: string,
): Promise<boolean> {
  const previousStateHome = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = join(sandboxRoot, "coordinator-state");
  try {
    return await transactionScenarioStillFails(candidate, sandboxRoot, true);
  } finally {
    if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previousStateHome;
  }
}

type TransactionRollbackOperation = "create" | "delete" | "update";

export function transactionRollbackOperations(
  mode: number,
): readonly TransactionRollbackOperation[] {
  switch (mode) {
    case 5:
    case 6:
    case 7:
      return ["update", "delete", "create"];
    case 8:
      return ["create", "create"];
    case 9:
      return ["delete", "delete"];
    default:
      return [];
  }
}

async function transactionFaultCase(
  context: FuzzCaseContext,
  coordinator = false,
): Promise<void> {
  const caseRoot = join(context.sandboxRoot!, `case-${context.caseIndex}`);
  await mkdir(caseRoot);
  try {
    await prepareTransactionSentinels(caseRoot);
    if (coordinator) {
      await mkdir(join(caseRoot, RECORDS_DIR), { recursive: true });
    }
    // The three routine seed windows span all ten operation/fault modes.
    const routineSeedIndex = ROUTINE_SEEDS.indexOf(
      context.seed as (typeof ROUTINE_SEEDS)[number],
    );
    const modeOffset =
      routineSeedIndex >= 0 ? routineSeedIndex * 4 : context.seed % 10;
    const faultMode = (context.caseIndex + modeOffset) % 10;
    const fileCount =
      faultMode === 0
        ? 0
        : faultMode === 4 || (faultMode >= 5 && faultMode <= 7)
          ? 3
          : faultMode === 8 || faultMode === 9
            ? 2
            : 1 + context.random.int(3);
    const changes: FileChange[] = [];
    const before: Record<string, string> = {};
    const after: Record<string, string> = {};
    let conflictPath: string | undefined;
    for (let index = 0; index < fileCount; index += 1) {
      const faultPaths =
        faultMode >= 5 && faultMode <= 7
          ? ["a-update.txt", "m-delete.txt", "z-create.txt"]
          : faultMode === 8
            ? ["a-create.txt", "z-create.txt"]
            : faultMode === 9
              ? ["a-delete.txt", "z-delete.txt"]
              : undefined;
      const path =
        faultPaths?.[index] ??
        (index % 3 === 0
          ? `nested/α-${index}.txt`
          : index % 3 === 1
            ? `space ${index}.txt`
            : `file-${index}.txt`);
      const parent = dirname(join(caseRoot, path));
      if (parent !== caseRoot) await mkdir(parent, { recursive: true });
      const oldContent = transactionText(context.random, `old-${index}`);
      const newContent = transactionText(context.random, `new-${index}`);
      const rollbackOperations = transactionRollbackOperations(faultMode);
      const operation: TransactionRollbackOperation | "none" =
        rollbackOperations[index] ??
        (faultMode === 2 || faultMode === 8
          ? "create"
          : faultMode === 3 || faultMode === 9
            ? "delete"
            : faultMode === 4
              ? (["update", "delete", "create"] as const)[index]!
              : faultMode === 1
                ? "update"
                : "none");
      if (operation === "delete" || operation === "update") {
        await writeFile(join(caseRoot, path), oldContent, "utf8");
        await chmod(join(caseRoot, path), 0o640);
        before[path] = oldContent;
      }
      if (operation === "create") {
        after[path] = newContent;
        changes.push({
          path,
          expected: null,
          content: newContent,
          mode: context.random.pick([0o600, 0o640, 0o644] as const),
        });
      } else if (operation === "delete") {
        changes.push({ path, expected: oldContent, content: null });
      } else if (operation === "update") {
        after[path] = newContent;
        changes.push({ path, expected: oldContent, content: newContent });
      }
    }
    if (context.random.bool()) changes.reverse();

    const stageFailureAt = [5, 7, 8].includes(faultMode) ? 2 : undefined;
    const backupRenameFailureAt = [6, 9].includes(faultMode) ? 2 : undefined;
    const rollbackConflict = faultMode === 5;
    const incompleteRollback = faultMode === 7;
    if (rollbackConflict) {
      conflictPath = Object.keys(before).sort((left, right) =>
        left < right ? -1 : left > right ? 1 : 0,
      )[0];
      assert.ok(conflictPath);
    }
    const expectedActions = changes
      .map((change) => ({
        path: change.path,
        action:
          change.content === null
            ? "delete"
            : change.expected === null
              ? "create"
              : "update",
      }))
      .sort((left, right) =>
        left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
      );
    const beforeTree = await snapshotTree(caseRoot);
    assertTargetFileContents(beforeTree, before);
    const scenario = {
      ...(coordinator ? { kind: "coordinator-transaction-fault" } : {}),
      mode: faultMode,
      changes,
      failure:
        stageFailureAt === undefined && backupRenameFailureAt === undefined
          ? null
          : {
              ...(stageFailureAt !== undefined
                ? { stageInstallCall: stageFailureAt }
                : {}),
              ...(backupRenameFailureAt !== undefined
                ? { backupRenameCall: backupRenameFailureAt }
                : {}),
              ...(rollbackConflict ? { externalEdit: conflictPath } : {}),
              incompleteRollback,
            },
      expectedBefore: before,
      expectedAfter: after,
      expectedActions,
    };
    context.captureInput(scenario, (candidate) =>
      transactionScenarioStillFails(
        candidate,
        context.sandboxRoot!,
        coordinator,
      ),
    );

    const stages: string[] = [];
    if (stageFailureAt === undefined && backupRenameFailureAt === undefined) {
      const result = await applyFuzzTransaction(
        caseRoot,
        changes,
        { probeHardLinkSupport: async () => {} },
        coordinator,
        stages,
      );
      assert.equal(result.written, changes.length > 0);
      assert.deepEqual(
        result.preview.map(({ path, action }) => ({ path, action })),
        expectedActions,
      );
      const actual = await snapshotTree(caseRoot);
      assertCompleteTreeState(
        actual,
        expectedTreeAfterChanges(beforeTree, changes),
      );
      assertTargetFileContents(actual, after);
      if (coordinator) {
        assert.deepEqual(stages, [
          "lock-acquired",
          "snapshot-captured",
          "checked-admitted",
          "proposal-built",
          "validated",
          "transaction-applied",
          "postcondition-verified",
        ]);
      }
    } else {
      let stageInstallCalls = 0;
      let backupRenameCalls = 0;
      let backupRestoreCalls = 0;
      await assert.rejects(
        applyFuzzTransaction(
          caseRoot,
          changes,
          {
            probeHardLinkSupport: async () => {},
            renameFile: async (from, to) => {
              backupRenameCalls += 1;
              if (backupRenameCalls === backupRenameFailureAt) {
                throw new Error(
                  `fuzz injected backup rename failure at ${backupRenameFailureAt}`,
                );
              }
              await rename(from, to);
            },
            linkFile: async (from, to) => {
              if (from.endsWith(".tmp")) {
                stageInstallCalls += 1;
                if (stageInstallCalls === stageFailureAt) {
                  throw new Error(
                    `fuzz injected stage link failure at ${stageFailureAt}`,
                  );
                }
              }
              if (from.endsWith(".bak")) {
                backupRestoreCalls += 1;
                if (incompleteRollback && backupRestoreCalls === 1) {
                  throw new Error("fuzz injected rollback restore failure");
                }
              }
              await link(from, to);
              if (
                rollbackConflict &&
                from.endsWith(".tmp") &&
                stageInstallCalls === 1
              ) {
                await writeFile(
                  join(caseRoot, conflictPath!),
                  "fuzz external concurrent edit",
                  "utf8",
                );
              }
            },
          },
          coordinator,
          stages,
        ),
        (error: unknown) => {
          if (incompleteRollback || rollbackConflict) {
            assert.ok(error instanceof AggregateError);
            assert.match(error.message, /rollback was incomplete/);
            assert.ok(
              error.errors.some(
                (item) =>
                  item instanceof Error &&
                  /fuzz injected stage link failure/.test(item.message),
              ),
            );
            if (incompleteRollback) {
              assert.ok(
                error.errors.some(
                  (item) =>
                    item instanceof Error &&
                    /fuzz injected rollback restore failure/.test(item.message),
                ),
              );
            }
          } else {
            assert.ok(error instanceof Error);
            assert.match(
              error.message,
              backupRenameFailureAt !== undefined
                ? /fuzz injected backup rename failure/
                : /fuzz injected stage link failure/,
            );
          }
          return true;
        },
      );

      if (coordinator) {
        assert.deepEqual(stages, [
          "lock-acquired",
          "snapshot-captured",
          "checked-admitted",
          "proposal-built",
          "validated",
        ]);
      }

      const actual = await snapshotTree(caseRoot);
      if (incompleteRollback) {
        assertTransactionRollbackTree(actual, beforeTree, changes, {
          incompleteRollback: true,
        });
      } else if (rollbackConflict) {
        assertTransactionRollbackTree(actual, beforeTree, changes, {
          conflictPath: conflictPath!,
        });
      } else {
        assertTransactionRollbackTree(actual, beforeTree, changes);
      }
    }
  } finally {
    await rm(caseRoot, { recursive: true, force: true });
  }
}

async function repositoryLockCase(context: FuzzCaseContext): Promise<void> {
  const scenario: RepositoryLockScenario = {
    kind: "repository-lock",
    mode: context.caseIndex % 4,
    useAlias: context.caseIndex % 4 === 1 || context.random.bool(),
  };
  context.captureInput(scenario, (candidate) =>
    repositoryLockScenarioStillFails(candidate, context.sandboxRoot!),
  );
  await assertRepositoryLockScenario(scenario, context.sandboxRoot!);
}

/**
 * Each case is one random edit trace; a divergence from a full check replays from its tuple. The routine cases (the first four of a seed) are short so the
 * routine profile stays cheap next to the other boundaries; later extended cases run longer traces.
 */
async function incrementalParityCase(context: FuzzCaseContext): Promise<void> {
  await runIncrementalParityTrace(context.random, context.sandboxRoot!, {
    steps: context.caseIndex < 4 ? 12 : 40,
  });
}

type CaseRunner = (context: FuzzCaseContext) => void | Promise<void>;
const CASE_RUNNERS: Readonly<Record<FuzzBoundaryId, CaseRunner>> = {
  "syntax-multiline": syntaxMultilineCase,
  "schema-diagnostics": schemaDiagnosticsCase,
  "reference-graph": referenceGraphCase,
  "checked-reference-graph": checkedReferenceGraphCase,
  "cli-argv-path": cliArgvPathCase,
  "repository-lock": repositoryLockCase,
  "transaction-fault": transactionFaultCase,
  "coordinator-transaction-fault": (context) =>
    transactionFaultCase(context, true),
  "incremental-parity": incrementalParityCase,
};

function profileCaseCount(
  boundary: FuzzBoundaryDefinition,
  profile: "routine" | "extended",
) {
  return profile === "routine" ? boundary.routineCases : boundary.extendedCases;
}

async function withBoundarySandbox<T>(
  boundary: FuzzBoundaryId,
  action: (sandboxRoot: string) => Promise<T>,
): Promise<T> {
  const sandboxRoot = await mkdtemp(
    join(tmpdir(), `workflow-fuzz-${boundary}-`),
  );
  const previousStateHome = process.env.XDG_STATE_HOME;
  try {
    if (boundary === "cli-argv-path") {
      const root = join(sandboxRoot, "repo space Ω");
      await mkdir(root);
      await mkdir(join(root, RECORDS_DIR), { recursive: true });
    }
    if (
      boundary === "repository-lock" ||
      boundary === "coordinator-transaction-fault"
    ) {
      process.env.XDG_STATE_HOME = join(sandboxRoot, "state");
    }
    return await action(sandboxRoot);
  } finally {
    if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previousStateHome;
    await rm(sandboxRoot, { recursive: true, force: true });
  }
}

async function runCaseInSandbox(
  seed: number,
  boundary: FuzzBoundaryId,
  caseIndex: number,
  sandboxRoot: string,
): Promise<void> {
  const context = makeContext(seed, boundary, caseIndex, sandboxRoot);
  try {
    await CASE_RUNNERS[boundary](context);
  } catch (error) {
    throw await wrapCaseFailure(context, error);
  }
}

export interface FuzzProfileResult {
  readonly profile: "routine" | "extended";
  readonly seeds: number;
  readonly memoryCases: number;
  readonly temporaryCases: number;
  readonly totalCases: number;
}

/** Run the registered bounded suite. Each test case is derived only from its replay tuple. */
export async function runFuzzProfile(
  profile: "routine" | "extended",
): Promise<FuzzProfileResult> {
  let memoryCases = 0;
  let temporaryCases = 0;
  const seeds =
    profile === "routine"
      ? ROUTINE_SEEDS
      : Array.from({ length: 64 }, (_, index) => index + 1);
  for (const seed of seeds) {
    for (const boundary of FUZZ_BOUNDARIES) {
      const count = profileCaseCount(boundary, profile);
      await withBoundarySandbox(boundary.id, async (sandboxRoot) => {
        for (let caseIndex = 0; caseIndex < count; caseIndex += 1) {
          await runCaseInSandbox(seed, boundary.id, caseIndex, sandboxRoot);
          if (boundary.kind === "memory") memoryCases += 1;
          else temporaryCases += 1;
        }
      });
    }
  }
  return {
    profile,
    seeds: seeds.length,
    memoryCases,
    temporaryCases,
    totalCases: memoryCases + temporaryCases,
  };
}

export async function runFuzzCase(
  seed: number,
  boundary: FuzzBoundaryId,
  caseIndex: number,
): Promise<void> {
  await withBoundarySandbox(boundary, (sandboxRoot) =>
    runCaseInSandbox(seed, boundary, caseIndex, sandboxRoot),
  );
}

export async function runFuzzCaseSequence(
  seed: number,
  boundary: FuzzBoundaryId,
  caseIndexes: readonly number[],
): Promise<void> {
  await withBoundarySandbox(boundary, async (sandboxRoot) => {
    for (const caseIndex of caseIndexes) {
      await runCaseInSandbox(seed, boundary, caseIndex, sandboxRoot);
    }
  });
}

const usage =
  "Usage: nub run fuzz [--extended] | --seed=<n> --boundary=<id> --case=<n>\n" +
  `Boundaries: ${FUZZ_BOUNDARIES.map(({ id }) => id).join(", ")}\n`;

export async function runFuzzCommand(args: readonly string[]): Promise<number> {
  let command: FuzzCommand;
  try {
    command = parseFuzzArguments(args);
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n${usage}`,
    );
    return 2;
  }
  if (command.mode === "help") {
    process.stdout.write(usage);
    return 0;
  }
  try {
    if (command.mode === "case") {
      await runFuzzCase(command.seed, command.boundary, command.caseIndex);
      process.stdout.write(
        `Fuzz case passed: seed=${command.seed}, boundary=${command.boundary}, case=${command.caseIndex}.\n`,
      );
    } else {
      const result = await runFuzzProfile(command.profile);
      process.stdout.write(
        `${result.profile} fuzz profile passed: ${result.totalCases} cases (${result.memoryCases} memory, ${result.temporaryCases} temporary) across ${FUZZ_BOUNDARIES.length} implemented boundaries and ${result.seeds} seeds.\n`,
      );
    }
    return 0;
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 1;
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
) {
  runFuzzCommand(process.argv.slice(2))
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
