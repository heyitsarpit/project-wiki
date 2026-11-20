import {
  documentsOf,
  type RepositoryDiscovery,
} from "./repository-discovery.js";
import { compareRepositoryText } from "./repository-order.js";
import { documentAddress, taggedItems } from "./workflow-documents.js";
import type { WorkflowDecision } from "./workflow-wiki.js";

/**
 * The agenda: what needs a judge, grouped by record.
 *
 * When to use: `wk agenda`, one read-only view in place of reading every record for open questions,
 * proposals waiting on a verdict and agent decisions the user has not yet read.
 *
 * Details: derived from tags and statuses, never stored. A record is a Markdown document, or the file of
 * a `.log` or `.task` for tagged notes and comments. It appears only when it has something to show.
 */
export interface AgendaItem {
  readonly address: string;
  readonly date: string;
  readonly text: string;
  /** The `recommend X` detail of an `open` tag, without the word `recommend`. */
  readonly recommendation?: string;
  readonly filePath: string;
  readonly line: number;
}

export interface AgendaDecision {
  readonly address: string;
  readonly judge: string;
  readonly date: string;
  readonly text: string;
  readonly filePath: string;
  readonly line: number;
}

export interface AgendaRecord {
  /** `@<kind>.<name>`, or the file path of a log or task. */
  readonly address: string;
  readonly title?: string;
  readonly filePath: string;
  /** The current status step, when the record is `proposed`. */
  readonly proposed?: { readonly value: string; readonly date: string };
  readonly open: readonly AgendaItem[];
  readonly decisions: readonly AgendaDecision[];
}

export interface Agenda {
  readonly since: string;
  readonly records: readonly AgendaRecord[];
}

const firstLine = (text: string): string => (text.split("\n")[0] ?? "").trim();

const groupOf = (address: string, filePath: string): string => {
  const hash = address.indexOf("#");
  return address.startsWith("@") && hash >= 0
    ? address.slice(0, hash)
    : filePath;
};

/** Build the agenda from one discovery and its recorded decisions. */
export function buildAgenda(
  discovery: RepositoryDiscovery,
  decisions: readonly WorkflowDecision[],
  since: string,
): Agenda {
  interface Group {
    address: string;
    title?: string;
    filePath: string;
    proposed?: { value: string; date: string };
    open: AgendaItem[];
    decisions: AgendaDecision[];
  }
  const groups = new Map<string, Group>();
  const group = (address: string, filePath: string): Group => {
    let found = groups.get(address);
    if (!found)
      groups.set(
        address,
        (found = { address, filePath, open: [], decisions: [] }),
      );
    return found;
  };
  for (const artifact of documentsOf(discovery)) {
    const status = artifact.model.frontmatter?.status;
    if (status?.value !== "proposed") continue;
    const entry = group(documentAddress(artifact), artifact.path);
    entry.proposed = { value: status.value, date: status.date };
    if (artifact.model.title !== undefined) entry.title = artifact.model.title;
  }
  for (const item of taggedItems(discovery)) {
    if (item.verb !== "open") continue;
    const recommendation = /^recommend\s+(.*)$/.exec(item.detail ?? "")?.[1];
    group(groupOf(item.address, item.filePath), item.filePath).open.push({
      address: item.address,
      date: item.date,
      text: firstLine(item.text),
      ...(recommendation === undefined ? {} : { recommendation }),
      filePath: item.filePath,
      line: item.line,
    });
  }
  for (const decision of decisions) {
    if (!/^agent\b/.test(decision.judge) || decision.date < since) continue;
    group(
      groupOf(decision.address, decision.filePath),
      decision.filePath,
    ).decisions.push({
      address: decision.address,
      judge: decision.judge,
      date: decision.date,
      text: firstLine(decision.text),
      filePath: decision.filePath,
      line: decision.line,
    });
  }
  return {
    since,
    records: [...groups.values()].sort((left, right) =>
      compareRepositoryText(left.address, right.address),
    ),
  };
}
