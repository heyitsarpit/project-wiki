import { documentsOf } from "../repository-discovery.js";
import type { CheckedRepositorySnapshot } from "../checked-repository.js";
import { fencedLines } from "../markdown-scan.js";
import { renderTag } from "../record-tags.js";
import {
  documentAddress,
  documentItems,
} from "../workflow-documents.js";
import { proseLinkTokens, type WorkflowLink } from "../workflow-links.js";
import {
  linkIndex,
  linksToTarget,
  type LinkIndex,
  type ReportedLink,
} from "../workflow-wiki.js";
import type { DocumentPosition, DocumentRange } from "./document-analysis.js";

/**
 * Markdown record links for the editor: the link under a cursor, where it goes, what it is and who
 * links to it.
 *
 * When to use: definition, hover and references on `@kind.name`, `@kind.name#slug` and `@#slug`, in a
 * Markdown record and in the prose of a `.plan`, `.task` or `.log`.
 *
 * Details: nothing here parses a link. The token's columns come from {@link proseLinkTokens} and its
 * meaning from the link index `wk refs` reads, so the editor and the CLI cannot disagree.
 */

/** A link found under a position, with the object it names when that object is declared. */
export interface RecordLinkAt {
  readonly link: WorkflowLink;
  readonly range: DocumentRange;
  readonly declared?: { readonly filePath: string; readonly line: number };
}

export interface RecordLinkOptions {
  /** Take record links (`@spec.X.R1`) too; by default only links to Markdown documents and items. */
  readonly records: boolean;
}

/** The link index of a checked repository, or undefined when the check kept none. */
export function recordLinkIndex(
  checked: CheckedRepositorySnapshot,
): LinkIndex | undefined {
  try {
    return linkIndex(checked);
  } catch {
    return undefined;
  }
}

/**
 * `@spec.Name` and `@epic.Name` name a whole artifact. The Spec/Plan/Task analysis only admits
 * links to declared objects (`@spec.Name.R1`), so these resolve through the link index, in every
 * file kind.
 */
function isWholeArtifactTarget(target: string): boolean {
  return /^@(?:spec|epic)\.[A-Za-z][A-Za-z0-9_-]*$/.test(target);
}

/** The link written at a position of a file, as the link index recorded it. */
export function recordLinkAt(
  index: LinkIndex,
  path: string,
  source: string,
  position: DocumentPosition,
  options: RecordLinkOptions,
): RecordLinkAt | undefined {
  const lines = source.split("\n").map((line) => line.replace(/\r$/, ""));
  const text = lines[position.line];
  if (text === undefined || fencedLines(lines)[position.line]) return undefined;
  const token = proseLinkTokens(text).find(
    ({ kind, start, end }) =>
      kind === "record" &&
      position.character >= start &&
      position.character <= end,
  );
  if (!token) return undefined;
  const link = index.links.find(
    (candidate) =>
      candidate.filePath === path &&
      candidate.line === position.line + 1 &&
      candidate.written === token.text &&
      (candidate.kind === "document" ||
        (candidate.kind === "record" &&
          (options.records || isWholeArtifactTarget(candidate.target)))),
  );
  if (!link) return undefined;
  const declared = index.declared.get(link.target);
  return {
    link,
    range: {
      start: { line: position.line, character: token.start },
      end: { line: position.line, character: token.end },
    },
    ...(declared ? { declared } : {}),
  };
}

/** The first non-empty line of a text. */
function firstLine(text: string): string {
  return text.split("\n").find((line) => line.trim() !== "")?.trim() ?? "";
}

/**
 * What a link to a document or an item shows on hover: for a document its kind, name, title and
 * current status; for an item its tag and the first line of its text.
 */
export function recordLinkHover(
  checked: CheckedRepositorySnapshot,
  target: string,
): string | undefined {
  const document = documentsOf(checked.discovery).find(
    (artifact) => documentAddress(artifact) === target,
  );
  const frontmatter = document?.model.frontmatter;
  if (document && frontmatter) {
    const status = frontmatter.status;
    return [
      `**${frontmatter.kind}** \`${frontmatter.name}\`${
        document.model.title === undefined ? "" : `: ${document.model.title}`
      }`,
      status
        ? `Status: **${status.value}**${
            status.judge === undefined ? "" : `, ${status.judge}`
          }, ${status.date}`
        : "No status.",
      `\`${document.path}:${frontmatter.line}\``,
    ].join("\n\n");
  }
  const item = documentItems(checked.discovery).find(
    ({ address }) => address === target,
  );
  if (!item) return undefined;
  return [
    `\`${renderTag(item)}\``,
    firstLine(item.text),
    `\`${item.filePath}:${item.line}\``,
  ]
    .filter((part) => part !== "")
    .join("\n\n");
}

/**
 * The links to what a position names: the target of a link written there, or the document or item
 * declared on that line of a Markdown record. The same list `wk refs` prints.
 */
export function recordReferences(
  index: LinkIndex,
  path: string,
  source: string,
  position: DocumentPosition,
): readonly ReportedLink[] | undefined {
  const written = recordLinkAt(index, path, source, position, {
    records: true,
  });
  let target = written?.link.target;
  if (written && !written.declared) return undefined;
  if (!written) {
    if (!path.endsWith(".md")) return undefined;
    target = [...index.declared.values()].find(
      (object) =>
        object.filePath === path &&
        object.line === position.line + 1 &&
        object.id.startsWith("@"),
    )?.id;
  }
  return target === undefined ? undefined : linksToTarget(index, target);
}
