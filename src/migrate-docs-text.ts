import { posix } from "node:path";

import {
  lineAnchor,
  paragraphEnd,
  parseMarkdownRecord,
  scanNoteTags,
} from "./markdown-records.js";
import { fencedLines, maskedLines, slugCharacters, withoutCodeSpans } from "./markdown-scan.js";
import {
  isIsoDate,
  missingLabels,
  renderTag,
  scanTags,
} from "./record-tags.js";
import { decisionLead, proseLinkTokens } from "./workflow-links.js";

/**
 * Text rewrites of `wk migrate docs`: one old-style Markdown file, note or line in, new text and a
 * list of what could not be converted out.
 *
 * When to use: only the migration. Every function here is pure; it never reads a file and never
 * decides whether the project's repository stays valid: the caller checks the whole result.
 *
 * Details: the new text is read back by the same parsers the checker uses ({@link scanTags},
 * {@link parseMarkdownRecord}), so nothing here is a second tag or frontmatter reader. What a rule
 * cannot convert it names in a report with the line and leaves unchanged.
 */

/** Something the migration could not convert: a 1-based line and why. */
export interface LineReport {
  readonly line: number;
  readonly message: string;
}

/** One change the migration made, for the dry-run listing. */
export interface TextEdit {
  readonly kind:
    | "rename"
    | "frontmatter"
    | "title"
    | "status-line"
    | "tag"
    | "link";
  /** 1-based line in the new text, when the edit is on one line. */
  readonly line?: number;
  readonly text: string;
}

const isoDate = String.raw`\d{4}-\d{2}-\d{2}`;
const h1Pattern = /^ {0,3}#\s+(.+?)\s*$/;
const frontmatterOpen = /^\uFEFF?---\s*$/;

/** Whether a file's text opens with a frontmatter fence, so it is already a record or is not ours. */
export function startsWithFrontmatter(source: string): boolean {
  return frontmatterOpen.test(source.split(/\r?\n/, 1)[0] ?? "");
}

/** How a file name carries its date. */
export type StemDate =
  | { readonly form: "suffix"; readonly name: string; readonly date: string }
  | { readonly form: "prefix"; readonly name: string; readonly date: string }
  | { readonly form: "none"; readonly name: string }
  | { readonly form: "nameless" }
  | { readonly form: "middle" };

/**
 * The name and date of a file name without its extension.
 *
 * Details: `rules-2026-11-20` and `2026-11-20-rules` carry one date at an end; a name with its date
 * in the middle (`test-strategy-2026-11-18-r2`) or more than one date is `middle`, which the
 * migration reports and leaves alone; a date with nothing around it (`-2026-11-20`) is `nameless`.
 */
export function parseStem(stem: string): StemDate {
  const dates = stem.match(new RegExp(isoDate, "g")) ?? [];
  if (dates.length === 0) return { form: "none", name: stem };
  const date = dates[0]!;
  if (stem === date || stem === `-${date}` || stem === `${date}-`) return { form: "nameless" };
  if (dates.length > 1 || !isIsoDate(date)) return { form: "middle" };
  const prefix = new RegExp(`^${date}-(.+)$`).exec(stem);
  if (prefix) return { form: "prefix", name: prefix[1]!, date };
  const suffix = new RegExp(`^(.+)-${date}$`).exec(stem);
  if (suffix) return { form: "suffix", name: suffix[1]!, date };
  return { form: "middle" };
}

/** The status a new record starts with when its title does not give one. */
export function defaultStatus(allowed: readonly string[]): string {
  return allowed.includes("proposed") ? "proposed" : allowed[0]!;
}

/**
 * The status a title's trailing parenthetical gives: `(proposed, 2026-11-19)`, `(2026-11-19,
 * proposed)`, `(proposed)`, `(2026-11-17, proposed, ideas only)`.
 *
 * Details: a parenthetical with no status word of the kind is left in the title. The words that are
 * neither the status nor the date stay in the title in a parenthetical of their own.
 */
export function readTitleStatus(
  heading: string,
  allowed: readonly string[],
): { value: string; date?: string; heading: string } | undefined {
  const match = /^(.*?)\s*\(([^()]*)\)\s*$/.exec(heading);
  if (!match || match[1]!.trim() === "") return undefined;
  const parts = match[2]!
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const value = parts.find((part) => allowed.includes(part));
  if (value === undefined) return undefined;
  const date = parts.find((part) => isIsoDate(part));
  const rest = parts.filter((part) => part !== value && part !== date);
  return {
    value,
    ...(date === undefined ? {} : { date }),
    heading: rest.length === 0 ? match[1]! : `${match[1]} (${rest.join(", ")})`,
  };
}

/** One status step of the frontmatter to write. */
export interface WrittenStep {
  readonly value: string;
  readonly judge?: string;
  readonly date: string;
  readonly links: readonly string[];
}

const renderStep = (step: WrittenStep): string =>
  `${step.value}${step.judge === undefined ? "" : ` ${step.judge}`} ${step.date}${step.links.length === 0 ? "" : ` [${step.links.join(", ")}]`}`;

/** The frontmatter block: kind and name, the steps newest first, and the record it supersedes. */
export function frontmatterLines(parts: {
  readonly kind: string;
  readonly name: string;
  readonly steps: readonly WrittenStep[];
  readonly supersedes?: string | undefined;
}): string[] {
  const [current, ...earlier] = parts.steps;
  return [
    "---",
    `${parts.kind} ${parts.name}`,
    ...(current === undefined ? [] : [`status ${renderStep(current)}`]),
    ...earlier.map((step) => `    ${renderStep(step)}`),
    ...(parts.supersedes === undefined ? [] : [`supersedes ${parts.supersedes}`]),
    "---",
  ];
}

const linkToken = String.raw`(?:@[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9][A-Za-z0-9_-]*)*(?:#[${slugCharacters}]+)?|code:[A-Za-z0-9_./-]*[A-Za-z0-9_/-])`;
const priorArt = String.raw`\s*The text below is prior art\.\s*$`;
const actedOn = new RegExp(
  String.raw`^\*\*Status \((${isoDate})\):\*\*\s*acted on:\s*(.+)$`,
);
/** Where one acted-on sentence turns into its next clause: a semicolon, or a comma before a verb. */
const clauseBreak =
  /\s*;\s*|\s*,\s*(?:then\s+)?(?=(?:accepted|built by|merged as|decided|adopted as|applied for|folded into|superseded by)\b)/;
const userAccepted = new RegExp(
  String.raw`^accepted as\b[^()]*\((?:the )?user,\s*(${isoDate})\)$`,
);
const linkClause =
  /^(?:accepted and )?(?:adopted as|folded into|merged as|decided by|decided in|built by|applied for)\s+(.+)$/;
const supersededClause = /^superseded by\s+(\S+?)(?:\s+and\s+(.+))?$/;
const userSuffix = new RegExp(String.raw`\s*\((?:the )?user,\s*(${isoDate})\)\s*$`);
/** A Markdown file name written in plain text, not inside a link. */
const bareFileName = /(?<![\w/.:-])[\w][\w.-]*\.md(?![\w])/g;
const statusStart = /^\s*(?:\*\*Status\b|Status:)/;

/** What the migration needs to know about the rest of the repository. */
export interface DocumentWorld {
  readonly kind: string;
  readonly name: string;
  /** The kind's status values; undefined for a living kind. */
  readonly allowed: readonly string[] | undefined;
  /** The date in the file name, when it has one. */
  readonly fileDate: string | undefined;
  /** The address of the migrated document that a `code:` path link names. */
  readonly addressOfPath: (path: string) => string | undefined;
  /** The address of the document a "superseded by" target names. */
  readonly successorOf: (target: string) => string | undefined;
  /** Where relative Markdown links are resolved from, and what the renamed files are now called. */
  readonly directory: string;
  readonly renamed: ReadonlyMap<string, string>;
  /** Whether a repository-relative path exists; links to ones that do not are reported. */
  readonly exists: (path: string) => boolean;
  /** Whether bold-term decision markers are converted. */
  readonly markers: boolean;
}

/** One migrated document, before its frontmatter is written. */
export interface DocumentConversion {
  readonly steps: readonly WrittenStep[];
  readonly body: string;
  readonly reports: readonly LineReport[];
  readonly edits: readonly TextEdit[];
  /** The address of the document this one is superseded by, when its Status line said so. */
  readonly supersededBy?: string;
  /** Why the file cannot be migrated at all. */
  readonly failure?: string;
}

/** The paragraphs of a document: runs of lines that are neither blank nor fenced. */
function paragraphsOf(
  lines: readonly string[],
  fenced: readonly boolean[],
): { start: number; end: number }[] {
  const found: { start: number; end: number }[] = [];
  lines.forEach((line, index) => {
    if (fenced[index] || line.trim() === "") return;
    const last = found.at(-1);
    if (last?.end === index - 1) last.end = index;
    else found.push({ start: index, end: index });
  });
  return found;
}

/** The record and `code:` link tokens of a text. */
const linkTokens = (text: string): string[] =>
  text.match(new RegExp(linkToken, "gu")) ?? [];

/** `code:PATH` links of one line replaced by the address of the document at PATH. */
export function rewriteCodeLinks(
  line: string,
  addressOf: (path: string) => string | undefined,
): { text: string; replaced: string[]; anchored: string[] } {
  let text = line;
  const replaced: string[] = [];
  const anchored: string[] = [];
  for (const token of proseLinkTokens(line)
    .filter(({ kind }) => kind === "code")
    .reverse()) {
    const path = /^code:([^#:?]+)/.exec(token.text)?.[1];
    const address = path === undefined ? undefined : addressOf(path);
    if (address === undefined) continue;
    if (token.text !== `code:${path}`) {
      anchored.push(token.text);
      continue;
    }
    text = text.slice(0, token.start) + address + text.slice(token.end);
    replaced.push(`${token.text} -> ${address}`);
  }
  return { text, replaced: replaced.reverse(), anchored: anchored.reverse() };
}

/** The relative Markdown link targets of one line: the written target and what it points at. */
export function relativeLinks(
  line: string,
  directory: string,
): { written: string; target: string; fragment: string }[] {
  return [...withoutCodeSpans(line).matchAll(/\]\(([^)\s]+)\)/g)].flatMap(
    (match) => {
      const written = match[1]!;
      const [path = "", ...fragment] = written.split("#");
      if (path === "" || /^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("/"))
        return [];
      return [
        {
          written,
          target: posix.normalize(posix.join(directory, path)),
          fragment: fragment.length === 0 ? "" : `#${fragment.join("#")}`,
        },
      ];
    },
  );
}

/** Relative links to a renamed file get its new path; one to a missing file is reported. */
function rewriteRelativeLinks(
  line: string,
  world: DocumentWorld,
): { text: string; rewritten: string[]; missing: string[] } {
  let text = line;
  const rewritten: string[] = [];
  const missing: string[] = [];
  for (const link of relativeLinks(line, world.directory)) {
    const renamed = world.renamed.get(link.target);
    if (renamed !== undefined) {
      const relative = posix.relative(world.directory, renamed);
      const next = `${link.written.startsWith("./") ? "./" : ""}${relative}${link.fragment}`;
      text = text.replace(`](${link.written})`, `](${next})`);
      rewritten.push(`${link.written} -> ${next}`);
    } else if (!world.exists(link.target)) missing.push(link.written);
  }
  return { text, rewritten, missing };
}

/** The judge a decision marker names, as a tag judge. */
function markerJudge(head: string): string {
  if (/^(?:the )?user$/.test(head)) return "user";
  if (head.startsWith("orchestrator"))
    return `agent orchestrator${/delegated/.test(head) ? " delegated by the user" : ""}`;
  const role = head.replace(/^agent:?\s*/, "").trim().replace(/\s+/g, " ");
  return role === "" ? "agent" : `agent ${role}`;
}

const markerPattern =
  /\(((?:the )?user|agent(?::\s*[^,()]+)?|orchestrator(?:,\s*delegated by the user)?)(?:\s*,\s*([^()]*))?\)/g;
const markerRest = new RegExp(String.raw`^(${isoDate})(?:\s*[:,]\s*(.+))?$`);
/** A bold block marker such as `**Decided (the user, 2026-11-17):**`, which heads a list of decisions. */
const blockMarker = /^\s*(?:[-*+]\s+)?\*\*(?:Decided|Decision)\s*\([^)]*\)\s*:?\*\*/;

const quoted = (text: string): string =>
  `"${text.length > 100 ? `${text.slice(0, 97)}...` : text}"`;

/**
 * The Status paragraph at `start..end`, converted to status steps when it reads as one.
 *
 * Details: `**Status (D):** acted on: …` is read clause by clause (clauses end at `;` or at a comma
 * before another verb). `superseded by NAME` gives `superseded D` and the successor's `supersedes`;
 * `adopted as`, `folded into`, `merged as`, `decided by`, `decided in`, `built by` or `applied for`
 * followed by words that hold links (`@` or `code:` links, or the names of migrated files) gives
 * `merged D [links]`; `accepted as WORDS (the user, D2)` or a trailing `(the user, D2)` adds an
 * `accepted user D2` step. A sentence with any other clause is not converted, and the report
 * quotes it.
 */
function readStatusParagraph(
  text: string,
  world: DocumentWorld,
  base: WrittenStep,
):
  | {
      readonly steps: readonly WrittenStep[];
      readonly supersededBy?: string;
    }
  | { readonly refused: string } {
  const allowed = world.allowed;
  if (allowed === undefined)
    return { refused: "a Status line on a kind with no status; left in place" };
  const match = actedOn.exec(text);
  if (!match)
    return { refused: `a Status line it does not read (${quoted(text)}); left in place` };
  const date = match[1]!;
  if (!isIsoDate(date) || date < base.date)
    return { refused: `the Status date ${date} is before the first status; left in place` };
  const sentence = match[2]!
    .replace(new RegExp(priorArt), "")
    .trim()
    .replace(/\.$/, "");
  const unread = {
    refused: `an acted-on sentence it does not read (${quoted(sentence)}); left in place`,
  };
  const links: string[] = [];
  let user: string | undefined;
  let successor: string | undefined;
  const clauses = sentence
    .split(/\s+/)
    .map((word) => rewriteCodeLinks(word, world.addressOfPath).text)
    .join(" ")
    .split(clauseBreak)
    .map((clause) => clause.trim())
    .filter(Boolean);
  for (const clause of clauses) {
    const accepted = userAccepted.exec(clause);
    if (accepted) {
      user = accepted[1]!;
      continue;
    }
    const next = supersededClause.exec(clause);
    if (next) {
      const target = next[1]!.replace(/[.,]$/, "").replace(/\.md$/, "");
      successor = world.successorOf(target);
      if (successor === undefined)
        return { refused: `superseded by ${target}, which is not a record of this run; left in place` };
      links.push(...linkTokens(next[2] ?? ""));
      continue;
    }
    const adopted = linkClause.exec(clause);
    if (!adopted) return unread;
    let words = adopted[1]!;
    const trailing = userSuffix.exec(words);
    if (trailing) {
      user = trailing[1]!;
      words = words.slice(0, trailing.index);
    }
    const named = (words.replace(new RegExp(linkToken, "gu"), " ").match(bareFileName) ?? []).flatMap(
      (file) => world.successorOf(file.replace(/\.md$/, "")) ?? [],
    );
    const found = [...linkTokens(words), ...named];
    if (found.length === 0) return unread;
    links.push(...found);
  }
  const top: WrittenStep | undefined =
    successor !== undefined
      ? { value: "superseded", date, links }
      : links.length > 0
        ? { value: "merged", date, links }
        : undefined;
  if (top === undefined && user === undefined) return unread;
  if (top !== undefined && !allowed.includes(top.value))
    return { refused: `${world.kind} has no ${top.value} status; left in place` };
  if (user !== undefined && (!allowed.includes("accepted") || user > date || user < base.date))
    return { refused: "the user's decision date does not fit the status order; left in place" };
  return {
    steps: [
      ...(top === undefined ? [] : [top]),
      ...(user === undefined ? [] : [{ value: "accepted", judge: "user", date: user, links: [] }]),
      base,
    ],
    ...(successor === undefined ? {} : { supersededBy: successor }),
  };
}

/**
 * Convert one old-style Markdown file: its status, its decision markers and its links.
 *
 * Details: the title's parenthetical or the Status line gives the status steps; a document with no
 * date anywhere, or whose result does not read back clean, is a `failure` and is left alone. The body
 * keeps every line it does not convert, in order; a Status line that converts is removed with one
 * blank line beside it.
 */
export function convertDocument(
  source: string,
  world: DocumentWorld,
): DocumentConversion {
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const lines = source.split(/\r?\n/);
  const fenced = fencedLines(lines);
  const maskedAll = maskedLines(lines);
  const reports = new Map<number, string[]>();
  const edits = new Map<number, TextEdit[]>();
  const removed = new Set<number>();
  const report = (index: number, message: string) =>
    reports.set(index, [...(reports.get(index) ?? []), message]);
  const edit = (index: number, change: Omit<TextEdit, "line">) =>
    edits.set(index, [...(edits.get(index) ?? []), { ...change, line: 0 }]);

  const titleAt = lines.findIndex(
    (line, index) => !fenced[index] && h1Pattern.test(line),
  );
  const allowed = world.allowed;
  let steps: WrittenStep[] = [];
  let base: WrittenStep | undefined;
  if (allowed !== undefined) {
    const title =
      titleAt < 0 ? undefined : readTitleStatus(h1Pattern.exec(lines[titleAt]!)![1]!, allowed);
    const date = title?.date ?? world.fileDate;
    if (date === undefined)
      return {
        steps: [],
        body: source,
        reports: [],
        edits: [],
        failure:
          "no date for its status: put one in the file name or the title, e.g. (proposed, 2026-11-19)",
      };
    base = { value: title?.value ?? defaultStatus(allowed), date, links: [] };
    steps = [base];
    if (title !== undefined && titleAt >= 0) {
      lines[titleAt] = lines[titleAt]!.replace(/^( {0,3}#\s+).*$/, `$1${title.heading}`);
      edit(titleAt, { kind: "title", text: `title: ${title.heading}` });
    }
  }

  const statusLines = new Set<number>();
  let supersededBy: string | undefined;
  let converted = false;
  for (const { start, end } of paragraphsOf(lines, fenced)) {
    if (!statusStart.test(lines[start]!)) continue;
    for (let index = start; index <= end; index += 1) statusLines.add(index);
    const text = lines
      .slice(start, end + 1)
      .map((line) => line.trim())
      .join(" ");
    const read =
      base === undefined || converted
        ? { refused: `a Status line it does not read (${quoted(text)}); left in place` }
        : readStatusParagraph(text, world, base);
    if ("refused" in read) {
      report(start, read.refused);
      continue;
    }
    converted = true;
    steps = [...read.steps];
    supersededBy = read.supersededBy;
    for (let index = start; index <= end; index += 1) removed.add(index);
    if (lines[end + 1]?.trim() === "") removed.add(end + 1);
    else if (start > 0 && lines[start - 1]!.trim() === "") removed.add(start - 1);
    edit(start, {
      kind: "status-line",
      text: `status: ${renderStep(steps[0]!)} (the Status line is removed)`,
    });
  }

  const used = new Set(
    parseMarkdownRecord(source).model.items.map(({ slug }) => slug),
  );
  const plain = lines.map((line) => line);
  lines.forEach((raw, index) => {
    if (fenced[index] || statusLines.has(index) || index === titleAt) return;
    if (decisionLead.test(raw)) {
      report(
        index,
        "a Decision (judge, date): lead-in in a document; tag it by hand with a bold term and [decided: …]",
      );
      return;
    }
    if (blockMarker.test(raw)) {
      report(
        index,
        "a bold block decision marker heads several items; tag each item by hand with a bold term and [decided: …]",
      );
      return;
    }
    const masked = maskedAll[index]!;
    const found = [...masked.matchAll(markerPattern)];
    if (found.length === 0) return;
    const anchor = lineAnchor(raw);
    const rest = (match: RegExpMatchArray) =>
      match[2] === undefined ? undefined : markerRest.exec(match[2].trim());
    if (found.length > 1) {
      if (found.some((match) => rest(match) !== undefined))
        report(index, "several decision markers on one line; tag it by hand");
      return;
    }
    const match = found[0]!;
    const parts = rest(match);
    if (parts === null || parts === undefined || !isIsoDate(parts[1]!)) {
      if (anchor?.term) {
        const written = match[2]?.split(/[,:;]/)[0]?.trim();
        report(
          index,
          written === undefined
            ? "a decision marker with no date; left in place"
            : `a decision marker whose date ${quoted(written)} is not a date; left in place`,
        );
      }
      return;
    }
    if (!anchor) {
      report(index, "a decision marker on a line with no bold lead term or heading; left in place");
      return;
    }
    const term = anchor.term;
    if (term && match.index >= term.start && match.index < term.end) {
      report(index, "a decision marker inside the bold lead term; left in place");
      return;
    }
    if (!world.markers) {
      report(index, "a decision marker left in place");
      return;
    }
    const judge = markerJudge(match[1]!);
    const tag = {
      verb: "decided" as const,
      judge,
      date: parts[1]!,
      ...(parts[2] === undefined ? {} : { detail: parts[2].trim() }),
    };
    const next =
      raw.slice(0, match.index) + renderTag(tag) + raw.slice(match.index + match[0].length);
    const slug = lineAnchor(
      next,
      scanTags(withoutCodeSpans(next)).find((entry) => entry.tag)?.tag,
    )?.slug;
    if (slug !== undefined && used.has(slug)) {
      report(index, `the item slug #${slug} is already used; left in place`);
      return;
    }
    const paragraph = plain
      .slice(index, paragraphEnd(plain, fenced, index) + 1)
      .join("\n");
    const missing = missingLabels(tag, paragraph);
    if (missing.length > 0) {
      report(index, `an agent decision needs ${missing.join(" and ")} in its paragraph; left in place`);
      return;
    }
    if (slug !== undefined) used.add(slug);
    lines[index] = next;
    edit(index, { kind: "tag", text: next.trim() });
  });

  const bodyLines: string[] = [];
  const bodyReports: LineReport[] = [];
  const bodyEdits: TextEdit[] = [];
  lines.forEach((line, index) => {
    if (removed.has(index)) {
      for (const { line: _line, ...change } of edits.get(index) ?? [])
        bodyEdits.push(change);
      return;
    }
    let text = line;
    if (!fenced[index]) {
      const codes = rewriteCodeLinks(text, world.addressOfPath);
      const relative = rewriteRelativeLinks(codes.text, world);
      text = relative.text;
      const at = bodyLines.length + 1;
      for (const replaced of [...codes.replaced, ...relative.rewritten])
        bodyEdits.push({ kind: "link", line: at, text: replaced });
      for (const anchored of codes.anchored)
        bodyReports.push({ line: at, message: `${anchored} has an anchor; left as a code link` });
      for (const missing of relative.missing)
        bodyReports.push({ line: at, message: `a link to the missing file ${missing}` });
    }
    bodyLines.push(text);
    const at = bodyLines.length;
    for (const message of reports.get(index) ?? []) bodyReports.push({ line: at, message });
    for (const change of edits.get(index) ?? []) bodyEdits.push({ ...change, line: at });
  });
  return {
    steps,
    body: bodyLines.join(eol),
    reports: bodyReports,
    edits: bodyEdits,
    ...(supersededBy === undefined ? {} : { supersededBy }),
  };
}

/** One tagged conversion of a note or comment, found by its lead-in line. */
export interface NoteDecisionEdit {
  /** 1-based physical line of the lead-in. */
  readonly line: number;
  readonly text: string;
}

/**
 * The `Decision (judge, date): …` lead-in of one `.log` note or `.task` comment, as a tag.
 *
 * Details: one decision per note converts; a note with several, a note that already holds a tag, an
 * agent decision without `Why:` and `Reverse:`, or a date that is not on the calendar is reported and
 * left alone. `lines` are the physical lines of the note's text.
 */
export function convertNoteDecision(
  text: string,
  lines: readonly number[],
  physical: (line: number) => string | undefined,
): { edit?: NoteDecisionEdit; report?: LineReport } {
  const textLines = text.split("\n");
  const fenced = fencedLines(textLines);
  const leads = textLines.flatMap((line, index) =>
    !fenced[index] && decisionLead.test(line) ? [index] : [],
  );
  if (leads.length === 0) return {};
  const at = (index: number) => lines[index] ?? 1;
  const first = leads[0]!;
  if (leads.length > 1)
    return { report: { line: at(first), message: "a note with several decisions; split it into one note each" } };
  const lead = decisionLead.exec(textLines[first]!)!;
  const date = lead[2]!.trim();
  if (!isIsoDate(date))
    return { report: { line: at(first), message: `the decision date ${date} is not a date; left in place` } };
  if (scanNoteTags(text).tag !== undefined)
    return { report: { line: at(first), message: "a note that already holds a tag; left in place" } };
  const tag = { verb: "decided" as const, judge: lead[1]!, date };
  const missing = missingLabels(tag, text);
  if (missing.length > 0)
    return {
      report: {
        line: at(first),
        message: `an agent decision needs ${missing.join(" and ")} in its note; left in place`,
      },
    };
  const original = physical(at(first));
  const written = original === undefined ? undefined : decisionLead.exec(original);
  if (original === undefined || written === null || written === undefined)
    return { report: { line: at(first), message: "its lead-in line could not be located; left in place" } };
  const indent = /^\s*/.exec(original)![0];
  const rest = written[3]!.trim();
  return {
    edit: {
      line: at(first),
      text: `${indent}${renderTag(tag)}${rest === "" ? "" : ` ${rest}`}`,
    },
  };
}
