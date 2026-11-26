/**
 * The inline tag grammar: `[<verb>: <judge>? <YYYY-MM-DD>(; <detail>)?]`.
 *
 * When to use: every reader of tags, Markdown records and `.log` or `.task` prose alike, so there is
 * one parser. It takes one line with its code spans already blanked.
 *
 * Details: a tag counts only when `[` is followed by a known verb and `:`, the text before `]` ends in
 * an ISO-shaped date, and no `(` follows the `]`. Every other bracket is prose. A tag of that shape
 * with a judge that is neither `user` nor `agent <role>`, a missing judge on a verb that needs one, or
 * a date that is not on the calendar is reported, not parsed.
 */

/** The verbs a tag may carry; CLI commands act on them, so they are fixed grammar. */
export const tagVerbs = [
  "proposed",
  "decided",
  "accepted",
  "rejected",
  "deferred",
  "reopened",
  "answered",
  "dropped",
  "open",
] as const;
export type TagVerb = (typeof tagVerbs)[number];

/** The verbs that may leave the judge out. */
const unjudgedVerbs: ReadonlySet<TagVerb> = new Set(["open", "proposed"]);

/** One parsed tag and the columns it occupies in its line. */
export interface RecordTag {
  readonly verb: TagVerb;
  readonly judge?: string;
  readonly date: string;
  readonly detail?: string;
  readonly start: number;
  readonly end: number;
}

/** A tag-shaped bracket that is not valid: the finding and where it is. */
export interface TagProblem {
  readonly code: "TAG_JUDGE" | "TAG_DATE";
  readonly message: string;
  readonly start: number;
  readonly end: number;
}

export type TagScan =
  | { readonly tag: RecordTag; readonly problem?: undefined }
  | { readonly tag?: undefined; readonly problem: TagProblem };

const tagPattern = new RegExp(
  `\\[(${tagVerbs.join("|")}):([^\\[\\]\\n]*)\\]`,
  "g",
);
const headPattern = /^(.*?)\s*(\d{4}-\d{2}-\d{2})$/;
/** What a judge may be: `user`, or `agent` with an optional role of one or more words. */
export const judgePattern = /^(?:user|agent(?: \S+)*)$/;

/** Whether `value` is a real calendar date written as `YYYY-MM-DD`. */
export function isIsoDate(value: string): boolean {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!parts) return false;
  const year = Number(parts[1]);
  const month = Number(parts[2]);
  const day = Number(parts[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][
    month - 1
  ]!;
  return day <= days;
}

/** Every tag-shaped bracket of one line, valid or not, in order. */
export function scanTags(line: string): readonly TagScan[] {
  const found: TagScan[] = [];
  if (!line.includes("[")) return found;
  for (const match of line.matchAll(tagPattern)) {
    const end = match.index + match[0].length;
    if (line[end] === "(") continue;
    const verb = match[1] as TagVerb;
    const [head = "", ...rest] = match[2]!.split(";");
    const parts = headPattern.exec(head.trim());
    if (!parts) continue;
    const judge = parts[1]!.trim().replace(/\s+/g, " ");
    const date = parts[2]!;
    const at = { start: match.index, end };
    if (!isIsoDate(date)) {
      found.push({
        problem: {
          code: "TAG_DATE",
          message: `Tag date ${date} is not a calendar date.`,
          ...at,
        },
      });
      continue;
    }
    if (judge === "" ? !unjudgedVerbs.has(verb) : !judgePattern.test(judge)) {
      found.push({
        problem: {
          code: "TAG_JUDGE",
          message:
            judge === ""
              ? `Tag ${verb} needs a judge: user or agent <role>.`
              : `Tag judge "${judge}" must be user or agent <role>.`,
          ...at,
        },
      });
      continue;
    }
    const detail = rest.join(";").trim();
    found.push({
      tag: {
        verb,
        ...(judge === "" ? {} : { judge }),
        date,
        ...(detail === "" ? {} : { detail }),
        ...at,
      },
    });
  }
  return found;
}

/** A tag as written: `[decided: user 2026-11-20; detail]`. */
export function renderTag(tag: Omit<RecordTag, "start" | "end">): string {
  const judge = tag.judge === undefined ? "" : `${tag.judge} `;
  const detail = tag.detail === undefined ? "" : `; ${tag.detail}`;
  return `[${tag.verb}: ${judge}${tag.date}${detail}]`;
}

/** The labels a paragraph may carry, in the order they are written. */
export const recordLabels = ["Why", "Reverse", "Reopen if"] as const;
export type RecordLabel = (typeof recordLabels)[number];

/** Regex fragment matching `label` with any internal whitespace, including line wraps. */
export function labelPattern(label: string): string {
  return label
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("\\s+");
}

/** A half-open UTF-16 range `[start, end)` in one line that line wrapping should keep together. */
export interface AtomicRange {
  readonly start: number;
  readonly end: number;
}

const multiWordLabelPattern = new RegExp(
  `(?:^|[^A-Za-z])(${recordLabels
    .filter((label) => /\s/.test(label))
    .map(labelPattern)
    .join("|")}):`,
  "g",
);

/**
 * Character ranges `[start, end)` in `line` that must stay on one line when wrapping:
 * bracketed tags recognized by {@link scanTags} and multi-word record labels such as `Reopen if:`.
 */
export function atomicTagRanges(line: string): readonly AtomicRange[] {
  const ranges: AtomicRange[] = [];
  for (const entry of scanTags(line)) {
    const found = entry.tag ?? entry.problem;
    ranges.push({ start: found.start, end: found.end });
  }
  if (line.includes(":")) {
    for (const match of line.matchAll(multiWordLabelPattern)) {
      const start = match.index + match[0].indexOf(match[1]!);
      ranges.push({ start, end: match.index + match[0].length });
    }
  }
  return ranges;
}

/** Whether splitting at UTF-16 offset `offset` would break inside an atomic range. */
export function splitsAtomicRange(
  ranges: readonly AtomicRange[],
  offset: number,
): boolean {
  return ranges.some((range) => offset > range.start && offset < range.end);
}

/** Whether a paragraph carries a label such as `Why:` or `Reopen if:`. */
export function hasLabel(paragraph: string, label: string): boolean {
  return new RegExp(`(?:^|[^A-Za-z])${labelPattern(label)}:`).test(paragraph);
}

/** The labels a tag requires in its paragraph that the paragraph lacks. */
export function missingLabels(
  tag: Pick<RecordTag, "verb" | "judge">,
  paragraph: string,
): readonly string[] {
  const missing: string[] = [];
  const has = (label: string) => hasLabel(paragraph, label);
  if (
    tag.verb === "decided" &&
    tag.judge !== undefined &&
    /^agent\b/.test(tag.judge)
  ) {
    if (!has("Why")) missing.push("Why:");
    if (!has("Reverse")) missing.push("Reverse:");
  }
  if (tag.verb === "deferred" && !has("Reopen if")) missing.push("Reopen if:");
  return missing;
}
