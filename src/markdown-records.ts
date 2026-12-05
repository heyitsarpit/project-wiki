import { fencedLines, headingSlug, maskedLines } from "./markdown-scan.js";
import {
  isIsoDate,
  missingLabels,
  scanTags,
  type RecordTag,
} from "./record-tags.js";

/**
 * Markdown records: a `.md` file under the records folder, read for its frontmatter and its tagged items.
 *
 * When to use: discovery parses every Markdown file once with {@link parseMarkdownRecord}; every
 * command reads the model it returns. The parser never reads a file and never knows the project's
 * kinds: whether a kind or a status value is declared is a repository-level check.
 *
 * Details: the frontmatter is project-wiki syntax, not YAML: the first line is `<kind> <name>`, then
 * `status <value> [<judge>] <date> [<links>]` with earlier steps indented under it, newest first,
 * then `supersedes <link>`. The title is the first H1. An item is a heading or a bold lead term
 * carrying a tag; its slug is {@link headingSlug} of that text, the same function that anchors
 * `skill:NAME#heading` links.
 */

/** A finding of the parser, before it is placed in a file. */
export interface MarkdownFinding {
  readonly code: string;
  readonly line: number;
  readonly message: string;
}

/**
 * The frontmatter lines after `<kind> <name>`, by their first word: the one definition of what a record
 * may carry. A line changes what a query answers, so adding one bumps `specdBuildId` (see its test).
 */
export const frontmatterFields = ["status", "supersedes", "description"] as const;

/** One status step: the current line, or an earlier step under it. */
export interface StatusStep {
  readonly value: string;
  readonly judge?: string;
  readonly date: string;
  readonly links: readonly string[];
  readonly line: number;
}

/** The frontmatter of a document that declares a kind and a name. */
export interface MarkdownFrontmatter {
  readonly kind: string;
  readonly name: string;
  /** The line of `<kind> <name>`, where the document is declared. */
  readonly line: number;
  readonly status?: StatusStep;
  /** Earlier steps, newest first. */
  readonly history: readonly StatusStep[];
  readonly supersedes?: { readonly target: string; readonly line: number };
  /** The optional `description` line: one line saying what the record decides or asks. */
  readonly description?: { readonly text: string; readonly line: number };
}

/** A tagged heading or bold lead term. */
export interface MarkdownItem {
  readonly slug: string;
  readonly verb: RecordTag["verb"];
  readonly judge?: string;
  readonly date: string;
  readonly detail?: string;
  /** What follows the lead term and the tag, with the item's continuation lines. */
  readonly text: string;
  /** The item's whole paragraph, where labels such as `Why:` and links count. */
  readonly paragraph: string;
  /** The line of the tag. */
  readonly line: number;
  /** The last line of the item's paragraph. */
  readonly paragraphEnd: number;
  /** For a heading item, the last line of its section. */
  readonly sectionEnd?: number;
}

export interface MarkdownModel {
  readonly frontmatter?: MarkdownFrontmatter;
  readonly title?: string;
  readonly items: readonly MarkdownItem[];
}

export const markdownNamePattern = /^[A-Za-z][A-Za-z0-9-]*$/;

export const stepPattern =
  /^(\S+)\s+(?:(user|agent(?:\s+[^\s[]+)*?)\s+)?(\d{4}-\d{2}-\d{2})(?:\s+\[([^\]]*)\])?$/;
const documentLinkPattern = /^@[A-Za-z][A-Za-z0-9-]*\.[A-Za-z][A-Za-z0-9-]*$/;
const headingPattern = /^ {0,3}(#{1,6})\s+(.+?)\s*$/;
const listItemPattern = /^(\s*)(?:[-*+]|\d{1,9}[.)])\s+/;

function parseStep(
  text: string,
  line: number,
  findings: MarkdownFinding[],
): StatusStep | undefined {
  const parts = stepPattern.exec(text);
  if (!parts) {
    findings.push({
      code: "MARKDOWN_STATUS_VALUE",
      line,
      message: `A status step must look like "<value> [<judge>] <date> [<links>]": ${text}`,
    });
    return undefined;
  }
  const date = parts[3]!;
  if (!isIsoDate(date)) {
    findings.push({
      code: "MARKDOWN_STATUS_VALUE",
      line,
      message: `Status date ${date} is not a calendar date.`,
    });
    return undefined;
  }
  return {
    value: parts[1]!,
    ...(parts[2] === undefined ? {} : { judge: parts[2].replace(/\s+/g, " ") }),
    date,
    links:
      parts[4] === undefined
        ? []
        : parts[4]
            .split(",")
            .map((link) => link.trim())
            .filter(Boolean),
    line,
  };
}

/** The frontmatter block of a file: its model, where the body starts, and what is wrong with it. */
function parseFrontmatter(lines: readonly string[]): {
  readonly frontmatter?: MarkdownFrontmatter;
  readonly bodyStart: number;
  readonly findings: readonly MarkdownFinding[];
} {
  if (!/^\uFEFF?---\s*$/.test(lines[0] ?? "")) return { bodyStart: 0, findings: [] };
  const close = lines.findIndex(
    (line, index) => index > 0 && /^---\s*$/.test(line),
  );
  if (close < 0)
    return {
      bodyStart: 0,
      findings: [
        {
          code: "MARKDOWN_FRONTMATTER",
          line: 1,
          message: "Frontmatter opened by --- is never closed by ---.",
        },
      ],
    };
  const findings: MarkdownFinding[] = [];
  const bad = (line: number, message: string) =>
    findings.push({ code: "MARKDOWN_FRONTMATTER", line, message });
  const block = lines
    .slice(1, close)
    .map((text, index) => ({ text: text.trimEnd(), line: index + 2 }))
    .filter(({ text }) => text.trim() !== "");
  const [first, ...rest] = block;
  const header =
    first && !/^\s/.test(first.text) ? first.text.split(/\s+/) : [];
  if (
    !first ||
    header.length !== 2 ||
    !/^[A-Za-z][A-Za-z0-9-]*$/.test(header[0]!)
  ) {
    bad(
      first?.line ?? 2,
      "The first frontmatter line must be `<kind> <name>`.",
    );
    return { bodyStart: close + 1, findings };
  }
  const [kind, name] = header as [string, string];
  if (!markdownNamePattern.test(name))
    findings.push({
      code: "MARKDOWN_NAME_INVALID",
      line: first.line,
      message: `Name ${name} must start with a letter and hold letters, digits and hyphens.`,
    });
  let status: StatusStep | undefined;
  let supersedes: MarkdownFrontmatter["supersedes"];
  let description: MarkdownFrontmatter["description"];
  const history: StatusStep[] = [];
  let underStatus = false;
  for (const { text, line } of rest) {
    if (/^\s/.test(text)) {
      if (!underStatus) {
        bad(line, "An indented frontmatter line must follow `status`.");
        continue;
      }
      const step = parseStep(text.trim(), line, findings);
      if (step) history.push(step);
      continue;
    }
    underStatus = false;
    const field = /^(\S+)\s+(.*)$/.exec(text);
    if (field !== null && !frontmatterFields.includes(field[1] as never)) {
      bad(line, `Unknown frontmatter line: ${text.trim()}`);
    } else if (field?.[1] === "status") {
      if (status !== undefined) bad(line, "`status` is written once.");
      else {
        underStatus = true;
        status = parseStep(field[2]!.trim(), line, findings);
      }
    } else if (field?.[1] === "supersedes") {
      const target = field[2]!.trim();
      if (supersedes !== undefined) bad(line, "`supersedes` is written once.");
      else if (!documentLinkPattern.test(target))
        bad(line, "`supersedes` takes one document link: @<kind>.<name>.");
      else supersedes = { target, line };
    } else if (field?.[1] === "description") {
      if (description !== undefined) bad(line, "`description` is written once.");
      else description = { text: field[2]!.trim(), line };
    } else bad(line, `Unknown frontmatter line: ${text.trim()}`);
  }
  const steps = [...(status ? [status] : []), ...history];
  for (let index = 1; index < steps.length; index += 1)
    if (steps[index]!.date > steps[index - 1]!.date)
      findings.push({
        code: "MARKDOWN_STATUS_ORDER",
        line: steps[index]!.line,
        message: `Status step ${steps[index]!.date} is dated after the step above it (${steps[index - 1]!.date}); steps run newest first.`,
      });
  return {
    frontmatter: {
      kind,
      name,
      line: first.line,
      ...(status === undefined ? {} : { status }),
      history,
      ...(supersedes === undefined ? {} : { supersedes }),
      ...(description === undefined ? {} : { description }),
    },
    bodyStart: close + 1,
    findings,
  };
}

const indentOf = (line: string): number => /^\s*/.exec(line)![0].length;
const isBlank = (line: string): boolean => line.trim() === "";

/**
 * The last line of the paragraph a tag on line `at` belongs to.
 *
 * Details: a list item runs through its continuation lines, nested sub-bullets and indented fences,
 * and ends at the next sibling item or a blank line outside the list. A heading's paragraph is the
 * heading and the first paragraph under it: text only, so a list, a table or a fence right under the
 * heading is not part of it. Any other line is a plain paragraph, which ends at a blank line, a
 * heading, a list item or a fence.
 */
export function paragraphEnd(
  lines: readonly string[],
  fenced: readonly boolean[],
  at: number,
): number {
  const count = lines.length;
  const isHeading = (index: number) =>
    !fenced[index] && headingPattern.test(lines[index]!);
  const startsBlock = (index: number) =>
    fenced[index] === true ||
    listItemPattern.test(lines[index]!) ||
    /^\s*\|/.test(lines[index]!);
  if (isHeading(at)) {
    let next = at + 1;
    while (next < count && isBlank(lines[next]!)) next += 1;
    if (next >= count || isHeading(next) || startsBlock(next)) return at;
    let end = next;
    while (
      end + 1 < count &&
      !isBlank(lines[end + 1]!) &&
      !isHeading(end + 1) &&
      !startsBlock(end + 1)
    )
      end += 1;
    return end;
  }
  const marker = listItemPattern.exec(lines[at]!);
  let end = at;
  for (let index = at + 1; index < count; index += 1) {
    const line = lines[index]!;
    if (isBlank(line)) {
      let next = index + 1;
      while (next < count && isBlank(lines[next]!)) next += 1;
      if (
        !marker ||
        next >= count ||
        indentOf(lines[next]!) <= marker[1]!.length
      )
        break;
      index = next - 1;
      continue;
    }
    const indent = indentOf(line);
    const startsItem = listItemPattern.test(line);
    if (isHeading(index)) break;
    if (marker) {
      if (startsItem && indent <= marker[1]!.length) break;
      if (indent <= marker[1]!.length && /^\s*(```|~~~)/.test(line)) break;
    } else if (startsItem || /^\s*(```|~~~)/.test(line)) break;
    end = index;
  }
  return end;
}

/**
 * The last line of the text an item holds itself: its heading and first paragraph, or its list item's
 * lines up to the first nested item, fence or blank line.
 *
 * When to use: writing a line that belongs to the item's own text, such as a label.
 */
export function itemTextEnd(
  lines: readonly string[],
  fenced: readonly boolean[],
  at: number,
): number {
  if (!fenced[at] && headingPattern.test(lines[at]!))
    return paragraphEnd(lines, fenced, at);
  let end = at;
  for (let index = at + 1; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (
      isBlank(line) ||
      fenced[index] ||
      listItemPattern.test(line) ||
      headingPattern.test(line)
    )
      break;
    end = index;
  }
  return end;
}

/** The indent a line continuing the item at `at` takes: its last continuation line's, else under its text. */
export function continuationIndent(
  lines: readonly string[],
  at: number,
  end: number,
): string {
  if (end > at) return /^\s*/.exec(lines[end]!)![0];
  if (headingPattern.test(lines[at]!)) return "";
  const marker = listItemPattern.exec(lines[at]!);
  return marker ? " ".repeat(marker[0].length) : /^\s*/.exec(lines[at]!)![0];
}

/** The first bold span of a line: the term that names a tagged item. */
function leadTerm(
  line: string,
): { text: string; start: number; end: number } | undefined {
  const match = /\*\*(.+?)\*\*/.exec(line);
  return match
    ? {
        text: match[1]!.trim(),
        start: match.index,
        end: match.index + match[0].length,
      }
    : undefined;
}

/** What names the item a line holds: the slug, and the bold lead term when it is not a heading. */
export interface LineAnchor {
  readonly slug: string;
  readonly heading: boolean;
  readonly term?: { text: string; start: number; end: number };
}

/**
 * The item a line addresses: its heading, else its first bold lead term, else nothing. A table row
 * addresses nothing.
 *
 * Details: `tag` is the tag already read from the line; a heading's text is the heading without the
 * tag, so tagging a heading never changes its slug.
 */
export function lineAnchor(
  raw: string,
  tag?: Pick<RecordTag, "start" | "end">,
): LineAnchor | undefined {
  if (/^\s*\|/.test(raw)) return undefined;
  if (headingPattern.test(raw)) {
    const prefix = /^ {0,3}#{1,6}\s+/.exec(raw)![0].length;
    const before = tag ? raw.slice(prefix, tag.start).trim() : "";
    const text = tag
      ? before === ""
        ? raw.slice(tag.end).trim()
        : before
      : raw.replace(/\s+#+\s*$/, "").slice(prefix).trim();
    return { slug: headingSlug(text), heading: true };
  }
  const term = leadTerm(raw);
  return term
    ? { slug: headingSlug(term.text.replace(/:$/, "")), heading: false, term }
    : undefined;
}

/** A line of a document that holds an item, tagged or not. */
export interface LocatedLine {
  /** 0-based index into the file's `\n`-split lines. */
  readonly index: number;
  readonly raw: string;
  readonly anchor: LineAnchor;
  readonly tag?: RecordTag;
}

/**
 * Every line of a document body whose heading or bold lead term has this slug.
 *
 * When to use: writing a tag onto an item that does not carry one yet; more than one result means
 * the slug is ambiguous and the caller refuses.
 */
export function locateItemLines(source: string, slug: string): LocatedLine[] {
  const lines = source.split("\n").map((line) => line.replace(/\r$/, ""));
  const { bodyStart } = parseFrontmatter(lines);
  const fenced = fencedLines(lines);
  const masked = maskedLines(lines);
  const found: LocatedLine[] = [];
  for (let index = bodyStart; index < lines.length; index += 1) {
    if (fenced[index]) continue;
    const raw = lines[index]!;
    const tag = scanTags(masked[index]!).find((entry) => entry.tag)?.tag;
    const anchor = lineAnchor(raw, tag);
    if (anchor?.slug === slug)
      found.push({ index, raw, anchor, ...(tag === undefined ? {} : { tag }) });
  }
  return found;
}

function itemText(
  line: string,
  tag: RecordTag,
  term?: { start: number; end: number },
): string {
  const cuts = [
    { start: tag.start, end: tag.end },
    ...(term ? [term] : []),
  ].sort((left, right) => right.start - left.start);
  let rest = line.replace(listItemPattern, (marker) =>
    " ".repeat(marker.length),
  );
  for (const cut of cuts) rest = rest.slice(0, cut.start) + rest.slice(cut.end);
  return rest.replace(/^[\s:.–—-]+/, "").trim();
}

/** The H1 of a body, ignoring fenced lines. */
function firstTitle(
  lines: readonly string[],
  fenced: readonly boolean[],
  from: number,
): string | undefined {
  for (let index = from; index < lines.length; index += 1) {
    if (fenced[index]) continue;
    const heading = headingPattern.exec(lines[index]!);
    if (heading?.[1] === "#") return heading[2]!.trim();
  }
  return undefined;
}

/**
 * Parse one Markdown file.
 *
 * Gotchas: a tag outside a heading or a bold lead term, or in a table row, is `TAG_NO_ITEM`; a second
 * tag on the line of one item is `TAG_MULTIPLE_ON_ITEM`; two items with one slug are
 * `ITEM_SLUG_DUPLICATE`; labels are checked against the item's paragraph.
 */
export function parseMarkdownRecord(source: string): {
  readonly model: MarkdownModel;
  readonly findings: readonly MarkdownFinding[];
} {
  const lines = source.split("\n").map((line) => line.replace(/\r$/, ""));
  const { frontmatter, bodyStart, findings: head } = parseFrontmatter(lines);
  const findings: MarkdownFinding[] = [...head];
  const fenced = fencedLines(lines);
  const masked = maskedLines(lines);
  const items: MarkdownItem[] = [];
  const slugs = new Map<string, number>();
  for (let index = bodyStart; index < lines.length; index += 1) {
    if (fenced[index]) continue;
    const raw = lines[index]!;
    const scan = scanTags(masked[index]!);
    for (const problem of scan.flatMap((entry) =>
      entry.problem ? [entry.problem] : [],
    ))
      findings.push({
        code: problem.code,
        line: index + 1,
        message: problem.message,
      });
    const tags = scan.flatMap((entry) => (entry.tag ? [entry.tag] : []));
    const tag = tags[0];
    if (!tag) continue;
    if (tags.length > 1)
      findings.push({
        code: "TAG_MULTIPLE_ON_ITEM",
        line: index + 1,
        message:
          "An item's line holds one tag; keep the current one and write the others as history.",
      });
    const anchor = lineAnchor(raw, tag);
    if (!anchor) {
      findings.push({
        code: "TAG_NO_ITEM",
        line: index + 1,
        message: `Tag [${tag.verb}: …] has nothing to address: put it after a heading or a bold lead term.`,
      });
      continue;
    }
    const { slug, term } = anchor;
    const heading = anchor.heading ? headingPattern.exec(raw) : null;
    const end = paragraphEnd(lines, fenced, index);
    const paragraph = lines.slice(index, end + 1).join("\n");
    const missing = missingLabels(tag, paragraph);
    if (missing.length > 0)
      findings.push({
        code: "TAG_LABEL_MISSING",
        line: index + 1,
        message: `Tag [${tag.verb}: …] needs ${missing.join(" and ")} in its paragraph.`,
      });
    const previous = slugs.get(slug);
    if (previous !== undefined)
      findings.push({
        code: "ITEM_SLUG_DUPLICATE",
        line: index + 1,
        message: `Item slug ${slug} is already used on line ${previous}; use a different term.`,
      });
    else slugs.set(slug, index + 1);
    let sectionEnd: number | undefined;
    if (heading) {
      const level = heading[1]!.length;
      sectionEnd = lines.length;
      for (let next = index + 1; next < lines.length; next += 1) {
        const other = fenced[next]
          ? undefined
          : headingPattern.exec(lines[next]!);
        if (other && other[1]!.length <= level) {
          sectionEnd = next;
          break;
        }
      }
    }
    const first = itemText(raw, tag, term);
    const more = lines
      .slice(index + 1, end + 1)
      .map((line) => line.trim())
      .filter(Boolean);
    items.push({
      slug,
      verb: tag.verb,
      ...(tag.judge === undefined ? {} : { judge: tag.judge }),
      date: tag.date,
      ...(tag.detail === undefined ? {} : { detail: tag.detail }),
      text: [first, ...more].filter(Boolean).join("\n"),
      paragraph,
      line: index + 1,
      paragraphEnd: end + 1,
      ...(sectionEnd === undefined ? {} : { sectionEnd }),
    });
  }
  const title = firstTitle(lines, fenced, bodyStart);
  return {
    model: {
      ...(frontmatter === undefined ? {} : { frontmatter }),
      ...(title === undefined ? {} : { title }),
      items,
    },
    findings,
  };
}

/** The tag in a note or comment, whose whole text is the item. */
export interface NoteTag {
  readonly tag: RecordTag;
  /** The 0-based line of the note's text the tag is on. */
  readonly textLine: number;
}

/**
 * The tags of one note or comment text, and what is wrong with them.
 *
 * Details: a note is one item, so a second tag is `TAG_MULTIPLE_IN_NOTE`; an agent decision needs `Why:`
 * and `Reverse:` and a deferral `Reopen if:` anywhere in the text. Findings carry 0-based text lines.
 */
export function scanNoteTags(text: string): {
  readonly tag?: NoteTag;
  readonly findings: readonly {
    code: string;
    textLine: number;
    message: string;
  }[];
} {
  const lines = text.split("\n");
  const fenced = fencedLines(lines);
  const masked = maskedLines(lines);
  const findings: { code: string; textLine: number; message: string }[] = [];
  let first: NoteTag | undefined;
  lines.forEach((line, textLine) => {
    if (fenced[textLine]) return;
    for (const entry of scanTags(masked[textLine]!)) {
      if (entry.problem)
        findings.push({
          code: entry.problem.code,
          textLine,
          message: entry.problem.message,
        });
      else if (first === undefined) first = { tag: entry.tag, textLine };
      else
        findings.push({
          code: "TAG_MULTIPLE_IN_NOTE",
          textLine,
          message:
            "A note or comment holds one tag; write each decision in its own note.",
        });
    }
  });
  const missing = first ? missingLabels(first.tag, text) : [];
  if (first && missing.length > 0)
    findings.push({
      code: "TAG_LABEL_MISSING",
      textLine: first.textLine,
      message: `Tag [${first.tag.verb}: …] needs ${missing.join(" and ")} in its note.`,
    });
  return { ...(first === undefined ? {} : { tag: first }), findings };
}
