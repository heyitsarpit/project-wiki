import { resolve } from "node:path";

import { Effect, Option } from "effect";
import { Command, Flag } from "effect/unstable/cli";

import { isIsoDate } from "../../record-tags.js";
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

type Agenda = NonNullable<WorkflowStatus["agenda"]>;

/** Days an agent decision stays on the agenda unless `--since` says otherwise. */
const DEFAULT_WINDOW_DAYS = 7;

function defaultSince(now: Date): string {
  const day = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  day.setUTCDate(day.getUTCDate() - DEFAULT_WINDOW_DAYS);
  return day.toISOString().slice(0, 10);
}

function agendaHuman(agenda: Agenda): string {
  if (agenda.records.length === 0)
    return `Nothing needs a judge (agent decisions since ${agenda.since}).\n`;
  const open = agenda.records.reduce((sum, { open }) => sum + open.length, 0);
  const proposed = agenda.records.filter(({ proposed }) => proposed).length;
  const decisions = agenda.records.reduce(
    (sum, { decisions }) => sum + decisions.length,
    0,
  );
  const lines = [
    `Needs a judge: ${open} open, ${proposed} proposed, ${decisions} agent decisions since ${agenda.since}`,
  ];
  for (const record of agenda.records) {
    lines.push(
      `${record.address}${record.title === undefined ? "" : `  ${record.title}`}`,
    );
    if (record.proposed)
      lines.push(`  proposed ${record.proposed.date}  (${record.filePath})`);
    for (const item of record.open)
      lines.push(
        `  open ${item.address}${item.recommendation === undefined ? "" : `  recommend ${item.recommendation}`}  ${item.text}`,
      );
    for (const decision of record.decisions)
      lines.push(
        `  decided ${decision.judge} ${decision.date}  ${decision.address}  ${decision.text}`,
      );
  }
  return `${lines.map(escapeTerminalControls).join("\n")}\n`;
}

function agendaHandler(
  input: { readonly since: Option.Option<string> },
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
  const since = sinceFlag ?? defaultSince(now());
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
        const agenda = result.data.agenda ?? { since, records: [] };
        writeWorkflowResult(
          {
            ok: true,
            command: "agenda",
            root,
            valid: result.data.valid,
            configDiagnostics: result.data.configDiagnostics,
            since: agenda.since,
            records: agenda.records,
          },
          { json: options.json, human: agendaHuman(agenda) },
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
  const flags = {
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
        "  Lists every [open] item with its recommendation, every Markdown\n" +
        "  record whose status is proposed, and the agent decisions\n" +
        "  ([decided: agent ROLE DATE]) dated on or after --since.\n" +
        "  Read-only and derived; nothing is stored.",
    ),
    Command.withExamples([
      {
        command: cmd("agenda"),
        description: "What needs a judge: the last 7 days of agent decisions.",
      },
      {
        command: cmd("agenda --since 2026-11-01 --json"),
        description: "A wider window, as JSON.",
      },
    ]),
  );
}
