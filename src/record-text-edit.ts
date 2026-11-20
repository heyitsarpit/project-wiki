import {
  proposeTag,
  type DocumentEdit,
  type TagEdit,
} from "./markdown-record-edit.js";
import { locateItemLines } from "./markdown-records.js";

/**
 * Surgical edits of a `.plan`, `.task` or `.spec` file: a status with the record that replaced it, and
 * the tag of one item in a prose field.
 *
 * When to use: `wk edit @plan.ID|@task.EPIC.T1|@spec.NAME --status superseded --into LINK` and
 * `wk edit <record>#<slug> --tag <verb>`. Each function takes the file's text and returns its new
 * text; it changes only the lines it must and never decides whether the result is valid: the caller
 * checks the proposed repository.
 */

const refuse = (code: string, message: string): DocumentEdit => ({
  ok: false,
  code,
  message,
});

/** Where a record's own lines are in its file, and how a `status` line is found inside them. */
export interface RecordStatusPlace {
  /** 0-based first and last line of the record: a Task's block, or a Plan's or Spec's whole file. */
  readonly start: number;
  readonly end: number;
}

const indentOf = (line: string): number => /^ */.exec(line)![0].length;
const fieldKey = (line: string): string | undefined =>
  /^\s*([A-Za-z][A-Za-z0-9_-]*)(?:\s|$)/.exec(line)?.[1];

/**
 * Write a new status, and the record that replaced this one.
 *
 * Details: the `superseded_by` line goes right after the `status` line at the same indentation. A
 * status other than `superseded` removes an existing link; `superseded` without a link keeps it. A
 * file with no `status` line is refused.
 */
export function proposeRecordStatus(
  source: string,
  place: RecordStatusPlace,
  value: string,
  into: string | undefined,
): DocumentEdit {
  const lines = source.split("\n");
  const endings = lines.map((line) => (line.endsWith("\r") ? "\r" : ""));
  const plain = lines.map((line) => line.replace(/\r$/, ""));
  let first = plain.findIndex(
    (line, at) =>
      at >= place.start && at <= place.end && fieldKey(line) === "status",
  );
  if (first < 0) {
    // A Plan may have no status yet: it goes right after the title.
    const title = plain.findIndex(
      (line, at) =>
        at >= place.start && at <= place.end && fieldKey(line) === "title",
    );
    if (title < 0)
      return refuse(
        "EDIT_FIELD_MISSING",
        "The record has no status or title line to edit.",
      );
    plain.splice(
      title + 1,
      0,
      `${" ".repeat(indentOf(plain[title]!))}status  -`,
    );
    endings.splice(title + 1, 0, endings[title] ?? "");
    first = title + 1;
    place = { start: place.start, end: place.end + 1 };
  }
  const indent = indentOf(plain[first]!);
  const own = (at: number) =>
    at >= place.start && at <= place.end && indentOf(plain[at]!) === indent;
  const link = plain.findIndex(
    (line, at) => own(at) && fieldKey(line) === "superseded_by",
  );
  const statusLine = plain[first]!;
  const gap = /^\s*status(\s+)/.exec(statusLine)?.[1] ?? "  ";
  plain[first] = `${" ".repeat(indent)}status${gap}${value}`;
  const oldColumn = "status".length + gap.length;
  const keep = value === "superseded" && into === undefined;
  let statusAt = first;
  let linkAt = link;
  if (link >= 0 && !keep) {
    plain.splice(link, 1);
    endings.splice(link, 1);
    if (link < first) statusAt -= 1;
    linkAt = -1;
  }
  if (into !== undefined) {
    const nested = indent > 0;
    const column = nested ? Math.max(oldColumn, linkColumn) : 0;
    const text = `${" ".repeat(indent)}superseded_by${" ".repeat(nested ? column - "superseded_by".length : 2)}${into}`;
    if (linkAt >= 0) plain[linkAt] = text;
    else {
      plain.splice(statusAt + 1, 0, text);
      endings.splice(statusAt + 1, 0, endings[statusAt] ?? "");
    }
  }
  if (into !== undefined && indent > 0 && link < 0)
    widenBlock(plain, place, indent, oldColumn, statusAt);
  if (into !== undefined && /^spec\s/.test(plain[0] ?? ""))
    widenSpecHeader(plain, Math.max(2, gap.length) + "status".length);
  return {
    ok: true,
    content: plain.map((line, at) => line + endings[at]!).join("\n"),
  };
}

const linkColumn = "superseded_by".length + 1;

/**
 * Widen a Task's field lines to fit `superseded_by`, so the new field's value sits in the same column as the
 * Task's other values, as the formatter writes them.
 *
 * Details: only lines at the Task's field indentation change, and a continuation line of a value that starts
 * in the old column moves with it. A Task already wide enough is left alone.
 */
function widenBlock(
  lines: string[],
  place: RecordStatusPlace,
  indent: number,
  oldColumn: number,
  statusAt: number,
): void {
  if (oldColumn >= linkColumn) return;
  const shift = linkColumn - oldColumn;
  let end = place.end + 1;
  if (end >= lines.length) end = lines.length - 1;
  let start = statusAt;
  while (start > 0 && start - 1 >= place.start && indentOf(lines[start - 1]!) >= indent)
    start -= 1;
  let moving = false;
  for (let at = start; at <= Math.min(end, lines.length - 1); at += 1) {
    const line = lines[at]!;
    if (line.trim() === "") {
      moving = false;
      continue;
    }
    const own = indentOf(line);
    if (own < indent) break;
    if (own === indent) {
      const field = /^( *)([A-Za-z][A-Za-z0-9_-]*)(\s+)(\S.*)$/.exec(line);
      moving = field !== undefined && field !== null;
      if (field && field[2] !== "superseded_by")
        lines[at] =
          `${field[1]}${field[2]}${" ".repeat(Math.max(1, field[3]!.length + shift))}${field[4]}`;
      else if (field) moving = false;
    } else if (moving && own >= indent + oldColumn)
      lines[at] = `${" ".repeat(shift)}${line}`;
    else moving = false;
  }
}

/**
 * Widen a Spec's header columns to fit `superseded_by`, so the values and the continuation lines of a
 * multi-line value stay at one column: the Spec reads a header value by the column of the longest key.
 */
function widenSpecHeader(lines: string[], oldColumn: number): void {
  const width = "superseded_by".length + 2;
  if (oldColumn >= width) return;
  const shift = width - oldColumn;
  for (let at = 1; at < lines.length; at += 1) {
    const line = lines[at]!;
    if (line.trim() === "") break;
    const field = /^([a-z_]+)(\s+)(.*)$/.exec(line);
    if (field) {
      const key = field[1]!;
      lines[at] =
        `${key}${" ".repeat(width - key.length)}${field[3]}`.trimEnd();
    } else if (/^\s/.test(line)) lines[at] = `${" ".repeat(shift)}${line}`;
    else break;
  }
}

/**
 * Write a tag on one item inside a record's prose fields, where the item is a heading or a bold lead
 * term as in a Markdown record.
 *
 * Details: only the lines `start..end` are read, each without its indentation, so an item is found
 * as in a Markdown record whatever its field's indentation. The tag and its labels are written by
 * {@link proposeTag}; a line it changes keeps its indentation and a line it adds takes the item's
 * indentation plus its own continuation indent. Every other line is left as it was.
 */
export function proposeRecordTag(
  source: string,
  place: RecordStatusPlace,
  slug: string,
  edit: TagEdit,
): DocumentEdit {
  const lines = source.split("\n");
  const endings = lines.map((line) => (line.endsWith("\r") ? "\r" : ""));
  const region = lines
    .slice(place.start, place.end + 1)
    .map((line) => line.replace(/\r$/, ""));
  const indents = region.map(indentOf);
  const trimmed = region.map((line) => line.trimStart());
  const text = trimmed.join("\n");
  const found = locateItemLines(text, slug);
  const outcome = proposeTag(text, slug, edit);
  if (!outcome.ok || found.length !== 1) return outcome;
  const changed = outcome.content.split("\n");
  let prefix = 0;
  while (
    prefix < trimmed.length &&
    prefix < changed.length &&
    trimmed[prefix] === changed[prefix]
  )
    prefix += 1;
  let suffix = 0;
  while (
    suffix < trimmed.length - prefix &&
    suffix < changed.length - prefix &&
    trimmed[trimmed.length - 1 - suffix] ===
      changed[changed.length - 1 - suffix]
  )
    suffix += 1;
  const itemIndent = indents[found[0]!.index] ?? 0;
  const oldMiddle = trimmed.length - prefix - suffix;
  const newMiddle = changed
    .slice(prefix, changed.length - suffix)
    .map((line, at) => {
      const indent = at < oldMiddle ? (indents[prefix + at] ?? 0) : itemIndent;
      return line.trim() === "" ? line : `${" ".repeat(indent)}${line}`;
    });
  const eol = endings[place.start] ?? "";
  const rebuilt = [
    ...lines.slice(0, place.start + prefix),
    ...newMiddle.map((line) => line + eol),
    ...lines.slice(place.end + 1 - suffix),
  ];
  return { ok: true, content: rebuilt.join("\n") };
}
