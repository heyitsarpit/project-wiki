import { extname, resolve } from "node:path";

import { parsePlan } from "./workflow-artifacts.js";
import {
  assertRepositorySourceSnapshot,
  captureRepositorySourceSnapshot,
} from "./repository-discovery.js";
import { withRepositoryLock } from "./repository-lock.js";
import { markdownTableRows } from "./markdown-table-formatter.js";
import { RECORDS_DIR } from "./records-dir.js";

export interface WorkflowLintFinding {
  readonly code:
    | "PLAN_DECISION_WITHOUT_REASON"
    | "PLAN_SESSION_RESIDUE"
    | "PLAN_OBJECT_ORDER"
    | "MARKDOWN_TABLE_LONG_CELL"
    | "LINE_TOO_LONG"
    | "LINK_ITEM_IDS_AFTER_RECORD";
  readonly file: string;
  readonly line: number;
  readonly message: string;
}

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
      });
    }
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
    if (path.startsWith(`${RECORDS_DIR}/`) && extname(path) === ".md") {
      for (const row of markdownTableRows(content)) {
        const longest = Math.max(0, ...row.cells.map((cell) => cell.length));
        if (longest <= markdownTableCellLimit) continue;
        findings.push({
          code: "MARKDOWN_TABLE_LONG_CELL",
          file: path,
          line: row.line,
          message: `Markdown table cell is ${longest} characters long; content longer than ${markdownTableCellLimit} characters usually reads better as a list. Table rows are exempt from the line-length limit, so width alone is not a finding.`,
        });
      }
    }
  }
  return findings.sort(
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
    const findings = lintWorkflowSources(
      snapshot.files.map(({ path }) => ({
        path,
        content: snapshot.contents.get(path)!,
      })),
    );
    await assertRepositorySourceSnapshot(root, snapshot);
    return findings;
  });
}
