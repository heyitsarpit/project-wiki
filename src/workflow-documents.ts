import type { MarkdownItem } from "./markdown-records.js";
import { scanNoteTags } from "./markdown-records.js";
import { scanTags } from "./record-tags.js";
import { proseFieldItems } from "./workflow-prose-items.js";
import { supersessionDiagnostics } from "./workflow-supersession.js";
import {
  documentsOf,
  type DiscoveredArtifact,
  type RepositoryDiagnostic,
  type RepositoryDiscovery,
} from "./repository-discovery.js";
import { fencedLines } from "./markdown-scan.js";
import {
  declaredObjects,
  proseEntries,
  proseLinkTokens,
  type DeclaredObject,
  type WorkflowLink,
} from "./workflow-links.js";
import type { WorkflowProjectConfig } from "./workflow-link-targets.js";
import type { MarkdownModel } from "./markdown-records.js";

/**
 * Markdown documents and tagged items, read from one discovery.
 *
 * When to use: every command that lists, shows or checks Markdown records goes through this module, so
 * a document, an item and a note's tag are one model, found in one place.
 *
 * Details: the parser ({@link parseMarkdownRecord}) knows no project config; this module applies it:
 * which kinds exist, which status values each allows, and which `@<kind>.<name>` links resolve.
 */

/** The kinds a project has when `config.json` declares none, with their status lists. */
export const defaultDocumentKinds: Readonly<
  Record<string, { readonly status?: readonly string[] }>
> = {
  proposal: {
    status: [
      "draft",
      "proposed",
      "accepted",
      "partial",
      "rejected",
      "superseded",
      "merged",
      "withdrawn",
    ],
  },
  review: { status: ["open", "resolved"] },
  questions: { status: ["open", "answered"] },
  revisit: {},
  convention: {},
  page: {},
};

/** The declared document kinds: the config's `kinds` when present, else the defaults. */
export function documentKinds(
  config: WorkflowProjectConfig,
): ReadonlyMap<string, readonly string[] | undefined> {
  const declared = config.kinds ?? defaultDocumentKinds;
  return new Map(
    Object.entries(declared).map(([kind, { status }]) => [
      kind,
      status && status.length > 0 ? status : undefined,
    ]),
  );
}

/**
 * Whether a paragraph writes a link to `target`: the record, or one of its items when the target is
 * a document.
 *
 * When to use: `wk status --decisions --about` and `wk brief`, which relate a decision or a question
 * to a Task through the paragraph that holds it. Links in fences and code spans do not count.
 */
export function writesLink(paragraph: string, target: string): boolean {
  return firstLinkLine(paragraph, target) !== undefined;
}

/** The 1-based line where a text first writes a link to `target`, as {@link writesLink} reads it. */
export function firstLinkLine(
  text: string,
  target: string,
): number | undefined {
  const lines = text.split("\n");
  const fenced = fencedLines(lines);
  const found = lines.findIndex(
    (line, index) =>
      !fenced[index] &&
      proseLinkTokens(line).some(
        ({ text: token }) => token === target || token.startsWith(`${target}#`),
      ),
  );
  return found < 0 ? undefined : found + 1;
}

/** The address of a document: `@<kind>.<name>`, or its path when it declares none. */
export function documentAddress(
  artifact: DiscoveredArtifact<MarkdownModel>,
): string {
  const frontmatter = artifact.model.frontmatter;
  return frontmatter
    ? `@${frontmatter.kind}.${frontmatter.name}`
    : artifact.path;
}

/** One tagged item: a heading or bold lead term in a document, or a whole note or comment. */
export interface TaggedItem {
  /** `@<kind>.<name>#<slug>` in a document, `<filePath>@<timestamp>` for a note or comment. */
  readonly address: string;
  readonly slug: string;
  readonly verb: MarkdownItem["verb"];
  readonly judge?: string;
  readonly date: string;
  readonly detail?: string;
  readonly text: string;
  readonly paragraph: string;
  readonly filePath: string;
  readonly line: number;
}

function documentItem(
  artifact: DiscoveredArtifact<MarkdownModel>,
  item: MarkdownItem,
): TaggedItem {
  return {
    address: `${documentAddress(artifact)}#${item.slug}`,
    slug: item.slug,
    verb: item.verb,
    ...(item.judge === undefined ? {} : { judge: item.judge }),
    date: item.date,
    ...(item.detail === undefined ? {} : { detail: item.detail }),
    text: item.text,
    paragraph: item.paragraph,
    filePath: artifact.path,
    line: item.line,
  };
}

/** The tagged items of every Markdown document, in file order. */
export function documentItems(discovery: RepositoryDiscovery): TaggedItem[] {
  return documentsOf(discovery).flatMap((artifact) =>
    artifact.model.items.map((item) => documentItem(artifact, item)),
  );
}

/** The tagged notes of `.log` files and the tagged comments of `.task` files, each one item. */
export function noteItems(discovery: RepositoryDiscovery): TaggedItem[] {
  return proseEntries(discovery).flatMap((entry) => {
    const { tag } = scanNoteTags(entry.text);
    if (!tag) return [];
    const text = entry.text
      .split("\n")
      .map((line, index) =>
        index === tag.textLine
          ? line.slice(0, tag.tag.start) + line.slice(tag.tag.end)
          : line,
      )
      .join("\n")
      .replace(/\s+/g, " ")
      .trim();
    return [
      {
        address: `${entry.filePath}@${entry.timestamp}`,
        slug: entry.timestamp,
        verb: tag.tag.verb,
        ...(tag.tag.judge === undefined ? {} : { judge: tag.tag.judge }),
        date: tag.tag.date,
        ...(tag.tag.detail === undefined ? {} : { detail: tag.tag.detail }),
        text,
        paragraph: entry.text,
        filePath: entry.filePath,
        line: entry.lines[tag.textLine] ?? entry.line,
      },
    ];
  });
}

/** Every tagged item of the repository: documents, then notes and comments, then prose fields. */
export function taggedItems(discovery: RepositoryDiscovery): TaggedItem[] {
  return [
    ...documentItems(discovery),
    ...noteItems(discovery),
    ...proseFieldItems(discovery).items,
  ];
}

/** The verbs that record a verdict: a note carrying one states a decision. */
const verdictVerbs: ReadonlySet<string> = new Set(["decided", "accepted"]);

/**
 * Decisions stored twice: a `.log` note or `.task` comment tagged `decided` or `accepted` that links a
 * Markdown item which carries such a tag itself.
 *
 * When to use: `wk lint` (existing notes) and the edit and `log add` admission (new notes), so one
 * decision has one home and the note points at it instead of restating it.
 *
 * Details: only exact `@<kind>.<name>#<slug>` tokens count; a link to a whole record does not. The
 * finding sits on the note's tag line.
 */
export function duplicateDecisions(
  discovery: RepositoryDiscovery,
): RepositoryDiagnostic[] {
  const homes = decisionHomes(discovery);
  if (homes.size === 0) return [];
  return noteItems(discovery).flatMap((note) => {
    const target = restatedHome(note.verb, note.paragraph, homes);
    return target === undefined
      ? []
      : [
          documentDiagnostic(
            note.filePath,
            note.line,
            "DUPLICATE_DECISION",
            duplicateDecisionMessage(note.verb, target, homes),
          ),
        ];
  });
}

/** The Markdown items that carry a `decided` or `accepted` tag, by address: where a decision lives. */
export function decisionHomes(
  discovery: RepositoryDiscovery,
): ReadonlyMap<string, TaggedItem> {
  return new Map(
    documentItems(discovery)
      .filter(({ verb }) => verdictVerbs.has(verb))
      .map((item) => [item.address, item] as const),
  );
}

/** The home a note of this tag verb restates: the first item it links that is in `homes`. */
export function restatedHome(
  verb: string,
  text: string,
  homes: ReadonlyMap<string, TaggedItem>,
): string | undefined {
  if (!verdictVerbs.has(verb)) return undefined;
  const lines = text.split("\n");
  const fenced = fencedLines(lines);
  return lines
    .flatMap((line, index) => (fenced[index] ? [] : proseLinkTokens(line)))
    .find(({ text: token }) => homes.has(token))?.text;
}

/**
 * The title of an item: its heading, or its bold lead term, without the tag.
 *
 * When to use: a pointer to an item (`wk log add --decision`) that names it without restating it.
 */
export function itemTitle(item: TaggedItem): string {
  const line = item.paragraph.split("\n")[0] ?? "";
  const heading = /^ {0,3}#{1,6}\s+(.+?)\s*$/.exec(line)?.[1];
  const raw = heading ?? /\*\*(.+?)\*\*/.exec(line)?.[1] ?? item.slug;
  const tag = scanTags(raw).find((entry) => entry.tag)?.tag;
  const title = tag ? raw.slice(0, tag.start) + raw.slice(tag.end) : raw;
  return title.replace(/\s+/g, " ").replace(/:$/, "").trim();
}

export function duplicateDecisionMessage(
  verb: string,
  target: string,
  homes: ReadonlyMap<string, TaggedItem>,
): string {
  return `This note's ${verb} tag restates ${target}, which already carries a ${homes.get(target)!.verb} tag; point at it (wk log add --decision) or drop the tag.`;
}

function documentDiagnostic(
  filePath: string,
  line: number,
  code: string,
  message: string,
): RepositoryDiagnostic {
  return { filePath, line, code, message };
}

/** The findings that need the project config: undeclared kinds, status values, duplicate names. */
function declarationDiagnostics(
  discovery: RepositoryDiscovery,
  config: WorkflowProjectConfig,
): RepositoryDiagnostic[] {
  const kinds = documentKinds(config);
  const diagnostics: RepositoryDiagnostic[] = [];
  const named = new Map<string, DiscoveredArtifact<MarkdownModel>[]>();
  for (const artifact of documentsOf(discovery)) {
    const frontmatter = artifact.model.frontmatter;
    if (!frontmatter) continue;
    const { kind, name, line, status, history } = frontmatter;
    const add = (at: number, code: string, message: string) =>
      diagnostics.push(documentDiagnostic(artifact.path, at, code, message));
    if (!kinds.has(kind)) {
      add(
        line,
        "MARKDOWN_KIND_UNDECLARED",
        `Kind ${kind} is not declared in the project config; declared kinds: ${[...kinds.keys()].join(", ")}.`,
      );
      continue;
    }
    const allowed = kinds.get(kind);
    if (allowed === undefined) {
      if (status)
        add(
          status.line,
          "MARKDOWN_STATUS_UNEXPECTED",
          `Kind ${kind} has no status list, so it takes no status line.`,
        );
    } else if (!status && history.length === 0) {
      add(
        line,
        "MARKDOWN_STATUS_MISSING",
        `Kind ${kind} needs a status line: ${allowed.join(", ")}.`,
      );
    } else {
      for (const step of [...(status ? [status] : []), ...history])
        if (!allowed.includes(step.value))
          add(
            step.line,
            "MARKDOWN_STATUS_VALUE",
            `Status ${step.value} is not a ${kind} status: ${allowed.join(", ")}.`,
          );
    }
    const key = `${kind}.${name}`;
    named.set(key, [...(named.get(key) ?? []), artifact]);
  }
  for (const [key, artifacts] of named)
    if (artifacts.length > 1)
      for (const artifact of artifacts)
        diagnostics.push(
          documentDiagnostic(
            artifact.path,
            artifact.model.frontmatter!.line,
            "MARKDOWN_NAME_DUPLICATE",
            `@${key} is declared in ${artifacts.map(({ path }) => path).join(" and ")}.`,
          ),
        );
  const kindOf = new Map<string, string>(
    documentsOf(discovery).flatMap(({ model: { frontmatter } }) =>
      frontmatter
        ? [
            [`@${frontmatter.kind}.${frontmatter.name}`, frontmatter.kind] as [
              string,
              string,
            ],
          ]
        : [],
    ),
  );
  for (const artifact of documentsOf(discovery)) {
    const frontmatter = artifact.model.frontmatter;
    const supersedes = frontmatter?.supersedes;
    if (!frontmatter || !supersedes) continue;
    const own = documentAddress(artifact);
    const targetKind = kindOf.get(supersedes.target);
    if (supersedes.target === own)
      diagnostics.push(
        documentDiagnostic(
          artifact.path,
          supersedes.line,
          "MARKDOWN_SUPERSEDES_SELF",
          `${own} cannot supersede itself.`,
        ),
      );
    else if (targetKind !== undefined && targetKind !== frontmatter.kind)
      diagnostics.push(
        documentDiagnostic(
          artifact.path,
          supersedes.line,
          "MARKDOWN_SUPERSEDES_KIND",
          `${own} is a ${frontmatter.kind} and ${supersedes.target} a ${targetKind}; a document supersedes one of its own kind.`,
        ),
      );
  }
  return diagnostics;
}

/** The tags of `.log` notes and `.task` comments: one tag each, with its labels. */
function noteDiagnostics(
  discovery: RepositoryDiscovery,
): RepositoryDiagnostic[] {
  return proseEntries(discovery).flatMap((entry) =>
    scanNoteTags(entry.text).findings.map(({ code, textLine, message }) =>
      documentDiagnostic(
        entry.filePath,
        entry.lines[textLine] ?? entry.line,
        code,
        message,
      ),
    ),
  );
}

/**
 * Resolve the document links of a link index.
 *
 * Details: a `@<kind>.<name>` link counts only when the kind is declared, so `@types.node` or an
 * address in prose stays prose; a `@#slug` link always counts. Each must name a declared document or
 * item. The dangling ones are returned beside their diagnostics, like code and skill links.
 */
function documentLinkResolution(
  links: readonly WorkflowLink[],
  declared: ReadonlyMap<string, DeclaredObject>,
  config: WorkflowProjectConfig,
): {
  readonly diagnostics: RepositoryDiagnostic[];
  readonly dangling: WorkflowLink[];
} {
  const kinds = documentKinds(config);
  const diagnostics: RepositoryDiagnostic[] = [];
  const dangling: WorkflowLink[] = [];
  const reported = new Set<string>();
  for (const link of links) {
    if (link.kind !== "document" || declared.has(link.target)) continue;
    if (link.local !== true && !kinds.has(/^@([^.]+)/.exec(link.target)![1]!))
      continue;
    dangling.push(link);
    const key = `${link.filePath}\u0000${link.line}\u0000${link.written}`;
    if (reported.has(key)) continue;
    reported.add(key);
    diagnostics.push(
      documentDiagnostic(
        link.filePath,
        link.line,
        "UNRESOLVED_PROSE_REFERENCE",
        `Prose reference ${link.written} does not resolve.`,
      ),
    );
  }
  return { diagnostics, dangling };
}

/** What the Markdown record pass of `wk check` finds, and the links it found dangling. */
export interface DocumentChecks {
  readonly diagnostics: readonly RepositoryDiagnostic[];
  /** The dangling-link diagnostics, kept apart so a link in an Epic note stays a warning. */
  readonly linkDiagnostics: readonly RepositoryDiagnostic[];
  readonly dangling: readonly WorkflowLink[];
}

/**
 * Every finding about Markdown records: what the parser found, declarations against the config, tags
 * in notes and comments, and document links that resolve to nothing.
 *
 * When to use: the repository-level checks of a full check and of an incremental update, so they
 * cannot drift apart; none of these needs more than the discovery, the link index and the config.
 */
export function checkDocuments(
  discovery: RepositoryDiscovery,
  links: readonly WorkflowLink[],
  config: WorkflowProjectConfig,
): DocumentChecks {
  const resolution = documentLinkResolution(
    links,
    declaredObjects(discovery),
    config,
  );
  return {
    diagnostics: [
      ...documentsOf(discovery).flatMap(({ diagnostics }) => diagnostics),
      ...declarationDiagnostics(discovery, config),
      ...noteDiagnostics(discovery),
      ...proseFieldItems(discovery).diagnostics,
      ...duplicateDecisions(discovery),
      ...supersessionDiagnostics(discovery, declaredObjects(discovery)),
    ],
    linkDiagnostics: resolution.diagnostics,
    dangling: resolution.dangling,
  };
}
