import { resolve } from "node:path";

import { Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/unstable/cli";

import { isIsoDate } from "../../record-tags.js";
import {
  budgetFlags,
  budgetProblem,
  cutJson,
  cutRows,
  type RowBudget,
} from "../../workflow-output-budget.js";
import {
  hiddenDecisions,
  narrowAgenda,
  type AgendaKinds,
} from "../../workflow-agenda.js";
import type { WorkflowApplicationService } from "../../workflow-application.js";
import { escapeTerminalControls } from "../../workflow-query-service.js";
import type { WorkflowStatus } from "../../workflow-wiki.js";
import {
  agendaUsage,
  usageError,
  versionOrHelp,
  workflow,
  writeHelpResult,
  writeWorkflowResult,
} from "../context.js";
import type { CliExecutionState, WorkflowOptions } from "../context.js";
import { cmd } from "../program.js";
import { localDate } from "../../local-date.js";

type Agenda = NonNullable<WorkflowStatus["agenda"]>;

/** Days an agent decision stays on the agenda unless `--since` says otherwise. */
const DEFAULT_WINDOW_DAYS = 7;

function defaultSince(now: Date): string {
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  day.setDate(day.getDate() - DEFAULT_WINDOW_DAYS);
  return localDate(day);
}

const counts = (record: Agenda["records"][number]): string =>
  [
    ...(record.open.length > 0 ? [`${record.open.length} open`] : []),
    ...(record.proposed ? ["proposed"] : []),
    ...(record.decisions.length > 0
      ? [`${record.decisions.length} decided`]
      : []),
  ].join(", ");

function detailLines(
  record: Agenda["records"][number],
  whole: boolean,
): string[] {
  // A note or comment is `FILE@TIMESTAMP`; where the record has an id, that id is the address `wk show` takes.
  const shown = (address: string): string =>
    record.address.startsWith("@") && /^[^@#]+@\d/.test(address)
      ? record.address
      : address;
  // With --full, the item's whole text under its line, unless the line already is all of it.
  const rest = (item: { text: string; description: string }): string[] => {
    const text = item.text.replace(/\s+/g, " ").trim();
    return whole && text !== item.description ? [`    ${text}`] : [];
  };
  const lines = [
    `${record.address}${(record.description ?? record.title) === undefined ? "" : `  ${record.description ?? record.title}`}`,
  ];
  if (record.proposed)
    lines.push(`  proposed ${record.proposed.date}  (${record.filePath})`);
  for (const item of record.open)
    lines.push(
      `  open  ${item.description}${item.recommendation === undefined ? "" : `  recommend ${item.recommendation}`}  ${shown(item.address)}`,
      ...rest(item),
    );
  for (const decision of record.decisions)
    lines.push(
      `  decided ${decision.judge} ${decision.date}  ${decision.description}  ${shown(decision.address)}`,
      ...rest(decision),
    );
  return lines;
}

/**
 * The agenda as text: a totals line, then one line per record (`ADDRESS  TITLE  COUNTS`) or, with `detail`,
 * each record's items; rows past the budget are left out with a line saying so, and a summary says where
 * the items are.
 */
function agendaHuman(
  agenda: Agenda,
  budget: RowBudget,
  mode: { readonly detail: boolean; readonly whole: boolean },
  scope: string,
  hidden: number,
  rerun: string,
): string {
  const pointer =
    hidden > 0
      ? `${hidden} agent decisions since ${agenda.since}: ${rerun}`
      : undefined;
  if (agenda.records.length === 0)
    return `${escapeTerminalControls(`Nothing needs a judge${scope}${pointer === undefined ? ` (agent decisions since ${agenda.since}).` : `. ${pointer}`}`)}\n`;
  const open = agenda.records.reduce((sum, { open }) => sum + open.length, 0);
  const proposed = agenda.records.filter(({ proposed }) => proposed).length;
  const decisions = agenda.records.reduce(
    (sum, { decisions }) => sum + decisions.length,
    0,
  );
  const rows = agenda.records.map((record) =>
    (mode.detail
      ? detailLines(record, mode.whole)
      : [
          `${record.address}${(record.description ?? record.title) === undefined ? "" : `  ${record.description ?? record.title}`}  ${counts(record)}`,
        ]
    )
      .map(escapeTerminalControls)
      .join("\n"),
  );
  const totals =
    hidden > 0 || decisions === 0
      ? `${open} open, ${proposed} proposed${pointer === undefined ? "" : `. ${pointer}`}`
      : `${open} open, ${proposed} proposed, ${decisions} agent decisions since ${agenda.since}`;
  const lines = [
    `Needs a judge${scope}: ${totals}`,
    ...cutRows(rows, budget),
    ...(!mode.detail
      ? ["Items: wk agenda @ID for one record, or --full for every record."]
      : mode.whole
        ? []
        : [
            "Each item is its lead sentence (120 characters at most): --full, or wk show ADDRESS, reads all.",
          ]),
  ];
  return `${lines.join("\n")}\n`;
}

/** The filters in force as ` (--open, under REF)`, or nothing: the totals line says what it counted. */
function scopeOf(kinds: AgendaKinds, ref: string | undefined): string {
  const parts = [
    ...(kinds.open ? ["--open"] : []),
    ...(kinds.proposed ? ["--proposed"] : []),
    ...(kinds.decisions ? ["--decisions"] : []),
    ...(ref === undefined ? [] : [`under ${ref}`]),
  ];
  return parts.length === 0 ? "" : ` (${parts.join(", ")})`;
}

function agendaHandler(
  input: {
    readonly since: Option.Option<string>;
    readonly ref: Option.Option<string>;
    readonly full: boolean;
    readonly limit: Option.Option<number>;
    readonly all: boolean;
  } & AgendaKinds,
  options: WorkflowOptions,
  state: CliExecutionState,
  service: WorkflowApplicationService,
  now: () => Date,
): Effect.Effect<void> {
  if (
    versionOrHelp(options, state, () => {
      state.exitCode = writeHelpResult(
        {
          ok: true,
          command: "agenda help",
          usage: agendaUsage.slice("Usage: ".length),
        },
        options,
        `${agendaUsage}\n`,
      );
    })
  )
    return Effect.void;
  const rootFlag = Option.getOrUndefined(options.root);
  if (rootFlag === "")
    return Effect.sync(() => {
      state.exitCode = usageError("--root requires a directory path.");
    });
  const sinceFlag = Option.getOrUndefined(input.since);
  if (sinceFlag !== undefined && !isIsoDate(sinceFlag))
    return Effect.sync(() => {
      state.exitCode = usageError(
        "--since takes a date: YYYY-MM-DD.",
        agendaUsage,
      );
    });
  const problem = budgetProblem(input);
  if (problem !== undefined)
    return Effect.sync(() => {
      state.exitCode = usageError(problem, agendaUsage);
    });
  const since = sinceFlag ?? defaultSince(now());
  const ref = Option.getOrUndefined(input.ref);
  const root = resolve(rootFlag ?? process.cwd());
  return Effect.tryPromise({
    try: () =>
      service.execute({
        version: 1,
        op: "query.status",
        root,
        input: { agenda: { since } },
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
            { ok: false, command: "agenda", root, error: result.error.message },
            { json: options.json, human: "" },
          );
          if (!options.json) process.stderr.write(`${result.error.message}\n`);
          state.exitCode = 1;
          return;
        }
        const whole = result.data.agenda ?? { since, records: [] };
        const agenda = narrowAgenda(whole, input, ref);
        const hidden = hiddenDecisions(whole, input, ref);
        const cut = cutJson(agenda.records, input);
        writeWorkflowResult(
          {
            ok: true,
            command: "agenda",
            root,
            valid: result.data.valid,
            configDiagnostics: result.data.configDiagnostics,
            since: agenda.since,
            records: cut.rows,
            ...(cut.total === undefined ? {} : { total: cut.total }),
            ...(hidden === 0 ? {} : { hiddenDecisions: hidden }),
          },
          {
            json: options.json,
            human: agendaHuman(
              agenda,
              input,
              {
                detail: input.full || input.decisions || ref !== undefined,
                whole: input.full,
              },
              scopeOf(input, ref),
              hidden,
              `wk agenda --decisions${sinceFlag === undefined ? "" : ` --since ${since}`}${ref === undefined ? "" : ` ${ref}`}`,
            ),
          },
        );
        state.exitCode = 0;
      },
    }),
  );
}

/** `wk agenda`: what needs a judge, grouped by record; derived, never stored. */
export function makeAgendaCommand(
  state: CliExecutionState,
  service: WorkflowApplicationService,
  now?: () => Date,
) {
  const kind = (name: string, description: string) =>
    Flag.boolean(name).pipe(
      Flag.withDescription(description),
      Flag.atMost(1),
      Flag.map((values) => values.length > 0),
    );
  const flags = {
    ref: Argument.optional(
      Argument.string("ref").pipe(
        Argument.withMetavar("@ID|PATH"),
        Argument.withDescription(
          "One record (@proposal.name), a kind (@proposal) or a path prefix; shows its items.",
        ),
      ),
    ),
    open: kind("open", "Only [open] items."),
    proposed: kind("proposed", "Only records whose status is proposed."),
    decisions: kind("decisions", "Only agent decisions."),
    full: kind("full", "Show every record's items, not one line each."),
    ...budgetFlags,
    since: Flag.string("since").pipe(
      Flag.withDescription(
        "Agent decisions dated on or after YYYY-MM-DD (default 7 days ago).",
      ),
      Flag.withMetavar("DATE"),
      Flag.atMost(1),
      Flag.map((values) => Option.fromNullishOr(values[0])),
    ),
  };
  return Command.make("agenda", flags, (input) =>
    Effect.gen(function* () {
      const options = yield* workflow;
      yield* agendaHandler(
        input,
        options,
        state,
        service,
        now ?? (() => new Date()),
      );
    }),
  ).pipe(
    Command.withShortDescription("Show what needs a judge, grouped by record."),
    Command.withDescription(
      "Show what needs a judge, grouped by record.\n" +
        "  One line per record: its title and its counts of [open] items and\n" +
        "  proposed status. Agent decisions ([decided: agent ROLE DATE]) show\n" +
        "  only with --decisions, dated on or after --since; the totals line\n" +
        "  counts the ones left out. A record or --full shows each item with\n" +
        "  its recommendation, as its lead sentence (--full adds the whole text).\n" +
        "  --open, --proposed and --decisions keep those\n" +
        "  kinds only. Text stops at 50 records (--limit N, --all); JSON is\n" +
        "  complete unless --limit N is given.\n" +
        "  Read-only and derived; nothing is stored.",
    ),
    Command.withExamples([
      {
        command: cmd("agenda"),
        description: "What needs a judge: the last 7 days of agent decisions.",
      },
      {
        command: cmd("agenda @proposal.rules"),
        description: "The items of one record.",
      },
      {
        command: cmd("agenda --open --full --limit 10"),
        description: "The first 10 records with open items, each item shown.",
      },
      {
        command: cmd("agenda --since 2026-11-01 --json"),
        description: "A wider window, as JSON.",
      },
    ]),
  );
}
