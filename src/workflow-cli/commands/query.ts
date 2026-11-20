import { resolve } from "node:path";

import { Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/unstable/cli";

import type {
  WorkflowApplicationService,
  WorkflowQueryRequest,
  WorkflowResult,
} from "../../workflow-application.js";
import {
  isNoteAddress,
  parseDocumentReference,
  renderDocumentHuman,
  renderDocumentListHuman,
} from "../../workflow-document-query.js";
import { builtinRecordKinds } from "../../workflow-link-targets.js";
import { parseRecordReference } from "../../workflow-document-query.js";
import {
  escapeTerminalControls,
  renderWorkflowQueryHuman,
} from "../../workflow-query-service.js";
import type { ReportedLink } from "../../workflow-wiki.js";
import {
  budgetFlags,
  budgetProblem,
  cutJson,
  cutRows,
  everyRow,
  type RowBudget,
} from "../../workflow-output-budget.js";
import { cmd, usage as usageLine } from "../program.js";
import {
  usageError,
  versionOrHelp,
  workflow,
  writeHelpResult,
  writeWorkflowResult,
} from "../context.js";
import type { CliExecutionState, WorkflowOptions } from "../context.js";

export const queryUsage =
  `${usageLine("<list|show|refs|next> ...")}\n` +
  `List: ${cmd("list <task|epic|spec> [filters]")}\n` +
  `Show: ${cmd("show <@task.Epic.T1|@epic.Epic|@phase.Epic.P1|@plan.ID[.O1]|@spec.ID[.R1]> [--tree|--why]")}\n` +
  `References: ${cmd("refs <ID|code:PATH|skill:NAME> [--links]")} | ${cmd("refs --dangling|--orphans")}\n` +
  `Next: ${cmd("next [--epic <id>]")}\n`;

export const queryListUsage = `${usageLine("list <task|epic|spec> [--text <text>] [--status <status>] [--epic <id>] [--phase <id>] [--assignee <name>] [--priority <low|medium|high|max>] [--label <label>] [--ready|--blocked] [--limit <N>|--all]")}\n`;
export const queryShowUsage = `${usageLine("show <@task.Epic.T1|@epic.Epic|@phase.Epic.P1|@plan.ID[.O1]|@spec.ID[.R1]> [--tree|--why] [--notes N|all] [--items] [--limit <N>|--all]")}\n`;
export const queryNextUsage = `${usageLine("next [--epic <id>]")}\n`;
export const queryReferencesUsage =
  `${usageLine("refs <@plan.ID[.O1]|@epic.ID|@task.EPIC.T1|@spec.ID[.R1]|code:PATH[#TEXT]|skill:NAME[#heading]> [--links] [--limit <N>|--all]")}\n` +
  `       ${cmd("refs --dangling | --orphans")} [--limit <N>|--all]\n`;

const taskPriorityValues = ["low", "medium", "high", "max"] as const;

function optionalStringFlag(
  name: string,
  description: string,
  metavar = name.toUpperCase(),
) {
  return Flag.string(name).pipe(
    Flag.withDescription(description),
    Flag.withMetavar(metavar),
    Flag.atMost(1),
    Flag.map((values) => Option.fromNullishOr(values[0])),
  );
}

function optionalPriorityFlag() {
  return Flag.choice("priority", taskPriorityValues).pipe(
    Flag.withDescription(
      "Filter tasks by priority (low, medium, high, or max).",
    ),
    Flag.withMetavar("PRIORITY"),
    Flag.atMost(1),
    Flag.map((values) => Option.fromNullishOr(values[0])),
  );
}

function switchFlag(name: string, description: string) {
  return Flag.boolean(name).pipe(
    Flag.withDescription(description),
    Flag.atMost(1),
    Flag.map((values) => values.length > 0),
  );
}

function queryRoot(
  options: WorkflowOptions,
  state: CliExecutionState,
): string | undefined {
  const root = Option.getOrUndefined(options.root);
  if (root === "") {
    state.exitCode = usageError(
      "--root requires a directory path.",
      queryUsage,
    );
    return undefined;
  }
  return resolve(root ?? process.cwd());
}

function renderDiagnostics(
  diagnostics: readonly {
    readonly filePath: string;
    readonly line: number;
    readonly code: string;
    readonly message: string;
  }[],
): string {
  return diagnostics.length
    ? `Repository check found ${diagnostics.length} ${diagnostics.length === 1 ? "diagnostic" : "diagnostics"}:\n${diagnostics
        .map(
          ({ filePath, line, code, message }) =>
            `${escapeTerminalControls(filePath)}:${line}: ${escapeTerminalControls(code)}: ${escapeTerminalControls(message)}`,
        )
        .join("\n")}\n`
    : "Repository is valid.\n";
}

function isQueryResult(result: WorkflowResult): result is Extract<
  WorkflowResult,
  {
    readonly op:
      | "query.list"
      | "query.show"
      | "query.next"
      | "query.references";
  }
> {
  return (
    result.op === "query.list" ||
    result.op === "query.show" ||
    result.op === "query.next" ||
    result.op === "query.references"
  );
}

/** The result data with the list a `list` or spec `refs` query returns cut to `--limit`, and its total. */
function cutResultJson(
  request: WorkflowQueryRequest,
  data: object,
  budget: RowBudget,
): object {
  const lists =
    request.op === "query.list"
      ? [
          [
            request.input.kind === "task"
              ? "tasks"
              : request.input.kind === "spec"
                ? "specs"
                : "epics",
            "total",
          ],
        ]
      : request.op === "query.references"
        ? [
            ["incoming", "incomingTotal"],
            ["outgoing", "outgoingTotal"],
          ]
        : [];
  const cut: Record<string, unknown> = { ...data };
  for (const [key, totalKey] of lists as [string, string][]) {
    const rows = cut[key];
    if (!Array.isArray(rows)) continue;
    const { rows: kept, total } = cutJson(rows, budget);
    cut[key] = kept;
    if (total !== undefined) cut[totalKey] = total;
  }
  return cut;
}

function runQuery(
  request: WorkflowQueryRequest,
  command: string,
  options: WorkflowOptions,
  state: CliExecutionState,
  service: WorkflowApplicationService,
  budget: RowBudget,
): Effect.Effect<void> {
  return Effect.tryPromise({
    try: async () => service.execute(request),
    catch: (error) => error,
  }).pipe(
    Effect.match({
      onFailure: (error) => {
        process.stderr.write(
          `${error instanceof Error ? error.message : String(error)}\n`,
        );
        state.exitCode = 1;
      },
      onSuccess: (result) => {
        if (!isQueryResult(result) || result.op !== request.op) {
          process.stderr.write(
            "Workflow query service returned a mismatched result.\n",
          );
          state.exitCode = 1;
          return;
        }
        if ("error" in result) {
          if (result.error.code === "QUERY_NOT_FOUND") {
            writeWorkflowResult(
              {
                ok: false,
                command,
                root: request.root,
                error: result.error.message,
              },
              { json: options.json, human: `${result.error.message}\n` },
            );
          } else {
            process.stderr.write(`${result.error.message}\n`);
          }
          state.exitCode = 1;
          return;
        }
        if (!result.ok) {
          writeWorkflowResult(
            {
              ok: false,
              command,
              root: request.root,
              diagnostics: result.data.diagnostics,
            },
            {
              json: options.json,
              human: renderDiagnostics(result.data.diagnostics),
            },
          );
          state.exitCode = 1;
          return;
        }
        writeWorkflowResult(
          {
            ok: true,
            command,
            root: request.root,
            ...cutResultJson(request, result.data, budget),
          },
          {
            json: options.json,
            human: renderWorkflowQueryHuman(request, result.data, budget),
          },
        );
        state.exitCode = 0;
      },
    }),
  );
}

type ShowSelector =
  | { readonly kind: "item" }
  | { readonly kind: "spec"; readonly id: string }
  | { readonly kind: "plan"; readonly id: string }
  | { readonly kind: "task"; readonly epicId: string; readonly id: string }
  | { readonly kind: "epic"; readonly id: string }
  | { readonly kind: "phase"; readonly epicId: string; readonly id: string }
  | { readonly kind: "document" };

function parseShowSelector(value: string): ShowSelector | undefined {
  const identifier = "([A-Za-z][A-Za-z0-9_-]*)";
  if (
    new RegExp(`^@(?:spec|plan)\\.${identifier}\\.${identifier}$`).test(value)
  )
    return { kind: "item" };
  const spec = new RegExp(`^@spec\\.${identifier}$`).exec(value);
  if (spec) return { kind: "spec", id: spec[1]! };
  const plan = new RegExp(`^@plan\\.${identifier}$`).exec(value);
  if (plan) return { kind: "plan", id: plan[1]! };
  const task = new RegExp(
    `^@task\\.${identifier}\\.(T\\d+(?:[A-Za-z]\\d*)*)$`,
  ).exec(value);
  if (task) return { kind: "task", epicId: task[1]!, id: task[2]! };
  const epic = new RegExp(`^@epic\\.${identifier}$`).exec(value);
  if (epic) return { kind: "epic", id: epic[1]! };
  const phase = new RegExp(
    `^@phase\\.${identifier}\\.(P\\d+(?:[A-Za-z]\\d*)*)$`,
  ).exec(value);
  if (phase) return { kind: "phase", epicId: phase[1]!, id: phase[2]! };
  if (parseDocumentReference(value) || isNoteAddress(value))
    return { kind: "document" };
  return undefined;
}

/** `wk list KIND` for a Markdown document kind, `defer` or `question`. */
function listDocuments(
  kind: string,
  input: {
    readonly text: Option.Option<string>;
    readonly status: Option.Option<string>;
    readonly since: Option.Option<string>;
    readonly open: boolean;
  },
  root: string,
  options: WorkflowOptions,
  state: CliExecutionState,
  service: WorkflowApplicationService,
  budget: RowBudget,
): Effect.Effect<void> {
  const itemList = kind === "defer" || kind === "question";
  const since = Option.getOrUndefined(input.since);
  const problem =
    since !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(since)
      ? "--since takes a date: YYYY-MM-DD."
      : itemList && Option.isSome(input.status)
        ? "--status filters documents; defer and question list items."
        : input.open && kind !== "question"
          ? "--open belongs with list question."
          : undefined;
  if (problem)
    return Effect.sync(() => {
      state.exitCode = usageError(problem, queryListUsage);
    });
  return Effect.tryPromise({
    try: async () =>
      service.execute({
        version: 1,
        op: "query.documents",
        root,
        input: {
          kind,
          ...(Option.isSome(input.status)
            ? { status: input.status.value }
            : {}),
          ...(since === undefined ? {} : { since }),
          ...(Option.isSome(input.text) ? { text: input.text.value } : {}),
          ...(input.open ? { open: true } : {}),
        },
      }),
    catch: (error) => error,
  }).pipe(
    Effect.match({
      onFailure: (error) => {
        process.stderr.write(
          `${error instanceof Error ? error.message : String(error)}\n`,
        );
        state.exitCode = 1;
      },
      onSuccess: (result) => {
        if (result.op !== "query.documents") {
          process.stderr.write(
            "Workflow query service returned a mismatched result.\n",
          );
          state.exitCode = 1;
          return;
        }
        if (!result.ok) {
          writeWorkflowResult(
            { ok: false, command: "list", root, error: result.error },
            { json: options.json, human: `${result.error.message}\n` },
          );
          state.exitCode = 1;
          return;
        }
        const records = cutJson(result.data.records ?? [], budget);
        const items = cutJson(result.data.items ?? [], budget);
        writeWorkflowResult(
          {
            ok: true,
            command: "list",
            root,
            ...result.data,
            ...(result.data.records === undefined
              ? {}
              : { records: records.rows }),
            ...(result.data.items === undefined ? {} : { items: items.rows }),
            ...(result.data.records === undefined || records.total === undefined
              ? {}
              : { total: records.total }),
            ...(result.data.items === undefined || items.total === undefined
              ? {}
              : { total: items.total }),
          },
          {
            json: options.json,
            human: renderDocumentListHuman(result.data, budget),
          },
        );
        state.exitCode = 0;
      },
    }),
  );
}

function listHandler(
  input: {
    readonly kind: Option.Option<string>;
    readonly text: Option.Option<string>;
    readonly status: Option.Option<string>;
    readonly since: Option.Option<string>;
    readonly open: boolean;
    readonly limit: Option.Option<number>;
    readonly all: boolean;
    readonly epic: Option.Option<string>;
    readonly phase: Option.Option<string>;
    readonly assignee: Option.Option<string>;
    readonly priority: Option.Option<(typeof taskPriorityValues)[number]>;
    readonly label: Option.Option<string>;
    readonly ready: boolean;
    readonly blocked: boolean;
  },
  options: WorkflowOptions,
  state: CliExecutionState,
  service: WorkflowApplicationService,
): Effect.Effect<void> {
  if (
    versionOrHelp(options, state, () => {
      state.exitCode = writeHelpResult(
        {
          ok: true,
          command: "list help",
          usage: queryListUsage.trimEnd(),
        },
        options,
        queryListUsage,
      );
    })
  ) {
    return Effect.void;
  }

  const budgetUsage = budgetProblem(input);
  if (budgetUsage !== undefined)
    return Effect.sync(() => {
      state.exitCode = usageError(budgetUsage, queryListUsage);
    });
  const kind = Option.getOrUndefined(input.kind);
  if (kind === undefined) {
    // The legacy JSON-help command tree retains optional positionals so its
    // application-owned help handler can run without the normal input value.
    return Effect.sync(() => {
      state.exitCode = usageError(queryListUsage.trimEnd(), queryUsage);
    });
  }
  if (kind !== "task" && kind !== "epic" && kind !== "spec") {
    if (
      input.ready ||
      input.blocked ||
      [
        input.epic,
        input.phase,
        input.assignee,
        input.priority,
        input.label,
      ].some(Option.isSome)
    )
      return Effect.sync(() => {
        state.exitCode = usageError(
          "A document listing takes --status, --since and --text; --open with question.",
          queryListUsage,
        );
      });
    const root = queryRoot(options, state);
    if (!root) return Effect.void;
    return listDocuments(kind, input, root, options, state, service, input);
  }
  if (Option.isSome(input.since) || input.open) {
    return Effect.sync(() => {
      state.exitCode = usageError(
        "--since and --open list Markdown documents, defer and question.",
        queryListUsage,
      );
    });
  }
  if (kind === "epic" && (input.ready || input.blocked)) {
    return Effect.sync(() => {
      state.exitCode = usageError(
        "--ready and --blocked require task listing.",
        queryListUsage,
      );
    });
  }
  if (
    kind === "spec" &&
    (input.ready ||
      input.blocked ||
      [
        input.text,
        input.status,
        input.epic,
        input.phase,
        input.assignee,
        input.priority,
        input.label,
      ].some(Option.isSome))
  ) {
    return Effect.sync(() => {
      state.exitCode = usageError(
        "Spec listing does not accept filters.",
        queryListUsage,
      );
    });
  }
  if (kind === "task" && input.ready && input.blocked) {
    return Effect.sync(() => {
      state.exitCode = usageError(
        "--ready and --blocked cannot be combined.",
        queryListUsage,
      );
    });
  }
  if (
    kind === "epic" &&
    [input.phase, input.assignee, input.priority, input.label].some((value) =>
      Option.isSome(value),
    )
  ) {
    return Effect.sync(() => {
      state.exitCode = usageError(
        "--phase, --assignee, --priority, and --label require task listing.",
        queryListUsage,
      );
    });
  }
  const root = queryRoot(options, state);
  if (!root) return Effect.void;

  const optionalInput = {
    ...(Option.isSome(input.text) ? { text: input.text.value } : {}),
    ...(Option.isSome(input.status) ? { status: input.status.value } : {}),
    ...(Option.isSome(input.epic) ? { epic: input.epic.value } : {}),
    ...(Option.isSome(input.phase) ? { phase: input.phase.value } : {}),
    ...(Option.isSome(input.assignee)
      ? { assignee: input.assignee.value }
      : {}),
    ...(Option.isSome(input.priority)
      ? { priority: input.priority.value }
      : {}),
    ...(Option.isSome(input.label) ? { label: input.label.value } : {}),
  };
  const request: WorkflowQueryRequest = {
    version: 1,
    op: "query.list",
    root,
    input: {
      kind,
      ...optionalInput,
      ready: input.ready,
      blocked: input.blocked,
    },
  };
  return runQuery(request, "list", options, state, service, input);
}

function showDocument(
  reference: string,
  items: boolean,
  root: string,
  options: WorkflowOptions,
  state: CliExecutionState,
  service: WorkflowApplicationService,
  budget: RowBudget,
): Effect.Effect<void> {
  return Effect.tryPromise({
    try: async () =>
      service.execute({
        version: 1,
        op: "query.document",
        root,
        input: { reference },
      }),
    catch: (error) => error,
  }).pipe(
    Effect.match({
      onFailure: (error) => {
        process.stderr.write(
          `${error instanceof Error ? error.message : String(error)}\n`,
        );
        state.exitCode = 1;
      },
      onSuccess: (result) => {
        if (result.op !== "query.document") {
          process.stderr.write(
            "Workflow query service returned a mismatched result.\n",
          );
          state.exitCode = 1;
          return;
        }
        if (!result.ok) {
          writeWorkflowResult(
            { ok: false, command: "show", root, error: result.error },
            { json: options.json, human: `${result.error.message}\n` },
          );
          state.exitCode = 1;
          return;
        }
        if (!options.json)
          for (const warning of result.data.warnings ?? [])
            process.stderr.write(`Warning: ${warning}\n`);
        const record = result.data.record;
        const cut = record ? cutJson(record.items, budget) : undefined;
        writeWorkflowResult(
          {
            ok: true,
            command: "show",
            root,
            ...result.data,
            ...(record && cut
              ? {
                  record: {
                    ...record,
                    items: cut.rows,
                    ...(cut.total === undefined ? {} : { total: cut.total }),
                  },
                }
              : {}),
          },
          {
            json: options.json,
            human: renderDocumentHuman(result.data, { items, budget }),
          },
        );
        state.exitCode = 0;
      },
    }),
  );
}

function showHandler(
  input: {
    readonly reference: Option.Option<string>;
    readonly tree: boolean;
    readonly why: boolean;
    readonly items: boolean;
    readonly notes: Option.Option<string>;
    readonly limit: Option.Option<number>;
    readonly all: boolean;
  },
  options: WorkflowOptions,
  state: CliExecutionState,
  service: WorkflowApplicationService,
): Effect.Effect<void> {
  if (
    versionOrHelp(options, state, () => {
      state.exitCode = writeHelpResult(
        {
          ok: true,
          command: "show help",
          usage: queryShowUsage.trimEnd(),
        },
        options,
        queryShowUsage,
      );
    })
  ) {
    return Effect.void;
  }

  const budgetUsage =
    budgetProblem(input) ??
    (!input.items && (Option.isSome(input.limit) || input.all)
      ? "--limit and --all cut the --items listing: use them with --items."
      : undefined);
  if (budgetUsage !== undefined)
    return Effect.sync(() => {
      state.exitCode = usageError(budgetUsage, queryShowUsage);
    });
  const reference = Option.getOrUndefined(input.reference);
  if (!reference) {
    // The legacy JSON-help command tree retains optional positionals so its
    // application-owned help handler can run without the normal input value.
    return Effect.sync(() => {
      state.exitCode = usageError(queryShowUsage.trimEnd(), queryUsage);
    });
  }
  if (input.tree && input.why) {
    return Effect.sync(() => {
      state.exitCode = usageError(
        "--tree and --why cannot be combined.",
        queryShowUsage,
      );
    });
  }
  const selector = parseShowSelector(reference);
  if (!selector) {
    return Effect.sync(() => {
      state.exitCode = usageError(
        `Invalid query reference: ${reference}`,
        queryShowUsage,
      );
    });
  }
  if (selector.kind === "document") {
    if (input.tree || input.why || Option.isSome(input.notes))
      return Effect.sync(() => {
        state.exitCode = usageError(
          "--tree, --why and --notes do not apply to a Markdown document.",
          queryShowUsage,
        );
      });
    const root = queryRoot(options, state);
    if (!root) return Effect.void;
    return showDocument(
      reference,
      input.items,
      root,
      options,
      state,
      service,
      input,
    );
  }
  if (input.items) {
    const recordReference = parseRecordReference(reference);
    if (!recordReference || recordReference.slug !== undefined)
      return Effect.sync(() => {
        state.exitCode = usageError(
          "--items takes a Markdown document or a Plan, Epic, phase, Task or Spec reference such as @proposal.rules or @plan.Road.",
          queryShowUsage,
        );
      });
    const itemsRoot = queryRoot(options, state);
    if (!itemsRoot) return Effect.void;
    return runQuery(
      {
        version: 1,
        op: "query.show",
        root: itemsRoot,
        input: { reference, items: true },
      },
      "show",
      options,
      state,
      service,
      input,
    );
  }
  if (input.why && selector.kind !== "task") {
    return Effect.sync(() => {
      state.exitCode = usageError(
        "--why requires a task reference.",
        queryShowUsage,
      );
    });
  }
  if (
    input.tree &&
    (selector.kind === "spec" ||
      selector.kind === "plan" ||
      selector.kind === "item")
  ) {
    return Effect.sync(() => {
      state.exitCode = usageError(
        "--tree requires a task, Epic, or phase reference.",
        queryShowUsage,
      );
    });
  }
  const notesFlag = Option.getOrUndefined(input.notes);
  const notes =
    notesFlag === undefined || notesFlag === "all"
      ? notesFlag
      : /^[1-9]\d*$/.test(notesFlag)
        ? Number(notesFlag)
        : null;
  if (notes === null)
    return Effect.sync(() => {
      state.exitCode = usageError(
        `--notes takes a positive count or all, not "${notesFlag}".`,
        queryShowUsage,
      );
    });
  const root = queryRoot(options, state);
  if (!root) return Effect.void;

  const request: WorkflowQueryRequest = {
    version: 1,
    op: "query.show",
    root,
    input: {
      reference,
      ...(input.tree ? { tree: true } : {}),
      ...(input.why ? { why: true } : {}),
      ...(notes === undefined ? {} : { notes }),
    },
  };
  return runQuery(request, "show", options, state, service, input);
}

function nextHandler(
  input: { readonly epic: Option.Option<string> },
  options: WorkflowOptions,
  state: CliExecutionState,
  service: WorkflowApplicationService,
): Effect.Effect<void> {
  if (
    versionOrHelp(options, state, () => {
      state.exitCode = writeHelpResult(
        {
          ok: true,
          command: "next help",
          usage: queryNextUsage.trimEnd(),
        },
        options,
        queryNextUsage,
      );
    })
  ) {
    return Effect.void;
  }
  const root = queryRoot(options, state);
  if (!root) return Effect.void;
  const epic = Option.getOrUndefined(input.epic);
  const request: WorkflowQueryRequest = {
    version: 1,
    op: "query.next",
    root,
    input: epic === undefined ? {} : { epic },
  };
  return runQuery(request, "next", options, state, service, everyRow);
}

function linkLine(link: ReportedLink): string {
  const spelled = link.written === link.target ? "" : ` (as ${link.written})`;
  return escapeTerminalControls(
    `${link.filePath}:${link.line} ${link.via} ${link.target}${spelled}`,
  );
}

function linkReferences(
  reference: string | undefined,
  mode: "links" | "dangling" | "orphans",
  root: string,
  options: WorkflowOptions,
  state: CliExecutionState,
  service: WorkflowApplicationService,
  budget: RowBudget,
): Effect.Effect<void> {
  return Effect.tryPromise({
    try: () =>
      service.execute({
        version: 1,
        op: "query.links",
        root,
        input: reference === undefined ? { mode } : { mode, target: reference },
      }),
    catch: (error) => error,
  }).pipe(
    Effect.match({
      onFailure: (error) => {
        process.stderr.write(
          `${error instanceof Error ? error.message : String(error)}\n`,
        );
        state.exitCode = 1;
      },
      onSuccess: (result) => {
        if (!result.ok) {
          writeWorkflowResult(
            { ok: false, command: "refs", root, error: result.error.message },
            { json: options.json, human: "" },
          );
          if (!options.json) process.stderr.write(`${result.error.message}\n`);
          state.exitCode = 1;
          return;
        }
        const report = result.data;
        if (!options.json)
          for (const diagnostic of report.configDiagnostics)
            process.stderr.write(
              `${escapeTerminalControls(`${diagnostic.filePath}:${diagnostic.line}: ${diagnostic.code}: ${diagnostic.message}`)}\n`,
            );
        if (mode === "orphans") {
          const orphans = report.orphans ?? [];
          const cutOrphans = cutJson(orphans, budget);
          writeWorkflowResult(
            {
              ok: true,
              command: "refs",
              root,
              valid: report.valid,
              configDiagnostics: report.configDiagnostics,
              orphans: cutOrphans.rows,
              ...(cutOrphans.total === undefined
                ? {}
                : { total: cutOrphans.total }),
            },
            {
              json: options.json,
              human: orphans.length
                ? `${orphans.length} ${orphans.length === 1 ? "object" : "objects"} with no links:\n${cutRows(
                    orphans.map(({ id, filePath, line }) =>
                      escapeTerminalControls(`${filePath}:${line} ${id}`),
                    ),
                    budget,
                  ).join("\n")}\n`
                : "Every object has a link.\n",
            },
          );
          state.exitCode = 0;
          return;
        }
        const links = report.links ?? [];
        const cutLinks = cutJson(links, budget);
        const linkRows = () => cutRows(links.map(linkLine), budget).join("\n");
        writeWorkflowResult(
          {
            ok: mode === "links" || links.length === 0,
            command: "refs",
            root,
            valid: report.valid,
            configDiagnostics: report.configDiagnostics,
            ...(reference === undefined ? {} : { reference }),
            links: cutLinks.rows,
            ...(cutLinks.total === undefined ? {} : { total: cutLinks.total }),
          },
          {
            json: options.json,
            human:
              mode === "dangling"
                ? links.length
                  ? `${links.length} dangling ${links.length === 1 ? "link" : "links"}:\n${linkRows()}\n`
                  : "No dangling links.\n"
                : links.length
                  ? `${escapeTerminalControls(reference!)} is linked from:\n${linkRows()}\n`
                  : `Nothing links to ${escapeTerminalControls(reference!)}.\n`,
          },
        );
        state.exitCode = mode === "dangling" && links.length > 0 ? 1 : 0;
      },
    }),
  );
}

function referencesHandler(
  input: {
    readonly reference: Option.Option<string>;
    readonly links: boolean;
    readonly dangling: boolean;
    readonly orphans: boolean;
    readonly limit: Option.Option<number>;
    readonly all: boolean;
  },
  options: WorkflowOptions,
  state: CliExecutionState,
  service: WorkflowApplicationService,
): Effect.Effect<void> {
  if (
    versionOrHelp(options, state, () => {
      state.exitCode = writeHelpResult(
        {
          ok: true,
          command: "refs help",
          usage: queryReferencesUsage.trimEnd(),
        },
        options,
        queryReferencesUsage,
      );
    })
  )
    return Effect.void;
  const budgetUsage = budgetProblem(input);
  if (budgetUsage !== undefined)
    return Effect.sync(() => {
      state.exitCode = usageError(budgetUsage, queryReferencesUsage);
    });
  const reference = Option.getOrUndefined(input.reference);
  const reports = [input.dangling, input.orphans, input.links].filter(Boolean);
  if (
    (input.dangling || input.orphans) &&
    (reference !== undefined || reports.length > 1)
  ) {
    return Effect.sync(() => {
      state.exitCode = usageError(
        "--dangling and --orphans take no reference and cannot be combined.",
        queryReferencesUsage,
      );
    });
  }
  if (!input.dangling && !input.orphans && !reference) {
    return Effect.sync(() => {
      state.exitCode = usageError(
        "References need an id, code:PATH or skill:NAME.",
        queryReferencesUsage,
      );
    });
  }
  const root = queryRoot(options, state);
  if (!root) return Effect.void;
  if (
    reference === undefined ||
    input.dangling ||
    input.orphans ||
    input.links ||
    parseShowSelector(reference)?.kind !== "spec"
  )
    return linkReferences(
      reference,
      input.dangling ? "dangling" : input.orphans ? "orphans" : "links",
      root,
      options,
      state,
      service,
      input,
    );
  return runQuery(
    { version: 1, op: "query.references", root, input: { reference } },
    "refs",
    options,
    state,
    service,
    input,
  );
}

export function makeQueryCommands(
  state: CliExecutionState,
  service: WorkflowApplicationService,
  jsonHelp = false,
) {
  const listKindArgument = Argument.string("kind").pipe(
    Argument.mapTryCatch(
      (kind) => {
        if (
          (builtinRecordKinds.has(kind) &&
            !["task", "epic", "spec"].includes(kind)) ||
          !/^[A-Za-z][A-Za-z0-9-]*$/.test(kind)
        )
          throw new Error(
            "task, epic, spec, a document kind, defer or question",
          );
        return kind;
      },
      (error) => (error instanceof Error ? error.message : String(error)),
    ),
    Argument.withMetavar("KIND"),
    Argument.withDescription(
      "Choose tasks, Epics, or Specs to list (Specs do not accept filters), a Markdown document kind, defer or question.",
    ),
  );
  const showReferenceArgument = Argument.string("reference").pipe(
    Argument.withMetavar("REFERENCE"),
    Argument.withDescription(
      "Canonical @task, @epic, @phase, @plan, or @spec reference to show.",
    ),
  );
  const list = Command.make(
    "list",
    {
      kind: jsonHelp
        ? Argument.optional(listKindArgument)
        : listKindArgument.pipe(Argument.map((kind) => Option.some(kind))),
      text: optionalStringFlag("text", "Search IDs, titles, and descriptions."),
      status: optionalStringFlag("status", "Match status exactly."),
      epic: optionalStringFlag("epic", "Limit results to this Epic ID."),
      phase: optionalStringFlag("phase", "Limit tasks to this phase ID."),
      assignee: optionalStringFlag("assignee", "Match the assigned person."),
      priority: optionalPriorityFlag(),
      label: optionalStringFlag("label", "Match this task label."),
      since: optionalStringFlag(
        "since",
        "For documents and items: dated on or after YYYY-MM-DD.",
      ),
      open: switchFlag("open", "With list question: only open questions."),
      ready: switchFlag("ready", "Show only ready tasks."),
      blocked: switchFlag("blocked", "Show only blocked tasks."),
      ...budgetFlags,
    },
    (input) =>
      Effect.gen(function* () {
        const options = yield* workflow;
        yield* listHandler(input, options, state, service);
      }),
  ).pipe(
    Command.withShortDescription(
      "List workflow artifacts with optional filters.",
    ),
    Command.withDescription(
      "List workflow artifacts with optional filters.\n" +
        "  Each task line is @task.EPIC.T1 [status priority] title (phase);\n" +
        "  --blocked adds its unresolved blockers. Ends with the total. An unknown\n" +
        "  --epic or --status value is an error, not an empty list.",
    ),
    Command.withExamples([
      {
        command: cmd("list task --ready"),
        description: "List ready tasks.",
      },
      {
        command: cmd("list task --priority high"),
        description: "List high priority tasks.",
      },
      {
        command: cmd("list epic --status active"),
        description: "List active Epics.",
      },
    ]),
  );

  const show = Command.make(
    "show",
    {
      reference: jsonHelp
        ? Argument.optional(showReferenceArgument)
        : showReferenceArgument.pipe(
            Argument.map((reference) => Option.some(reference)),
          ),
      tree: switchFlag("tree", "Show the task relationship tree."),
      why: switchFlag("why", "Explain why a task is or is not ready."),
      items: switchFlag(
        "items",
        "For a Markdown document: one row per tagged item.",
      ),
      notes: Flag.string("notes").pipe(
        Flag.withMetavar("N|all"),
        Flag.withDescription(
          "How many of an Epic's latest notes to print (default 3), or all.",
        ),
        Flag.atMost(1),
        Flag.map((values) => Option.fromNullishOr(values[0])),
      ),
      ...budgetFlags,
    },
    (input) =>
      Effect.gen(function* () {
        const options = yield* workflow;
        yield* showHandler(input, options, state, service);
      }),
  ).pipe(
    Command.withShortDescription(
      "Show a workflow artifact or task relationship tree.",
    ),
    Command.withDescription(
      "Show a workflow artifact or task relationship tree.\n" +
        "  A Task: its line, file, set fields (assignee, labels, ...),\n" +
        "  description, acceptance and comments. An Epic: description, loop\n" +
        "  (skill, run, instructions, cadence, stops) and its last notes. A Plan:\n" +
        "  goal and each section's objects. A phase: card, comments and Tasks.\n" +
        "  A Markdown document (@kind.name): status steps and backlinks; --items\n" +
        "  lists its tagged items. @kind.name#slug is one item.",
    ),
    Command.withExamples([
      {
        command: cmd("show @task.Example.T1"),
        description: "Show one task.",
      },
      {
        command: cmd("show @task.Example.T1 --why"),
        description: "Explain task readiness.",
      },
    ]),
  );

  const next = Command.make(
    "next",
    {
      epic: optionalStringFlag(
        "epic",
        "Limit the ready task search to this Epic ID.",
      ),
    },
    (input) =>
      Effect.gen(function* () {
        const options = yield* workflow;
        yield* nextHandler(input, options, state, service);
      }),
  ).pipe(
    Command.withShortDescription(
      "Show the next ready task by priority and task key.",
    ),
    Command.withDescription(
      "Show the next ready task by priority and task key.\n" +
        "  An in-progress Task is shown first. With nothing ready it says why:\n" +
        "  the task count by status, how many are blocked, and Epics not active\n" +
        "  (a draft Epic's Tasks are never ready). Unknown --epic is an error.",
    ),
    Command.withExamples([
      {
        command: cmd("next"),
        description: "Find the next ready task.",
      },
      {
        command: cmd("next --epic Example"),
        description: "Find the next ready task in one Epic.",
      },
    ]),
  );

  const referencesReferenceArgument = Argument.string("reference").pipe(
    Argument.withMetavar("REFERENCE"),
    Argument.withDescription(
      "An id (@plan.ID.O1, @epic.ID, @task.EPIC.T1, @spec.ID.R1), code:PATH[#TEXT] or skill:NAME[#heading]. A whole @spec.ID shows its typed relationships unless --links is given.",
    ),
  );
  const references = Command.make(
    "refs",
    {
      reference: Argument.optional(referencesReferenceArgument),
      links: switchFlag(
        "links",
        "List every link to the target, prose included, even for a whole Spec.",
      ),
      dangling: switchFlag(
        "dangling",
        "List links that resolve to nothing; exit 1 when there are any.",
      ),
      orphans: switchFlag("orphans", "List objects that nothing links to."),
      ...budgetFlags,
    },
    (input) =>
      Effect.gen(function* () {
        const options = yield* workflow;
        yield* referencesHandler(input, options, state, service);
      }),
  ).pipe(
    Command.withShortDescription(
      "Show what links to an object, file or skill; or list dangling links or orphans.",
    ),
    Command.withDescription(
      "Show what links to an object, file or skill; or list dangling links or orphans.\n" +
        "  Each link once, as file:line where it is written (the physical line),\n" +
        "  sorted by file then line. A phase (@phase.EPIC.P1) or an Epic also\n" +
        "  collects links to its Tasks.",
    ),
  );

  return [list, show, references, next] as const;
}
