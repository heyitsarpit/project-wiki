import { extname } from "node:path";

import {
  documentsOf,
  type RepositoryDiscovery,
} from "./repository-discovery.js";
import { localDate } from "./local-date.js";
import { fencedLines } from "./markdown-scan.js";
import { documentAddress, documentItems } from "./workflow-documents.js";
import { proseEntries, workflowLinks } from "./workflow-links.js";
import { proseFieldItems } from "./workflow-prose-items.js";
import type { WorkflowLintFinding } from "./workflow-lint.js";

/**
 * Advisory findings that read across records: status drift, questions that may be answered, and seams
 * between documents.
 *
 * When to use: `wk lint`. They need the link index and every record at once, so they run on one
 * discovery rather than on one file's text.
 */

type Contents = ReadonlyMap<string, string>;

const unsettled = /\buntil\b.*\bsettled\b|\bopen\b|\bwaits? on\b/iu;

const documentTarget = (target: string): string => target.split("#")[0]!;

const claimWord = /\b(?:built|merged|accepted)\b/giu;
const negator = /\b(?:not|never|until|yet|unless)\b/iu;
const waiting = /\b(?:waits|pending|owed)\b/iu;

/**
 * Whether a line says the work was built, merged or accepted.
 *
 * Details: a claim word does not count when a negator (not, never, until, yet, unless) comes before it in
 * its sentence, or the sentence says it waits, is pending or is owed.
 */
function saysBuilt(line: string): boolean {
  return line.split(/(?<=[.;!?])\s+/u).some((sentence) => {
    if (waiting.test(sentence)) return false;
    for (const match of sentence.matchAll(claimWord))
      if (!negator.test(sentence.slice(0, match.index))) return true;
    return false;
  });
}

const isWorkRecord = (path: string): boolean =>
  [".task", ".plan", ".spec"].includes(extname(path));

/**
 * `STATUS_DRIFT`: a record still `proposed` that the work says it moved past.
 *
 * Details: two signals only. A Task, Plan or Spec line that links the record and says built, merged
 * or accepted; and another record's `supersedes` line naming it. The finding sits on the status line.
 */
function statusDrift(
  discovery: RepositoryDiscovery,
  contents: Contents,
): WorkflowLintFinding[] {
  const proposed = new Map(
    documentsOf(discovery).flatMap((artifact) => {
      const status = artifact.model.frontmatter?.status;
      return status?.value === "proposed"
        ? [
            [
              documentAddress(artifact),
              { path: artifact.path, line: status.line },
            ] as const,
          ]
        : [];
    }),
  );
  const reasons = new Map<string, string>();
  for (const artifact of documentsOf(discovery)) {
    const target = artifact.model.frontmatter?.supersedes?.target;
    if (target !== undefined && proposed.has(target) && !reasons.has(target))
      reasons.set(
        target,
        `${documentAddress(artifact)} supersedes it (${artifact.path}:${artifact.model.frontmatter!.supersedes!.line}); mark it superseded.`,
      );
  }
  for (const link of workflowLinks(discovery)) {
    const target = documentTarget(link.target);
    if (
      link.kind !== "document" ||
      !proposed.has(target) ||
      reasons.has(target)
    )
      continue;
    if (!isWorkRecord(link.filePath)) continue;
    const text =
      contents.get(link.filePath)?.split(/\r\n|\r|\n/u)[link.line - 1] ?? "";
    if (saysBuilt(text))
      reasons.set(
        target,
        `${link.filePath}:${link.line} says it was built, merged or accepted; update its status.`,
      );
  }
  return [...reasons].map(([target, reason]) => ({
    code: "STATUS_DRIFT" as const,
    file: proposed.get(target)!.path,
    line: proposed.get(target)!.line,
    message: `${target} is still proposed, but ${reason}`,
  }));
}

/** The date a record was written: the oldest status step of a document, else undefined. */
function documentDate(
  discovery: RepositoryDiscovery,
): ReadonlyMap<string, string> {
  return new Map(
    documentsOf(discovery).flatMap((artifact) => {
      const { status, history } = artifact.model.frontmatter ?? { history: [] };
      const oldest = history.at(-1) ?? status;
      return oldest === undefined
        ? []
        : [[artifact.path, oldest.date] as const];
    }),
  );
}

/**
 * `QUESTION_MAYBE_ANSWERED`: an `open` item that a newer record links by its slug.
 *
 * Details: newer means the linking Markdown record's oldest status step, or the linking note's
 * timestamp read as a local date, is on or after the item's tag date. A link from the item's own file, or
 * from a line that says the item is open, waits or is not yet settled, is not an answer.
 */
function questionsMaybeAnswered(
  discovery: RepositoryDiscovery,
  contents: Contents,
): WorkflowLintFinding[] {
  const open = documentItems(discovery).filter(({ verb }) => verb === "open");
  if (open.length === 0) return [];
  const byAddress = new Map(open.map((item) => [item.address, item]));
  const written = documentDate(discovery);
  const notes = proseEntries(discovery);
  const found = new Map<string, string>();
  for (const link of workflowLinks(discovery)) {
    const item = byAddress.get(link.target);
    if (
      link.kind !== "document" ||
      !item ||
      link.filePath === item.filePath ||
      found.has(item.address)
    )
      continue;
    const text =
      contents.get(link.filePath)?.split(/\r\n|\r|\n/u)[link.line - 1] ?? "";
    if (unsettled.test(text)) continue;
    const note = notes.find(
      ({ filePath, lines }) =>
        filePath === link.filePath && lines.includes(link.line),
    );
    const date = note
      ? localDate(new Date(note.timestamp))
      : written.get(link.filePath);
    if (date !== undefined && date >= item.date)
      found.set(item.address, `${link.filePath}:${link.line}`);
  }
  return open.flatMap((item) =>
    found.has(item.address)
      ? [
          {
            code: "QUESTION_MAYBE_ANSWERED" as const,
            file: item.filePath,
            line: item.line,
            message: `${item.address} is still open, but ${found.get(item.address)!} (newer) links it; if that answers it, tag it answered.`,
          },
        ]
      : [],
  );
}

const offersItem = /^\s*[-*+]\s+\*\*Offers\*\*\s+`([^`]+)`/;
const needsItem =
  /^\s*[-*+]\s+\*\*Needs\*\*\s+`([^`]+)`\s+from\s+(@[A-Za-z][A-Za-z0-9-]*(?:\.[A-Za-z0-9][A-Za-z0-9_-]*)+)(?![\w#-])/;
const nonMarkdownKinds = new Set(["plan", "task", "epic", "spec", "phase"]);

/**
 * Seams between documents: `- **Offers** \`Name\`: …` and `- **Needs** \`Name\` from @kind.name: …`.
 *
 * Details: `SEAM_UNMATCHED` when a Needs names a record with no Offers of that name; `SEAM_UNUSED`
 * (info) for an Offers no Needs names. An Offers lives only in a Markdown record, so a Needs that names
 * the address of a Plan, Epic, Task or Spec (the whole address, such as `@plan.Road.O1`) is
 * `SEAM_NOT_MARKDOWN`, not unmatched. Fenced lines are skipped.
 */
function seams(
  discovery: RepositoryDiscovery,
  contents: Contents,
): WorkflowLintFinding[] {
  const offers: {
    address: string;
    name: string;
    file: string;
    line: number;
  }[] = [];
  const needs: { from: string; name: string; file: string; line: number }[] =
    [];
  for (const artifact of documentsOf(discovery)) {
    const address = documentAddress(artifact);
    const lines = (contents.get(artifact.path) ?? "").split(/\r\n|\r|\n/u);
    const fenced = fencedLines(lines);
    lines.forEach((line, index) => {
      if (fenced[index]) return;
      const offer = offersItem.exec(line);
      if (offer && artifact.model.frontmatter)
        offers.push({
          address,
          name: offer[1]!,
          file: artifact.path,
          line: index + 1,
        });
      const need = needsItem.exec(line);
      if (need)
        needs.push({
          from: need[2]!,
          name: need[1]!,
          file: artifact.path,
          line: index + 1,
        });
    });
  }
  const offered = new Set(
    offers.map(({ address, name }) => `${address}\u0000${name}`),
  );
  const needed = new Set(needs.map(({ from, name }) => `${from}\u0000${name}`));
  const markdown = ({ from }: { from: string }) =>
    !nonMarkdownKinds.has(from.slice(1).split(".")[0]!);
  return [
    ...needs
      .filter((need) => !markdown(need))
      .map(({ from, name, file, line }) => ({
        code: "SEAM_NOT_MARKDOWN" as const,
        file,
        line,
        message: `Needs \`${name}\` from ${from}, but only a Markdown record can offer; ${from} is not a Markdown record.`,
      })),
    ...needs
      .filter(
        (need) =>
          markdown(need) && !offered.has(`${need.from}\u0000${need.name}`),
      )
      .map(({ from, name, file, line }) => ({
        code: "SEAM_UNMATCHED" as const,
        file,
        line,
        message: `Needs \`${name}\` from ${from}, but ${from} has no Offers item named \`${name}\`.`,
      })),
    ...offers
      .filter(({ address, name }) => !needed.has(`${address}\u0000${name}`))
      .map(({ address, name, file, line }) => ({
        code: "SEAM_UNUSED" as const,
        file,
        line,
        severity: "info" as const,
        message: `${address} offers \`${name}\`, but no record needs it from ${address}.`,
      })),
  ];
}

/**
 * `RECORD_DESCRIPTION_MISSING`: a `proposed` record with no `description` line in its frontmatter.
 *
 * Details: an `info` finding, so `--strict` still passes. The agenda, `wk list` and `wk show` print the description in place of the title, so a record
 * waiting on a verdict says what it decides. The finding sits on the `<kind> <name>` line.
 */
function missingDescriptions(
  discovery: RepositoryDiscovery,
): WorkflowLintFinding[] {
  return documentsOf(discovery).flatMap((artifact) => {
    const frontmatter = artifact.model.frontmatter;
    return frontmatter?.status?.value === "proposed" &&
      frontmatter.description === undefined
      ? [
          {
            code: "RECORD_DESCRIPTION_MISSING" as const,
            severity: "info" as const,
            file: artifact.path,
            line: frontmatter.line,
            message: `${documentAddress(artifact)} is proposed but has no description; add one with wk edit ${documentAddress(artifact)} --set description=TEXT.`,
          },
        ]
      : [];
  });
}

/** Every cross-record advisory finding of one discovery. */
export function linkedLintFindings(
  discovery: RepositoryDiscovery,
  contents: Contents,
): WorkflowLintFinding[] {
  return [
    ...statusDrift(discovery, contents),
    ...missingDescriptions(discovery),
    ...questionsMaybeAnswered(discovery, contents),
    ...seams(discovery, contents),
    ...proseFieldItems(discovery).unaddressed.map(
      ({ filePath, line, message }) => ({
        code: "TAG_NO_ITEM" as const,
        file: filePath,
        line,
        message: `${message} It is not found by wk status, list or agenda until it is.`,
      }),
    ),
  ];
}
