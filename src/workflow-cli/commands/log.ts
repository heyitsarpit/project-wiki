import { readFile, writeFile } from "node:fs/promises";
import { basename, dirname, extname, relative, resolve, sep } from "node:path";

import { Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/unstable/cli";

import { checkRepositoryWithDiscovery } from "../../checked-repository.js";
import { executeRepositoryMutation } from "../../repository-mutation.js";
import { epicLogFile } from "../../workflow-epic-log.js";
import { proposeEpicLogAppend } from "../../workflow-plan-epic-edit.js";
import { proseLinksIn } from "../../workflow-links.js";
import { scanNoteTags } from "../../markdown-records.js";
import {
  decisionHomes,
  documentItems,
  duplicateDecisionMessage,
  itemTitle,
  restatedHome,
} from "../../workflow-documents.js";
import type { RepositoryDiscovery } from "../../repository-discovery.js";
import {
  convertEpicLogTask,
  convertMarkdownLog,
  logNameOfPath,
} from "../../workflow-log-file.js";
import {
  usageError,
  versionOrHelp,
  workflow,
  writeHelpResult,
  writeWorkflowResult,
} from "../context.js";
import type { CliExecutionState, WorkflowOptions } from "../context.js";
import { cmd, usage } from "../program.js";
import { escapeTerminalControls } from "../../workflow-query-service.js";

const addUsage = usage(
  "log add <log> (--text <text> | --decision <@kind.name#slug>) [--json] [--root <dir>]",
);
const showUsage = usage(
  "log show <log> [--last N] [--link @ID] [--json] [--root <dir>]",
);
const migrateUsage = usage(
  "log migrate <file.task|file.md> [--name <log>] [--dry-run] [--json] [--root <dir>]",
);

function rootOf(
  options: WorkflowOptions,
  state: CliExecutionState,
): string | undefined {
  const flag = Option.getOrUndefined(options.root);
  if (flag === "") {
    state.exitCode = usageError("--root requires a directory path.");
    return undefined;
  }
  return resolve(flag ?? process.cwd());
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function fail(state: CliExecutionState, text: string): void {
  process.stderr.write(`${text}\n`);
  state.exitCode = 1;
}

function noteTime(now: () => Date): string {
  return `${now().toISOString().slice(0, 19)}Z`;
}

const itemAddress = /^@[A-Za-z][A-Za-z0-9-]*\.[A-Za-z][A-Za-z0-9-]*#\S+$/;

/** A note is at most 116 characters a line; a pointer is one line. */
const POINTER_WIDTH = 116;

/**
 * The pointer note for a decision's home: `Decided (judge, date): @kind.name#slug, title`, read from the
 * item's own tag so the decision is written once.
 */
function decisionPointer(
  discovery: RepositoryDiscovery,
  address: string,
): string {
  if (!itemAddress.test(address))
    throw new Error(`${address} is not an item link: write @kind.name#slug.`);
  const item = documentItems(discovery).find((entry) => entry.address === address);
  if (!item) throw new Error(`No Markdown item ${address}.`);
  if (
    (item.verb !== "decided" && item.verb !== "accepted") ||
    item.judge === undefined
  )
    throw new Error(
      `${address} carries no decided or accepted tag (it is ${item.verb}); record the decision there first.`,
    );
  const lead = `${item.verb === "decided" ? "Decided" : "Accepted"} (${item.judge}, ${item.date}): ${address}, `;
  const title = itemTitle(item);
  const room = Math.max(1, POINTER_WIDTH - lead.length);
  return `${lead}${title.length > room ? `${title.slice(0, room - 1)}…` : title}`;
}

/** The refusal for a note that restates a decision already tagged in a Markdown item, if it does. */
function restatement(
  discovery: RepositoryDiscovery,
  text: string,
): string | undefined {
  const verb = scanNoteTags(text).tag?.tag.verb;
  if (verb === undefined) return undefined;
  const homes = decisionHomes(discovery);
  const target = restatedHome(verb, text, homes);
  return target === undefined
    ? undefined
    : `DUPLICATE_DECISION: ${duplicateDecisionMessage(verb, target, homes)}`;
}

function addHandler(
  input: {
    readonly log: string;
    readonly text: Option.Option<string>;
    readonly decision: Option.Option<string>;
  },
  options: WorkflowOptions,
  state: CliExecutionState,
  now: () => Date,
): Effect.Effect<void> {
  if (
    versionOrHelp(options, state, () => {
      state.exitCode = writeHelpResult(
        { ok: true, command: "log add help", usage: addUsage.slice(7) },
        options,
        `${addUsage}\n`,
      );
    })
  )
    return Effect.void;
  const written = Option.getOrUndefined(input.text);
  const decision = Option.getOrUndefined(input.decision);
  if (written !== undefined && decision !== undefined)
    return Effect.sync(() => {
      state.exitCode = usageError(
        "--text and --decision are alternatives: a pointer note is generated.",
        addUsage,
      );
    });
  if (decision === undefined && (written === undefined || written.trim() === ""))
    return Effect.sync(() => {
      state.exitCode = usageError("log add needs --text or --decision.", addUsage);
    });
  const root = rootOf(options, state);
  if (!root) return Effect.void;
  return Effect.tryPromise({
    try: () =>
      executeRepositoryMutation<{ path: string; timestamp: string }>(
        root,
        async (context) => {
          const log = epicLogFile(context.checkedSnapshot.discovery, input.log);
          if (!log) throw new Error(`No log named ${input.log}.`);
          const source = context.sourceSnapshot.contents.get(log.path);
          const timestamp = noteTime(now);
          const discovery = context.checkedSnapshot.discovery;
          const text =
            decision === undefined
              ? written!
              : decisionPointer(discovery, decision);
          const restated = restatement(discovery, text);
          if (restated !== undefined) throw new Error(restated);
          const proposal = proposeEpicLogAppend(source, log.path, input.log, {
            timestamp,
            text,
          });
          if (!proposal.accepted)
            throw new Error(
              proposal.diagnostics.map((d) => d.message).join(" "),
            );
          return {
            changes: proposal.changes,
            validate: async () => undefined,
            postcondition: async () => ({ path: log.path, timestamp }),
          };
        },
      ),
    catch: (error) => error,
  }).pipe(
    Effect.match({
      onFailure: (error) => fail(state, message(error)),
      onSuccess: ({ path, timestamp }) => {
        writeWorkflowResult(
          {
            ok: true,
            command: "log add",
            root,
            log: input.log,
            path,
            timestamp,
          },
          { json: options.json, human: `Added ${timestamp} to ${path}.\n` },
        );
        state.exitCode = 0;
      },
    }),
  );
}

function showHandler(
  input: {
    readonly log: string;
    readonly last: Option.Option<string>;
    readonly link: Option.Option<string>;
  },
  options: WorkflowOptions,
  state: CliExecutionState,
): Effect.Effect<void> {
  if (
    versionOrHelp(options, state, () => {
      state.exitCode = writeHelpResult(
        { ok: true, command: "log show help", usage: showUsage.slice(7) },
        options,
        `${showUsage}\n`,
      );
    })
  )
    return Effect.void;
  const lastFlag = Option.getOrUndefined(input.last);
  if (lastFlag !== undefined && !/^[1-9]\d*$/.test(lastFlag))
    return Effect.sync(() => {
      state.exitCode = usageError(
        `--last takes a positive count, not "${lastFlag}".`,
        showUsage,
      );
    });
  const root = rootOf(options, state);
  if (!root) return Effect.void;
  const link = Option.getOrUndefined(input.link);
  return Effect.tryPromise({
    try: async () => {
      const { discovery } = await checkRepositoryWithDiscovery(root);
      const log = epicLogFile(discovery, input.log);
      if (!log) throw new Error(`No log named ${input.log}.`);
      const entries = log.model.notes
        .map((note) => ({
          note,
          links: [
            ...new Set(
              proseLinksIn({
                filePath: log.path,
                line: note.line,
                text: note.text,
                context: { artifactKind: "task", artifactId: log.model.epicId },
              }).map(({ target }) => target),
            ),
          ],
        }))
        .filter(
          ({ links }) =>
            link === undefined ||
            links.some(
              (target) => target === link || target.startsWith(`${link}.`),
            ),
        );
      return {
        log,
        entries:
          lastFlag === undefined ? entries : entries.slice(-Number(lastFlag)),
      };
    },
    catch: (error) => error,
  }).pipe(
    Effect.match({
      onFailure: (error) => fail(state, message(error)),
      onSuccess: ({ log, entries }) => {
        if (options.json)
          process.stdout.write(
            entries
              .map(({ note, links }) =>
                JSON.stringify({
                  log: log.model.epicId,
                  timestamp: note.timestamp,
                  body: note.text.replace(/\n/g, " "),
                  links,
                }),
              )
              .map((row) => `${row}\n`)
              .join(""),
          );
        else
          process.stdout.write(
            entries.length === 0
              ? "No notes.\n"
              : entries
                  .map(
                    ({ note }) =>
                      `${escapeTerminalControls(`${note.timestamp} ${log.path}:${note.line}`)}\n${note.text
                        .split("\n")
                        .map((line) => `  ${escapeTerminalControls(line)}\n`)
                        .join("")}`,
                  )
                  .join(""),
          );
        state.exitCode = 0;
      },
    }),
  );
}

function migrateHandler(
  input: {
    readonly file: string;
    readonly name: Option.Option<string>;
    readonly dryRun: boolean;
  },
  options: WorkflowOptions,
  state: CliExecutionState,
): Effect.Effect<void> {
  if (
    versionOrHelp(options, state, () => {
      state.exitCode = writeHelpResult(
        { ok: true, command: "log migrate help", usage: migrateUsage.slice(7) },
        options,
        `${migrateUsage}\n`,
      );
    })
  )
    return Effect.void;
  const root = rootOf(options, state);
  if (!root) return Effect.void;
  const source = resolve(root, input.file);
  const inside = relative(root, source);
  if (inside.startsWith("..") || inside === "")
    return Effect.sync(() =>
      fail(state, "The file must be inside the repository."),
    );
  const extension = extname(source);
  const name =
    Option.getOrUndefined(input.name) ??
    (basename(source) === "log.task" ? basename(dirname(source)) : undefined);
  if (extension !== ".task" && extension !== ".md")
    return Effect.sync(() => {
      state.exitCode = usageError(
        "Migrate a log.task or a Markdown log.",
        migrateUsage,
      );
    });
  if (!name)
    return Effect.sync(() => {
      state.exitCode = usageError("--name names the new log.", migrateUsage);
    });
  const target = resolve(dirname(source), `${name}.log`);
  return Effect.tryPromise({
    try: async () => {
      const text = await readFile(source, "utf8");
      const result =
        extension === ".md"
          ? convertMarkdownLog(text, name)
          : convertEpicLogTask(text, name);
      if (!input.dryRun)
        await writeFile(target, result.content, {
          encoding: "utf8",
          flag: "wx",
        });
      return result;
    },
    catch: (error) => error,
  }).pipe(
    Effect.match({
      onFailure: (error) => fail(state, message(error)),
      onSuccess: (result) => {
        const written = relative(root, target).split(sep).join("/");
        const lines = [
          `${input.dryRun ? "Would write" : "Wrote"} ${written}: ${result.converted} notes converted, ${result.failures.length} not converted${result.failures.length ? ":" : "."}`,
          ...result.failures.map(
            ({ label, reason }) =>
              `  ${escapeTerminalControls(label)}: ${reason}`,
          ),
        ];
        writeWorkflowResult(
          {
            ok: result.failures.length === 0,
            command: "log migrate",
            root,
            path: written,
            logName: logNameOfPath(target),
            converted: result.converted,
            failures: result.failures,
          },
          { json: options.json, human: `${lines.join("\n")}\n` },
        );
        state.exitCode = result.failures.length === 0 ? 0 : 1;
      },
    }),
  );
}

/** `wk log add|show|migrate`: the notes of a `.log` file. */
export function makeLogCommand(state: CliExecutionState, now?: () => Date) {
  const logArgument = Argument.string("log").pipe(
    Argument.withMetavar("LOG"),
    Argument.withDescription("The log's name: V3 for V3.log."),
  );
  const add = Command.make(
    "add",
    {
      log: logArgument,
      text: Flag.string("text").pipe(
        Flag.withMetavar("TEXT"),
        Flag.withDescription("The note: up to 3 lines of 116 characters."),
        Flag.atMost(1),
        Flag.map((values) => Option.fromNullishOr(values[0])),
      ),
      decision: Flag.string("decision").pipe(
        Flag.withMetavar("@KIND.NAME#SLUG"),
        Flag.withDescription(
          "Write a pointer to a decided or accepted item instead of restating it.",
        ),
        Flag.atMost(1),
        Flag.map((values) => Option.fromNullishOr(values[0])),
      ),
    },
    (input) =>
      Effect.gen(function* () {
        const options = yield* workflow;
        yield* addHandler(input, options, state, now ?? (() => new Date()));
      }),
  ).pipe(
    Command.withDescription(
      "Append a note stamped with the current UTC time, already formatted.",
    ),
    Command.withExamples([
      {
        command: cmd('log add V3 --text "Run started; no live agents."'),
        description: "Append one note.",
      },
      {
        command: cmd("log add V3 --decision @proposal.rules#retry-get-only"),
        description: "Append a pointer to a decision; the item holds its text.",
      },
    ]),
  );
  const show = Command.make(
    "show",
    {
      log: logArgument,
      last: Flag.string("last").pipe(
        Flag.withMetavar("N"),
        Flag.withDescription("Only the last N notes."),
        Flag.atMost(1),
        Flag.map((values) => Option.fromNullishOr(values[0])),
      ),
      link: Flag.string("link").pipe(
        Flag.withMetavar("@ID"),
        Flag.withDescription(
          "Only notes that link this record or one of its items.",
        ),
        Flag.atMost(1),
        Flag.map((values) => Option.fromNullishOr(values[0])),
      ),
    },
    (input) =>
      Effect.gen(function* () {
        const options = yield* workflow;
        yield* showHandler(input, options, state);
      }),
  ).pipe(
    Command.withDescription(
      "Print a log's notes, oldest first; --json prints one JSON object per note (JSONL).",
    ),
    Command.withExamples([
      {
        command: cmd("log show V3 --last 3"),
        description: "The three newest notes.",
      },
      {
        command: cmd("log show V3 --link @task.V3.T63 --json"),
        description: "Notes that link a Task, as JSONL.",
      },
    ]),
  );
  const migrate = Command.make(
    "migrate",
    {
      file: Argument.string("file").pipe(
        Argument.withMetavar("FILE"),
        Argument.withDescription("A log.task or a Markdown log to convert."),
      ),
      name: Flag.string("name").pipe(
        Flag.withMetavar("LOG"),
        Flag.withDescription(
          "The new log's name (default: the Epic of a log.task).",
        ),
        Flag.atMost(1),
        Flag.map((values) => Option.fromNullishOr(values[0])),
      ),
      dryRun: Flag.boolean("dry-run").pipe(
        Flag.withDescription("Report what would convert without writing."),
        Flag.withDefault(false),
      ),
    },
    (input) =>
      Effect.gen(function* () {
        const options = yield* workflow;
        yield* migrateHandler(input, options, state);
      }),
  ).pipe(
    Command.withDescription(
      "Convert a log.task or a Markdown log to <name>.log beside it, keeping the source; reports notes that do not fit 3 lines.",
    ),
    Command.withExamples([
      {
        command: cmd("log migrate wiki/tasks/V3/log.task"),
        description: "Write wiki/tasks/V3/V3.log.",
      },
    ]),
  );
  return Command.make("log", {}, () =>
    Effect.gen(function* () {
      const options = yield* workflow;
      if (
        versionOrHelp(options, state, () => {
          state.exitCode = writeHelpResult(
            {
              ok: true,
              command: "log help",
              usage: "wk log <add|show|migrate> ...",
            },
            options,
            `${usage("log <add|show|migrate> ...")}\n`,
          );
        })
      )
        return;
      state.exitCode = usageError(
        undefined,
        `${usage("log <add|show|migrate> ...")}\n`,
      );
    }),
  ).pipe(
    Command.withDescription("Append to, print and convert .log files."),
    Command.withSubcommands([add, show, migrate]),
  );
}
