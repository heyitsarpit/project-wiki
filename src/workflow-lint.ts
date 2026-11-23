import { extname, resolve } from "node:path";

import { parsePlan } from "./workflow-artifacts.js";
import {
  assertRepositorySourceSnapshot,
  captureRepositorySourceSnapshot,
} from "./repository-discovery.js";
import { withRepositoryLock } from "./repository-lock.js";
import { markdownTableRows } from "./markdown-table-formatter.js";
import { parseMarkdownRecord } from "./markdown-records.js";
import { fencedLines, maskedLines } from "./markdown-scan.js";
import { scanTags, tagVerbs } from "./record-tags.js";
import { decisionLead } from "./workflow-links.js";
import { RECORDS_DIR } from "./records-dir.js";
import { rewordedUserDecisionsByFile } from "./record-git-history.js";
import { checkRepositoryWithSourceSnapshot } from "./checked-repository.js";
import { linkedLintFindings } from "./workflow-lint-links.js";

export interface WorkflowLintFinding {
  readonly code:
    | "PLAN_DECISION_WITHOUT_REASON"
    | "PLAN_SESSION_RESIDUE"
    | "PLAN_OBJECT_ORDER"
    | "MARKDOWN_TABLE_LONG_CELL"
    | "LINE_TOO_LONG"
    | "LINK_ITEM_IDS_AFTER_RECORD"
    | "TAG_NEAR_MISS"
    | "DECISION_LEAD_IN"
    | "STATUS_ITEMS_MISMATCH"
    | "STATUS_IN_BODY"
    | "USER_DECISION_REWORDED"
    | "STATUS_DRIFT"
    | "RECORD_DESCRIPTION_MISSING"
    | "QUESTION_MAYBE_ANSWERED"
    | "SEAM_UNMATCHED"
    | "SEAM_UNUSED"
    | "SEAM_NOT_MARKDOWN"
    | "TAG_NO_ITEM";
  /** `info` findings are shown but never fail `--strict`; absent means a finding to fix. */
  readonly severity?: "info";
  readonly file: string;
  readonly line: number;
  readonly message: string;
  /** The part of `message` that differs between findings of one code, when the rest is the same text. */
  readonly detail?: string;
}

/**
 * The text a code's findings share, for the codes that give a `detail`: text output prints it once under
 * the code and each row only its location and detail.
 */
export const lintExplanations: Partial<
  Record<WorkflowLintFinding["code"], string>
> = {
  MARKDOWN_TABLE_LONG_CELL: `a table cell over 60 characters usually reads better as a list; table rows are exempt from the line-length limit, so width alone is not a finding.`,
  LINE_TOO_LONG: "a line over 120 characters; shorten it, or run the formatter if it wraps it.",
  LINK_ITEM_IDS_AFTER_RECORD:
    "item ids written as plain words after a link link nothing; write the whole item id.",
};

export interface WorkflowLintSource {
  readonly path: string;
  readonly content: string;
}

/** A table cell longer than this usually holds a sentence that reads better as a list. */
const markdownTableCellLimit = 60;

const planSessionResiduePatterns = [
  { label: "User answer", pattern: /\buser answer\b/iu },
  { label: "User direction", pattern: /\buser direction\b/iu },
  { label: "round <number>", pattern: /\bround\s+\d+\b/iu },
  { label: "as discussed", pattern: /\bas discussed\b/iu },
  { label: "per your request", pattern: /\bper your request\b/iu },
] as const;

/** The line length `wk format` wraps records to. */
const recordLineLimit = 120;

/**
 * A Plan or Spec link, optionally to an item, followed by item ids written as
 * plain words: `@spec.Restore (R3)`, `@plan.Testing.O1 to O4`, `@plan.Pending D8`.
 * Only the link counts as a link, so the ids link nothing.
 */
const itemIdsAfterLink =
  /(@(?:spec|plan)\.[A-Za-z][A-Za-z0-9_-]*)(\.[A-Z]\d+)?(?:\s+\(|\s+to\s+|\s+and\s+|,\s+|\s+)([A-OQ-Z]\d+)\b/gu;

function recordStyleFindings(
  path: string,
  content: string,
): WorkflowLintFinding[] {
  const findings: WorkflowLintFinding[] = [];
  const lines = content.split(/\r\n|\r|\n/u);
  for (const [index, line] of lines.entries()) {
    if (line.length > recordLineLimit)
      findings.push({
        code: "LINE_TOO_LONG",
        file: path,
        line: index + 1,
        message: `Line is ${line.length} characters long; records wrap at ${recordLineLimit}; shorten it, or run the formatter if it wraps it.`,
        detail: `${line.length} chars`,
      });
    for (const match of line.matchAll(itemIdsAfterLink)) {
      const [, record, item = "", id] = match as unknown as [
        string,
        string,
        string | undefined,
        string,
      ];
      findings.push({
        code: "LINK_ITEM_IDS_AFTER_RECORD",
        file: path,
        line: index + 1,
        message: `${record}${item} is followed by ${id}, which links nothing; write ${record}.${id}.`,
        detail: `${record}${item} then ${id}: write ${record}.${id}`,
      });
    }
  }
  return findings;
}

/** The old body line that recorded a document's status: `**Status (2026-11-20):** acted on: …`. */
const statusInBody = /^\s*\*\*Status \([^)]*\):\*\*/;

/** A bracket that starts like a tag (a known verb, then `:` or a space) and holds a date-shaped word. */
const tagNearMiss = new RegExp(
  `\\[(?:${tagVerbs.join("|")})[:\\s][^\\[\\]\\n]*?\\d{1,4}[-/.]\\d{1,2}[-/.]\\d{1,4}[^\\[\\]\\n]*\\]`,
  "g",
);

/**
 * Tags that were almost written and the old `Decision (judge, date):` lead-in, in one record text.
 *
 * Details: a near miss is reported only where no tag or tag error was read, so a valid tag, and a
 * tag with an impossible date that `wk check` already reports, are left alone. Fenced lines and code
 * spans are skipped. A `.md` file is also checked for a document status that lags its items and for
 * a `**Status (date):**` line left in its body.
 */
function tagFindings(path: string, content: string): WorkflowLintFinding[] {
  const findings: WorkflowLintFinding[] = [];
  const lines = content.split(/\r\n|\r|\n/u);
  const markdown = extname(path) === ".md";
  const fenced = markdown ? fencedLines(lines) : lines.map(() => false);
  const masked = maskedLines(lines);
  lines.forEach((line, index) => {
    if (fenced[index]) return;
    if (decisionLead.test(line))
      findings.push({
        code: "DECISION_LEAD_IN",
        file: path,
        line: index + 1,
        message:
          "The Decision (judge, date): lead-in is the old spelling; write a [decided: judge date] tag (wk migrate docs converts it).",
      });
    if (!markdown) return;
    if (statusInBody.test(line))
      findings.push({
        code: "STATUS_IN_BODY",
        file: path,
        line: index + 1,
        message:
          "A Status (date): line in the body is the old way to record status; write a status step in the frontmatter (wk edit --status).",
      });
    const prose = masked[index]!;
    const read = scanTags(prose);
    for (const match of prose.matchAll(tagNearMiss)) {
      const end = match.index + match[0].length;
      if (
        prose[end] === "(" ||
        read.some(({ tag, problem }) => (tag ?? problem)!.start === match.index)
      )
        continue;
      findings.push({
        code: "TAG_NEAR_MISS",
        file: path,
        line: index + 1,
        message: `${match[0]} looks like a tag but is not one; write [verb: judge YYYY-MM-DD].`,
      });
    }
  });
  if (markdown) {
    const { model } = parseMarkdownRecord(content);
    const status = model.frontmatter?.status;
    if (
      status?.value === "proposed" &&
      model.items.length > 0 &&
      model.items.every(({ verb }) => verb === "accepted" || verb === "decided")
    )
      findings.push({
        code: "STATUS_ITEMS_MISMATCH",
        file: path,
        line: status.line,
        message:
          "Every tagged item is accepted or decided, but the document is still proposed; update its status.",
      });
  }
  return findings;
}

function planFindings(path: string, content: string): WorkflowLintFinding[] {
  const { model } = parsePlan(content, path);
  const findings: WorkflowLintFinding[] = [];

  for (const decision of model.decisions) {
    if (!decision.description?.trim())
      findings.push({
        code: "PLAN_DECISION_WITHOUT_REASON",
        file: path,
        line: decision.line,
        message: `Decision ${decision.id} has no description explaining its reason.`,
      });
  }

  const objects = [
    model.outcomes,
    model.decisions,
    model.constraints,
    model.questions,
    model.verification,
  ];
  for (const group of objects) {
    let previous: { readonly id: string; readonly number: bigint } | undefined;
    for (const object of group) {
      const numericId = /\d+$/.exec(object.id)?.[0];
      if (numericId === undefined) continue;
      const number = BigInt(numericId);
      if (previous && number <= previous.number) {
        findings.push({
          code: "PLAN_OBJECT_ORDER",
          file: path,
          line: object.line,
          message: `${object.id} follows ${previous.id}; Plan object IDs must be in ascending numeric order by kind.`,
        });
      }
      previous = { id: object.id, number };
    }
  }

  const lines = content.split(/\r\n|\r|\n/u);
  for (let index = 0; index < lines.length; index += 1) {
    const matches = planSessionResiduePatterns
      .filter(({ pattern }) => pattern.test(lines[index]!))
      .map(({ label }) => label);
    if (matches.length)
      findings.push({
        code: "PLAN_SESSION_RESIDUE",
        file: path,
        line: index + 1,
        message: `Plan text contains session residue: ${matches.join(", ")}.`,
      });
  }

  return findings;
}

/** Lint Plan records and workflow Markdown from one captured source set. */
export function lintWorkflowSources(
  sources: readonly WorkflowLintSource[],
): readonly WorkflowLintFinding[] {
  const findings: WorkflowLintFinding[] = [];
  for (const { path, content } of sources) {
    if (path.startsWith(`${RECORDS_DIR}/plans/`) && extname(path) === ".plan") {
      findings.push(...planFindings(path, content));
    }
    if (
      path.startsWith(`${RECORDS_DIR}/`) &&
      [".plan", ".task", ".spec"].includes(extname(path))
    )
      findings.push(...recordStyleFindings(path, content));
    if (
      path.startsWith(`${RECORDS_DIR}/`) &&
      [".md", ".log", ".task"].includes(extname(path))
    )
      findings.push(...tagFindings(path, content));
    if (path.startsWith(`${RECORDS_DIR}/`) && extname(path) === ".md") {
      for (const row of markdownTableRows(content)) {
        const longest = Math.max(0, ...row.cells.map((cell) => cell.length));
        if (longest <= markdownTableCellLimit) continue;
        findings.push({
          code: "MARKDOWN_TABLE_LONG_CELL",
          file: path,
          line: row.line,
          message: `Markdown table cell is ${longest} characters long; content longer than ${markdownTableCellLimit} characters usually reads better as a list. Table rows are exempt from the line-length limit, so width alone is not a finding.`,
          detail: `${longest} chars`,
        });
      }
    }
  }
  return sortFindings(findings);
}

/**
 * User decisions reworded without a new decision, from git.
 *
 * Details: a Markdown record whose `decided: user` item has different text in the working tree than at
 * HEAD, or at HEAD than at the commit before it, while its tag date is the same. Outside a git
 * repository there is nothing to compare, so there are no findings.
 */
async function rewordedDecisionFindings(
  root: string,
  sources: readonly WorkflowLintSource[],
): Promise<WorkflowLintFinding[]> {
  const markdown = sources.filter(
    ({ path }) => path.startsWith(`${RECORDS_DIR}/`) && extname(path) === ".md",
  );
  const reworded = await rewordedUserDecisionsByFile(root, markdown);
  return markdown.flatMap(({ path }) =>
    (reworded.get(path) ?? []).map(
      (line): WorkflowLintFinding => ({
        code: "USER_DECISION_REWORDED",
        file: path,
        line,
        message:
          "A user decision was reworded without a new decision; give it a new tag date, or restore the text.",
      }),
    ),
  );
}

function sortFindings(
  findings: readonly WorkflowLintFinding[],
): WorkflowLintFinding[] {
  return [...findings].sort(
    (left, right) =>
      left.file.localeCompare(right.file) ||
      left.line - right.line ||
      left.code.localeCompare(right.code),
  );
}

/** Read-only advisory checks over one repository snapshot. */
export function lintWorkflowRepository(
  rootDirectory: string,
): Promise<readonly WorkflowLintFinding[]> {
  const root = resolve(rootDirectory);
  return withRepositoryLock(root, async () => {
    const snapshot = await captureRepositorySourceSnapshot(root);
    const sources = snapshot.files.map(({ path }) => ({
      path,
      content: snapshot.contents.get(path)!,
    }));
    const { discovery } = await checkRepositoryWithSourceSnapshot(root, snapshot);
    const findings = [
      ...lintWorkflowSources(sources),
      ...(await rewordedDecisionFindings(root, sources)),
      ...linkedLintFindings(discovery, snapshot.contents),
    ];
    await assertRepositorySourceSnapshot(root, snapshot);
    return sortFindings(findings);
  });
}
