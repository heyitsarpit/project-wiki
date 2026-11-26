import {
  continuationIndent,
  itemTextEnd,
  locateItemLines,
  paragraphEnd,
  parseMarkdownRecord,
} from "./markdown-records.js";
import { fencedLines } from "./markdown-scan.js";
import {
  judgePattern,
  labelPattern,
  recordLabels,
  renderTag,
  type RecordLabel,
  type RecordTag,
} from "./record-tags.js";

/**
 * Surgical edits of a Markdown record: a status step, a tag, a `supersedes` line.
 *
 * When to use: `wk edit @<kind>.<name> --status`, `wk edit @<kind>.<name>#<slug> --tag` and
 * `wk link --type supersedes`. Each function takes the file's text and returns its new text; it
 * changes only the lines it must and leaves every other byte as it was, line endings included.
 * It never decides whether the result is valid: the caller checks the proposed repository.
 */

/** The new text of a file, or why the edit cannot be made. */
export type DocumentEdit =
  | { readonly ok: true; readonly content: string }
  | { readonly ok: false; readonly code: string; readonly message: string };

const refuse = (code: string, message: string): DocumentEdit => ({
  ok: false,
  code,
  message,
});

/** The step to write on the `status` line. */
export interface StatusEdit {
  readonly value: string;
  readonly judge?: string;
  readonly date: string;
  readonly links: readonly string[];
}

const eolOf = (lines: readonly string[]): string =>
  lines[0]?.endsWith("\r") ? "\r" : "";

/**
 * Write a new current status and move the old current line under it as the newest history step.
 *
 * Details: the old line keeps its text byte for byte, indented four spaces; a file with no `status`
 * line gets one right after the `<kind> <name>` line.
 */
export function proposeStatus(source: string, step: StatusEdit): DocumentEdit {
  if (step.judge !== undefined && !judgePattern.test(step.judge))
    return refuse("TAG_JUDGE", `The judge "${step.judge}" must be user or agent <role>.`);
  const { model } = parseMarkdownRecord(source);
  const frontmatter = model.frontmatter;
  if (!frontmatter)
    return refuse(
      "EDIT_TARGET_NOT_FOUND",
      "The document has no readable frontmatter.",
    );
  const lines = source.split("\n");
  const eol = eolOf(lines);
  const text = `status ${step.value}${step.judge === undefined ? "" : ` ${step.judge}`} ${step.date}${step.links.length === 0 ? "" : ` [${step.links.join(", ")}]`}${eol}`;
  if (frontmatter.status) {
    const at = frontmatter.status.line - 1;
    const earlier = `    ${lines[at]!.replace(/^status\s+/, "")}`;
    lines.splice(at, 1, text, earlier);
  } else lines.splice(frontmatter.line, 0, text);
  return { ok: true, content: lines.join("\n") };
}

/** The tag to write, and the labels its paragraph needs. */
export interface TagEdit {
  readonly tag: Omit<RecordTag, "start" | "end">;
  readonly why?: string;
  readonly reverse?: string;
  readonly reopenIf?: string;
}

const sentence = (text: string): string => {
  const trimmed = text.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
};

const anyLabelPattern = recordLabels.map(labelPattern).join("|");
const labelStart = new RegExp(`(?:^|[^A-Za-z])(?:${anyLabelPattern}):`);
const labelLine = new RegExp(`^\\s*(?:${anyLabelPattern}):`);
const wrappedLabelParts = recordLabels
  .filter((label) => /\s/.test(label))
  .map((label) => {
    const [first = "", ...rest] = label.trim().split(/\s+/);
    return {
      label: label as RecordLabel,
      end: new RegExp(`(?:^|[^A-Za-z])(${labelPattern(first)})\\s*$`),
      cont: new RegExp(`^\\s*${rest.map(labelPattern).join("\\s+")}:`),
    };
  });
const itemLine = /^\s*(?:[-*+]|\d{1,9}[.)])\s+/;
const markerOnly = /^\s*(?:[-*+]|\d{1,9}[.)])?\s*$/;

/** Where a label's text lies: from its first line and column to its last line and column (exclusive). */
interface LabelSpan {
  readonly line: number;
  readonly start: number;
  readonly lastLine: number;
  readonly lastEnd: number;
}

/** The column where another label starts in `text` after `from`, else undefined. */
function nextLabelColumn(text: string, from: number): number | undefined {
  const match = labelStart.exec(text.slice(from));
  return match === null
    ? undefined
    : from + match.index + match[0].search(/[A-Za-z]/);
}

/** The column where any label (including a wrapped multi-word label) starts in `lines[line]` after `from`. */
function nextLabelBoundary(
  lines: readonly string[],
  line: number,
  to: number,
  from: number,
): number | undefined {
  let found = nextLabelColumn(lines[line]!, from);
  if (line + 1 > to) return found;
  const slice = lines[line]!.slice(from);
  for (const part of wrappedLabelParts) {
    const endMatch = part.end.exec(slice);
    if (endMatch === null || !part.cont.test(lines[line + 1]!)) continue;
    const column = from + endMatch.index + endMatch[0].indexOf(endMatch[1]!);
    if (found === undefined || column < found) found = column;
  }
  return found;
}

/**
 * The text of a label in the lines `from..to`: from `Label:` to the next label, or to the end of its
 * line and the continuation lines that follow it.
 */
function labelSpan(
  lines: readonly string[],
  from: number,
  to: number,
  label: RecordLabel,
): LabelSpan | undefined {
  const own = new RegExp(`(?:^|[^A-Za-z])${labelPattern(label)}:`);
  const wrapped = wrappedLabelParts.find((part) => part.label === label);
  for (let line = from; line <= to; line += 1) {
    let startLine = line;
    let start: number;
    let scanLine: number;
    let afterColon: number;
    const match = own.exec(lines[line]!);
    if (match !== null) {
      start = match.index + match[0].search(/[A-Za-z]/);
      scanLine = line;
      afterColon = match.index + match[0].length;
    } else if (wrapped && line + 1 <= to) {
      const endMatch = wrapped.end.exec(lines[line]!);
      const contMatch =
        endMatch === null ? null : wrapped.cont.exec(lines[line + 1]!);
      if (endMatch === null || contMatch === null) continue;
      startLine = line;
      start = endMatch.index + endMatch[0].search(/[A-Za-z]/);
      scanLine = line + 1;
      afterColon = contMatch[0].length;
    } else continue;

    const cut = nextLabelBoundary(lines, scanLine, to, afterColon);
    if (cut !== undefined)
      return {
        line: startLine,
        start,
        lastLine: scanLine,
        lastEnd: lines[scanLine]!.slice(0, cut).trimEnd().length,
      };
    let lastLine = scanLine;
    let lastEnd = lines[scanLine]!.trimEnd().length;
    for (let next = scanLine + 1; next <= to; next += 1) {
      const text = lines[next]!;
      if (text.trim() === "" || itemLine.test(text) || labelLine.test(text))
        break;
      const other = nextLabelBoundary(lines, next, to, 0);
      if (other !== undefined) {
        if (text.slice(0, other).trim() === "") break;
        lastLine = next;
        lastEnd = text.slice(0, other).trimEnd().length;
        break;
      }
      lastLine = next;
      lastEnd = text.trimEnd().length;
    }
    return { line: startLine, start, lastLine, lastEnd };
  }
  return undefined;
}

/**
 * Replace a label's text, or remove the label when `text` is undefined; returns how many lines the
 * range `from..to` gained or lost.
 */
function writeLabel(
  lines: string[],
  endings: string[],
  span: LabelSpan,
  label: RecordLabel,
  text: string | undefined,
): number {
  const head = lines[span.line]!.slice(0, span.start);
  const tail = lines[span.lastLine]!.slice(span.lastEnd);
  const count = span.lastLine - span.line + 1;
  const lead = head.trim() === "";
  const merged =
    text === undefined
      ? (lead ? head : head.trimEnd()) + (lead ? tail.trimStart() : tail)
      : `${head}${label}: ${sentence(text)}${tail === "" || /^\s/.test(tail) ? tail : ` ${tail}`}`;
  const kept = text === undefined && markerOnly.test(merged) ? [] : [merged];
  lines.splice(span.line, count, ...kept);
  endings.splice(span.line, count, ...kept.map(() => endings[span.line]!));
  return kept.length - count;
}

/**
 * Write a tag on the item with this slug: after its bold lead term or at the end of its heading, or
 * in place of the tag it already has (the old detail goes with it).
 *
 * Details: a label the flags give (`Why:`, `Reverse:`, `Reopen if:`) replaces the label the item's
 * paragraph already holds, else goes on a new line after the item's own text, indented like its
 * continuation lines; the tag's line is never reflowed. Moving a tag off `deferred` removes `Reopen
 * if:`; off an agent `decided`, `Why:` and `Reverse:`. A tag `decided: user` is replaced only by the
 * user. A slug found on more than one line is ambiguous.
 */
export function proposeTag(
  source: string,
  slug: string,
  edit: TagEdit,
): DocumentEdit {
  const found = locateItemLines(source, slug);
  if (found.length === 0)
    return refuse(
      "EDIT_TARGET_NOT_FOUND",
      `No heading or bold lead term has the slug #${slug}.`,
    );
  if (found.length > 1)
    return refuse(
      "ITEM_SLUG_DUPLICATE",
      `#${slug} names ${found.length} lines (${found.map(({ index }) => index + 1).join(", ")}); use a different term.`,
    );
  const { index, raw, anchor, tag } = found[0]!;
  const judge = edit.tag.judge;
  if (judge !== undefined && !judgePattern.test(judge))
    return refuse("TAG_JUDGE", `The judge "${judge}" must be user or agent <role>.`);
  if (tag?.verb === "decided" && tag.judge === "user" && judge !== "user")
    return refuse(
      "EDIT_USER_DECISION",
      `#${slug} is a decision the user made; only the user changes it: --by user.`,
    );
  if (edit.tag.verb === "answered" && edit.tag.detail === undefined)
    return refuse("TAG_LABEL_MISSING", "Tag answered needs the answer: --answer <text>.");
  if (edit.tag.detail !== undefined && /[[\]\r\n]/.test(edit.tag.detail))
    return refuse(
      "TAG_DETAIL_INVALID",
      "A tag's detail cannot hold [, ] or a line break; write it as plain words.",
    );
  const lines = source.split("\n");
  const endings = lines.map((line) => (line.endsWith("\r") ? "\r" : ""));
  const plain = lines.map((line) => line.replace(/\r$/, ""));
  const rendered = renderTag(edit.tag);
  if (tag) plain[index] = raw.slice(0, tag.start) + rendered + raw.slice(tag.end);
  else if (anchor.term) {
    const rest = raw.slice(anchor.term.end);
    plain[index] = `${raw.slice(0, anchor.term.end)} ${rendered}${rest}`;
  } else plain[index] = `${raw.trimEnd()} ${rendered}`;

  const agentDecision = (verb: string, by: string | undefined) =>
    verb === "decided" && by !== undefined && /^agent\b/.test(by);
  const stale: RecordLabel[] = [
    ...(tag?.verb === "deferred" && edit.tag.verb !== "deferred" ? (["Reopen if"] as const) : []),
    ...(tag !== undefined &&
    agentDecision(tag.verb, tag.judge) &&
    !agentDecision(edit.tag.verb, judge)
      ? (["Why", "Reverse"] as const)
      : []),
  ];
  const given: [RecordLabel, string | undefined][] = [
    ["Why", edit.why],
    ["Reverse", edit.reverse],
    ["Reopen if", edit.reopenIf],
  ];
  let end = paragraphEnd(plain, fencedLines(plain), index);
  const fresh: string[] = [];
  for (const label of recordLabels) {
    const text = given.find(([name]) => name === label)![1];
    const span = labelSpan(plain, index, end, label);
    if (span === undefined) {
      if (text !== undefined) fresh.push(`${label}: ${sentence(text)}`);
    } else if (text !== undefined || stale.includes(label))
      end += writeLabel(plain, endings, span, label, text);
  }
  if (fresh.length > 0) {
    const fenced = fencedLines(plain);
    const last = itemTextEnd(plain, fenced, index);
    plain.splice(last + 1, 0, `${continuationIndent(plain, index, last)}${fresh.join(" ")}`);
    endings.splice(last + 1, 0, endings[last] ?? "");
  }
  return { ok: true, content: plain.map((line, at) => line + endings[at]!).join("\n") };
}

/**
 * Add or remove the `supersedes` line.
 *
 * Details: it goes after the last status history line, else after the `status` line, else after the
 * `<kind> <name>` line. Adding the link already written changes nothing; adding a different one is
 * refused, as is removing a link the file does not hold.
 */
export function proposeSupersedes(
  source: string,
  target: string,
  operation: "add" | "remove",
): DocumentEdit {
  const { model } = parseMarkdownRecord(source);
  const frontmatter = model.frontmatter;
  if (!frontmatter)
    return refuse(
      "EDIT_TARGET_NOT_FOUND",
      "The document has no readable frontmatter.",
    );
  const lines = source.split("\n");
  const existing = frontmatter.supersedes;
  if (operation === "remove") {
    if (existing?.target !== target)
      return refuse(
        "EDIT_TARGET_NOT_FOUND",
        `The document does not supersede ${target}.`,
      );
    lines.splice(existing.line - 1, 1);
    return { ok: true, content: lines.join("\n") };
  }
  if (existing)
    return existing.target === target
      ? { ok: true, content: source }
      : refuse(
          "EDIT_ALREADY_LINKED",
          `The document already supersedes ${existing.target}; unlink ${existing.target} first.`,
        );
  const last = [
    ...(frontmatter.status ? [frontmatter.status] : []),
    ...frontmatter.history,
  ].reduce((line, step) => Math.max(line, step.line), frontmatter.line);
  lines.splice(last, 0, `supersedes ${target}${eolOf(lines)}`);
  return { ok: true, content: lines.join("\n") };
}

/**
 * Write the `description` line, or replace the one written.
 *
 * Details: a new line goes after the last status history line, else after the `status` line, else after
 * the `<kind> <name>` line. The text is one non-empty line.
 */
export function proposeDescription(source: string, text: string): DocumentEdit {
  const description = text.trim();
  if (description === "" || /[\r\n]/.test(description))
    return refuse("EDIT_FIELD_VALUE", "A description is one non-empty line of text.");
  const { model } = parseMarkdownRecord(source);
  const frontmatter = model.frontmatter;
  if (!frontmatter)
    return refuse(
      "EDIT_TARGET_NOT_FOUND",
      "The document has no readable frontmatter.",
    );
  const lines = source.split("\n");
  const line = `description ${description}${eolOf(lines)}`;
  if (frontmatter.description)
    lines.splice(frontmatter.description.line - 1, 1, line);
  else {
    const last = [
      ...(frontmatter.status ? [frontmatter.status] : []),
      ...frontmatter.history,
    ].reduce((at, step) => Math.max(at, step.line), frontmatter.line);
    lines.splice(last, 0, line);
  }
  return { ok: true, content: lines.join("\n") };
}
