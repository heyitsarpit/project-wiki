import { basename, dirname } from "node:path";

import { RECORDS_DIR } from "./records-dir.js";
import { atomicTagRanges, splitsAtomicRange } from "./record-tags.js";
import {
  analyzeEpicLogArtifact,
  type WorkflowArtifactDiagnostic,
} from "./workflow-artifacts.js";
import type { EpicLogModel, EpicNote } from "./workflow-schema.js";

/** The most body lines a log note may have. */
export const logNoteMaxLines = 3;
/** The longest physical line of a log file. */
export const logLineLimit = 120;
const bodyIndentation = "    ";
const bodyWidth = logLineLimit - bodyIndentation.length;

const timestampPattern = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/;
const headerPattern = /^log\s+([A-Za-z][A-Za-z0-9_-]*)$/;

function timestampIsValid(value: string): boolean {
  const match = timestampPattern.exec(value);
  if (!match) return false;
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year!, month! - 1, day!));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month! - 1 &&
    date.getUTCDate() === day &&
    hour! < 24 &&
    minute! < 60 &&
    second! < 60
  );
}

/** A `.log` file's name, taken from its path: `wiki/tasks/V3/V3.log` is `V3`. */
export function logNameOfPath(path: string): string {
  return basename(path, ".log");
}

/** Where an Epic's log is written: `<records>/tasks/<EPIC>/<EPIC>.log`. */
export function epicDotLogPath(epicId: string): string {
  return `${RECORDS_DIR}/tasks/${epicId}/${epicId}.log`;
}

/** One log note as written: its time, its body lines and the line it starts on. */
export interface LogEntry {
  readonly timestamp: string;
  readonly lines: readonly string[];
  readonly line: number;
}

interface LogAnalysis {
  readonly model: EpicLogModel;
  readonly entries: readonly LogEntry[];
  readonly diagnostics: readonly WorkflowArtifactDiagnostic[];
}

/**
 * Read a `.log` file.
 *
 * Details: `log <name>` first, the name being the file's; then `note <UTC
 * timestamp>` entries that never go back in time, each with a 4-space indented
 * body of 1 to 3 lines of at most 120 characters. Blank lines separate
 * entries. Any other line is `LOG_FIELD`. The model is the Epic log's, so
 * every reader of Epic notes reads it; a note's text is its lines joined by
 * newlines.
 */
export function analyzeLogFile(source: string, path: string): LogAnalysis {
  const diagnostics: WorkflowArtifactDiagnostic[] = [];
  const report = (code: string, line: number, message: string) =>
    diagnostics.push({
      code,
      severity: "error",
      filePath: path,
      line,
      message,
    });
  const lines = source.split(/\r\n|\r|\n/u);
  const first = lines.findIndex((line) => line.trim() !== "");
  const header = first < 0 ? undefined : headerPattern.exec(lines[first]!);
  const name = logNameOfPath(path);
  if (!header)
    report(
      "LOG_HEADER",
      first < 0 ? 1 : first + 1,
      "Expected `log <name>` as the first non-blank line.",
    );
  else if (header[1] !== name)
    report(
      "LOG_NAME_MISMATCH",
      first + 1,
      `Log ${header[1]} does not match its file name ${name}.log.`,
    );
  if (
    path.startsWith(`${RECORDS_DIR}/tasks/`) &&
    basename(dirname(path)) !== name
  )
    report(
      "LOG_PATH",
      1,
      `Expected a repository path shaped like ${RECORDS_DIR}/tasks/<epic-id>/<epic-id>.log.`,
    );

  const entries: { timestamp: string; lines: string[]; line: number }[] = [];
  let open: (typeof entries)[number] | undefined;
  let afterBlank = false;
  for (
    let index = first < 0 ? lines.length : first + 1;
    index < lines.length;
    index += 1
  ) {
    const raw = lines[index]!;
    const number = index + 1;
    if (raw.trim() === "") {
      afterBlank = true;
      continue;
    }
    const note = /^note\s+(\S+)\s*$/.exec(raw);
    if (note) {
      const timestamp = note[1]!;
      if (!timestampIsValid(timestamp))
        report(
          "LOG_TIMESTAMP",
          number,
          "A note time must be UTC, like 2026-11-15T10:21:13Z.",
        );
      else {
        const earlier = entries.at(-1);
        if (earlier && timestamp < earlier.timestamp)
          report(
            "LOG_NOTE_ORDER",
            number,
            `Logs are append-only: ${timestamp} is earlier than the note before it (${earlier.timestamp}).`,
          );
      }
      open = { timestamp, lines: [], line: number };
      entries.push(open);
      afterBlank = false;
      continue;
    }
    if (open && raw.startsWith(bodyIndentation) && !afterBlank) {
      open.lines.push(raw.trim());
      if (raw.trimEnd().length > logLineLimit)
        report(
          "LOG_LINE_LENGTH",
          number,
          `Line is ${raw.trimEnd().length} characters long; log lines are at most ${logLineLimit}.`,
        );
      continue;
    }
    report(
      "LOG_FIELD",
      number,
      `A log holds only notes (\`note <timestamp>\` and a body indented 4 spaces, no blank line inside): ${raw.trim()}.`,
    );
  }
  for (const entry of entries)
    if (entry.lines.length < 1 || entry.lines.length > logNoteMaxLines)
      report(
        "LOG_BODY_LINES",
        entry.line,
        `A note body is 1 to ${logNoteMaxLines} lines, not ${entry.lines.length}.`,
      );

  const notes: EpicNote[] = entries.map((entry) => ({
    timestamp: entry.timestamp,
    text: entry.lines.join("\n"),
    line: entry.line,
  }));
  return {
    model: {
      kind: "epic-log",
      epicId: header?.[1] ?? name,
      line: first < 0 ? 1 : first + 1,
      filePath: path,
      notes,
    },
    entries,
    diagnostics,
  };
}

/** Render a log's header and notes in canonical form. */
export function renderLog(
  name: string,
  entries: readonly Pick<LogEntry, "timestamp" | "lines">[],
): string {
  return `log ${name}\n${entries
    .map(
      ({ timestamp, lines }) =>
        `\nnote ${timestamp}\n${lines.map((line) => `${bodyIndentation}${line}\n`).join("")}`,
    )
    .join("")}`;
}

/**
 * A `.log` file in canonical form: one blank line before each note, bodies
 * indented 4 spaces, one final newline.
 *
 * Details: throws when the file has no header or holds a line that is not a
 * note; the body rules are `wk check`'s, not the formatter's.
 */
export function formatLogFile(source: string, path: string): string {
  const { entries, diagnostics } = analyzeLogFile(source, path);
  const structural = diagnostics.find(
    ({ code }) => code === "LOG_HEADER" || code === "LOG_FIELD",
  );
  if (structural)
    throw new Error(`${path}:${structural.line}: ${structural.message}`);
  const header = headerPattern.exec(
    source.split(/\r\n|\r|\n/u).find((line) => line.trim() !== "")!,
  )!;
  return renderLog(header[1]!, entries);
}

function tokenizeLogText(text: string): string[] {
  const normalized = text.trim().replace(/\s+/gu, " ");
  if (!normalized) return [];
  const ranges = atomicTagRanges(normalized);
  const tokens: string[] = [];
  let start = 0;
  for (let index = 0; index < normalized.length; index += 1) {
    if (normalized[index] !== " " || splitsAtomicRange(ranges, index))
      continue;
    tokens.push(normalized.slice(start, index));
    start = index + 1;
  }
  tokens.push(normalized.slice(start));
  return tokens;
}

/**
 * Words of `text` set in lines of at most 116 characters (120 less the
 * indentation); undefined when they need more than 3 lines.
 */
export function wrapLogText(text: string): string[] | undefined {
  const words = tokenizeLogText(text);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (word.length > bodyWidth) return undefined;
    if (current && current.length + 1 + word.length > bodyWidth) {
      lines.push(current);
      current = word;
    } else current = current ? `${current} ${word}` : word;
  }
  if (current) lines.push(current);
  return lines.length >= 1 && lines.length <= logNoteMaxLines
    ? lines
    : undefined;
}

/** The result of appending a note: the new file text, or why it was refused. */
export type LogAppend =
  | { readonly ok: true; readonly content: string }
  | { readonly ok: false; readonly message: string };

/**
 * Append one note to a `.log` file, creating it from `log <name>` when
 * `source` is undefined.
 *
 * Details: the text keeps its own lines when it has several, else it is
 * wrapped; the note is refused when it needs more than 3 lines or goes back in
 * time. Existing notes are written back in canonical form.
 */
export function appendLogNote(
  source: string | undefined,
  path: string,
  note: { readonly timestamp: string; readonly text: string },
): LogAppend {
  if (!timestampIsValid(note.timestamp))
    return {
      ok: false,
      message: "A note time must be UTC, like 2026-11-15T10:21:13Z.",
    };
  const own = note.text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const lines =
    own.length > 1 &&
    own.length <= logNoteMaxLines &&
    own.every((line) => line.length <= bodyWidth)
      ? own
      : wrapLogText(note.text);
  if (!lines)
    return {
      ok: false,
      message: `A log note fits ${logNoteMaxLines} lines of ${bodyWidth} characters; shorten it or split it into notes.`,
    };
  const name = logNameOfPath(path);
  const existing =
    source === undefined ? undefined : analyzeLogFile(source, path);
  const earlier = existing?.entries.at(-1);
  if (earlier && note.timestamp < earlier.timestamp)
    return {
      ok: false,
      message: `Logs are append-only: ${note.timestamp} is earlier than the note before it (${earlier.timestamp}).`,
    };
  return {
    ok: true,
    content: renderLog(name, [
      ...(existing?.entries ?? []),
      { timestamp: note.timestamp, lines },
    ]),
  };
}

/** A conversion: the new file, how many notes it holds, and each source entry that could not be converted. */
export interface LogConversion {
  readonly content: string;
  readonly converted: number;
  readonly failures: readonly {
    readonly label: string;
    readonly reason: string;
  }[];
}

function convert(
  name: string,
  candidates: readonly {
    readonly label: string;
    readonly timestamp: string;
    readonly text: string;
  }[],
  failures: { label: string; reason: string }[],
): LogConversion {
  const entries: LogEntry[] = [];
  for (const { label, timestamp, text } of candidates) {
    const lines = wrapLogText(text);
    if (!lines)
      failures.push({
        label,
        reason: `needs more than ${logNoteMaxLines} lines of ${bodyWidth} characters`,
      });
    else entries.push({ timestamp, lines, line: 0 });
  }
  entries.sort((left, right) => left.timestamp.localeCompare(right.timestamp));
  return {
    content: renderLog(name, entries),
    converted: entries.length,
    failures,
  };
}

/**
 * Convert an Epic's `log.task` to the text of `<EPIC>.log`.
 *
 * Details: each note's lines are joined into one paragraph and wrapped; a note
 * that needs more than 3 lines is reported, never cut.
 */
export function convertEpicLogTask(
  source: string,
  epicId: string,
): LogConversion {
  const { model } = analyzeEpicLogArtifact(
    source,
    `${RECORDS_DIR}/tasks/${epicId}/log.task`,
  );
  return convert(
    epicId,
    model.notes.map(({ timestamp, text }) => ({
      label: timestamp,
      timestamp,
      text: text.replace(/\s+/gu, " ").trim(),
    })),
    [],
  );
}

/**
 * Convert a Markdown log to the text of `<name>.log`.
 *
 * Details: each `## ` section whose heading holds a date (`2026-11-11`) is one
 * note, stamped at that date's midnight UTC, led by the Spec its heading names
 * (`@spec.WriteLanes.R4` from `WriteLanes R4` or `WriteLanes.spec R4`); its
 * text is the heading without the date, then the section's words. Sections with
 * no date, and entries that need more than 3 lines, are reported and left out.
 */
export function convertMarkdownLog(
  source: string,
  name: string,
): LogConversion {
  const failures: { label: string; reason: string }[] = [];
  const sections: { heading: string; body: string[] }[] = [];
  let fenced = false;
  for (const line of source.split(/\r\n|\r|\n/u)) {
    if (/^\s*(```|~~~)/u.test(line)) fenced = !fenced;
    const heading = !fenced && /^##\s+(.+?)\s*$/u.exec(line);
    if (heading) sections.push({ heading: heading[1]!, body: [] });
    else sections.at(-1)?.body.push(line);
  }
  const candidates: { label: string; timestamp: string; text: string }[] = [];
  for (const { heading, body } of sections) {
    const date = /\b(\d{4}-\d{2}-\d{2})\b/u.exec(heading)?.[1];
    if (!date || !timestampIsValid(`${date}T00:00:00Z`)) {
      failures.push({ label: heading, reason: "no date in the heading" });
      continue;
    }
    const title = heading
      .replace(/\s*\(\s*\d{4}-\d{2}-\d{2}\s*\)/u, "")
      .replace(/^\d{4}-\d{2}-\d{2},?\s*/u, "")
      .replace(/[.:]+$/u, "")
      .trim();
    const spec =
      /\b([A-Z][A-Za-z0-9]+)\.spec\b(?:\s+([RITA]\d+)\b)?/u.exec(title) ??
      /\b([A-Z][A-Za-z0-9]+)\s+([RITA]\d+)\b/u.exec(title);
    const lead = spec
      ? `@spec.${spec[1]}${spec[2] ? `.${spec[2]}` : ""}: `
      : "";
    const words = body.join(" ").replace(/\s+/gu, " ").trim();
    candidates.push({
      label: heading,
      timestamp: `${date}T00:00:00Z`,
      text: `${lead}${title}.${words ? ` ${words}` : ""}`,
    });
  }
  return convert(name, candidates, failures);
}
