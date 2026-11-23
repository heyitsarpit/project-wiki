import {
  documentsOf,
  type RepositoryDiscovery,
} from "./repository-discovery.js";
import { scanTags } from "./record-tags.js";
import { compareRepositoryText } from "./repository-order.js";
import { documentAddress, taggedItems } from "./workflow-documents.js";
import { proseEntries } from "./workflow-links.js";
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
  /** The item's whole text, line breaks as written. */
  readonly text: string;
  /** What the item is about in one line: see {@link describeItem}. */
  readonly description: string;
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
  readonly description: string;
  readonly filePath: string;
  readonly line: number;
}

export interface AgendaRecord {
  /** `@<kind>.<name>`, or the file path of a log or task. */
  readonly address: string;
  readonly title?: string;
  /** The record's `description` frontmatter line, when it has one. */
  readonly description?: string;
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

/** Characters a description keeps, `…` included. */
export const DESCRIPTION_CHARACTERS = 120;

const flat = (text: string): string => text.replace(/\s+/g, " ").trim();

/**
 * What an item is about, in one line: its `**…**` lead, or its heading, else the first sentence of its whole
 * text (joined across wrapped lines), cut to {@link DESCRIPTION_CHARACTERS} characters with `…`.
 *
 * Details: `paragraph` is the item as written, tag included; `text` is what follows the tag.
 */
export function describeItem(paragraph: string, text: string): string {
  const first = paragraph.split("\n")[0] ?? "";
  const raw =
    /^ {0,3}#{1,6}\s+(.+?)\s*$/.exec(first)?.[1] ??
    /^\s*(?:[-*+]|\d+[.)])?\s*\*\*(.+?)\*\*/s.exec(flat(paragraph))?.[1];
  const tag =
    raw === undefined
      ? undefined
      : scanTags(raw).find((entry) => entry.tag)?.tag;
  const lead =
    raw === undefined
      ? undefined
      : flat(tag ? raw.slice(0, tag.start) + raw.slice(tag.end) : raw).replace(
          /:$/,
          "",
        );
  const body = flat(text);
  const stop = /[.!?](?=\s|$)/.exec(body);
  const description =
    lead !== undefined && lead !== ""
      ? lead
      : stop === null
        ? body
        : body.slice(0, stop.index + 1);
  const letters = Array.from(description);
  return letters.length > DESCRIPTION_CHARACTERS
    ? `${letters
        .slice(0, DESCRIPTION_CHARACTERS - 1)
        .join("")
        .trimEnd()}…`
    : description;
}

/**
 * The record each note or comment belongs to, by its `FILE@TIMESTAMP` address. A timestamp that two entries of
 * one file share for different records names no single record, so it is left out and its items group under the file.
 */
function ownersOf(discovery: RepositoryDiscovery): ReadonlyMap<string, string> {
  const owners = new Map<string, string | undefined>();
  for (const { filePath, timestamp, owner } of proseEntries(discovery)) {
    const key = `${filePath}@${timestamp}`;
    owners.set(
      key,
      owners.has(key) && owners.get(key) !== owner ? undefined : owner,
    );
  }
  return new Map(
    [...owners].flatMap(([key, owner]) =>
      owner === undefined ? [] : [[key, owner] as const],
    ),
  );
}

const groupOf = (
  address: string,
  filePath: string,
  owners: ReadonlyMap<string, string>,
): string => {
  const hash = address.indexOf("#");
  return (
    owners.get(address) ??
    (address.startsWith("@") && hash >= 0 ? address.slice(0, hash) : filePath)
  );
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
    description?: string;
    filePath: string;
    proposed?: { value: string; date: string };
    open: AgendaItem[];
    decisions: AgendaDecision[];
  }
  const owners = ownersOf(discovery);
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
  }
  for (const item of taggedItems(discovery)) {
    if (item.verb !== "open") continue;
    const recommendation = /^recommend\s+(.*)$/.exec(item.detail ?? "")?.[1];
    group(
      groupOf(item.address, item.filePath, owners),
      item.filePath,
    ).open.push({
      address: item.address,
      date: item.date,
      text: item.text,
      description: describeItem(item.paragraph, item.text),
      ...(recommendation === undefined ? {} : { recommendation }),
      filePath: item.filePath,
      line: item.line,
    });
  }
  for (const decision of decisions) {
    if (!/^agent\b/.test(decision.judge) || decision.date < since) continue;
    group(
      groupOf(decision.address, decision.filePath, owners),
      decision.filePath,
    ).decisions.push({
      address: decision.address,
      judge: decision.judge,
      date: decision.date,
      text: decision.text,
      description: describeItem(decision.paragraph, decision.text),
      filePath: decision.filePath,
      line: decision.line,
    });
  }
  // Every Markdown record on the agenda, not only the proposed ones, carries its title and description.
  for (const artifact of documentsOf(discovery)) {
    const entry = groups.get(documentAddress(artifact));
    if (entry === undefined) continue;
    if (artifact.model.title !== undefined) entry.title = artifact.model.title;
    const description = artifact.model.frontmatter?.description?.text;
    if (description !== undefined) entry.description = description;
  }
  return {
    since,
    records: [...groups.values()].sort((left, right) =>
      compareRepositoryText(left.address, right.address),
    ),
  };
}

/**
 * The kinds of agenda entry a call keeps; none set means open items and proposed records. Agent decisions
 * are what the user has not yet read, not what waits on them, so they appear only when asked for.
 */
export interface AgendaKinds {
  readonly open: boolean;
  readonly proposed: boolean;
  readonly decisions: boolean;
}

/** Whether `ref` names `path` or an ancestor of it: equal, or a prefix that ends at `.`, `/` or `#`. */
const names = (path: string, ref: string): boolean =>
  path === ref ||
  (path.startsWith(ref) &&
    (/[./#]$/.test(ref) || /^[./#]/.test(path.slice(ref.length))));

/**
 * The agenda narrowed to some kinds of entry and to one record or a folder of them.
 *
 * Details: a record left with nothing under the kinds is dropped. `ref` is a record address (`@proposal.rules`,
 * or `@proposal` for every one) or a path prefix (`wiki/tasks`); it matches the address or the file path.
 */
export function narrowAgenda(
  agenda: Agenda,
  kinds: AgendaKinds,
  ref: string | undefined,
): Agenda {
  const every = !kinds.open && !kinds.proposed && !kinds.decisions;
  // No kind given: what waits on the user, not the agent decisions.
  const records = agenda.records
    .filter(
      (record) =>
        ref === undefined ||
        names(record.address, ref) ||
        names(record.filePath, ref),
    )
    .map((record): AgendaRecord => {
      const { proposed, ...rest } = record;
      return {
        ...rest,
        ...(proposed !== undefined && (every || kinds.proposed)
          ? { proposed }
          : {}),
        open: every || kinds.open ? record.open : [],
        decisions: kinds.decisions ? record.decisions : [],
      };
    })
    .filter(
      ({ proposed, open, decisions }) =>
        proposed !== undefined || open.length > 0 || decisions.length > 0,
    );
  return { since: agenda.since, records };
}

/** How many agent decisions a call leaves out because `--decisions` was not given, under the same `ref`. */
export function hiddenDecisions(
  agenda: Agenda,
  kinds: AgendaKinds,
  ref: string | undefined,
): number {
  return kinds.decisions
    ? 0
    : narrowAgenda(
        agenda,
        { open: false, proposed: false, decisions: true },
        ref,
      ).records.reduce((sum, { decisions }) => sum + decisions.length, 0);
}
