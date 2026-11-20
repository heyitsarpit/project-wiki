import { parseMarkdownRecord } from "./markdown-records.js";
import { scanTags } from "./record-tags.js";
import type {
  DiscoveredArtifact,
  RepositoryDiagnostic,
  RepositoryDiscovery,
} from "./repository-discovery.js";
import { epicLoopTextFields } from "./workflow-artifacts.js";
import type { TaggedItem } from "./workflow-documents.js";

/**
 * Tagged items in the prose fields of `.plan`, `.task` and `.spec` files.
 *
 * When to use: every reader of tagged items (`wk status --decisions`, `wk list question`, `wk agenda`)
 * goes through `taggedItems`, which adds these to the Markdown items and the notes.
 *
 * Details: a field is read like a Markdown body: an item is a heading or a bold lead term that carries a
 * tag, its paragraph holds its labels, and the same findings apply (`TAG_LABEL_MISSING`, `TAG_JUDGE`,
 * `TAG_NO_ITEM`, ...). The address is the owner's address plus the slug: `@plan.Road#surface`,
 * `@plan.Road.O1#slug`, `@epic.V3#slug`, `@task.V3.T1#slug`, `@spec.Name#slug`. Task comments and Epic
 * notes are not read here; each is one item already.
 */

interface Block {
  /** The owner's address: where an item's address starts. */
  readonly owner: string;
  readonly text: string;
  /** The line of the owner, where the search for an item's own line begins. */
  readonly line: number;
  readonly filePath: string;
  /** The file's text, to place an item on its physical line. */
  readonly source: string | undefined;
  /** The physical line of each line of `text`, when the owner keeps them (a Spec does). */
  readonly lineNumbers?: readonly number[];
}

function blocksOf(discovery: RepositoryDiscovery): Block[] {
  const blocks: Block[] = [];
  const add = (
    artifact: DiscoveredArtifact<unknown>,
    owner: string,
    line: number,
    text: string | undefined,
    lineNumbers?: readonly number[],
  ) => {
    if (text !== undefined && text.includes("["))
      blocks.push({
        owner,
        text,
        line,
        filePath: artifact.path,
        source: artifact.source,
        ...(lineNumbers === undefined ? {} : { lineNumbers }),
      });
  };
  for (const artifact of discovery.plans) {
    const { model } = artifact;
    const owner = `@plan.${model.id}`;
    add(artifact, owner, model.line, model.goal);
    for (const object of [
      ...model.outcomes,
      ...model.decisions,
      ...model.constraints,
      ...model.questions,
      ...model.verification,
    ])
      add(artifact, `${owner}.${object.id}`, object.line, object.description);
  }
  for (const artifact of discovery.epics) {
    const { model } = artifact;
    const owner = `@epic.${model.id}`;
    add(artifact, owner, model.line, model.description);
    for (const name of epicLoopTextFields)
      add(artifact, owner, model.line, model[name]);
  }
  for (const artifact of discovery.phases) {
    const { model } = artifact;
    add(
      artifact,
      `@phase.${model.epicId}.${model.id}`,
      model.line,
      model.description,
    );
    for (const task of model.tasks) {
      const owner = `@task.${model.epicId}.${task.id}`;
      add(artifact, owner, task.line, task.description);
      add(artifact, owner, task.line, task.acceptance);
      add(artifact, owner, task.line, task.deletionReason);
    }
  }
  for (const artifact of discovery.specs) {
    const { model } = artifact;
    if (!model.name) continue;
    add(
      artifact,
      `@spec.${model.name}`,
      model.lines[0]?.number ?? 1,
      model.lines.map(({ content }) => content).join("\n"),
      model.lines.map(({ number }) => number),
    );
  }
  return blocks;
}

/** The 1-based physical line of `needle` in the file, searching from the owner's line; else the owner's. */
function physicalLine(block: Block, blockLine: number, needle: string): number {
  const known = block.lineNumbers?.[blockLine - 1];
  if (known !== undefined) return known;
  if (block.source === undefined) return block.line;
  const lines = block.source.split(/\r\n|\r|\n/u);
  for (
    let index = Math.max(0, block.line - 1);
    index < lines.length;
    index += 1
  )
    if (lines[index]!.includes(needle)) return index + 1;
  return block.line;
}

/** The text of a block's line, from which the physical line is found. */
function needleOf(block: Block, blockLine: number): string {
  const line = block.text.split("\n")[blockLine - 1] ?? "";
  const tag = scanTags(line).find((entry) => entry.tag)?.tag;
  return tag ? line.slice(tag.start, tag.end) : line.trim();
}

interface ProseItems {
  readonly items: readonly TaggedItem[];
  /** What is wrong with a field's tags: `wk check` reports these. */
  readonly diagnostics: readonly RepositoryDiagnostic[];
  /**
   * Tags with no heading or bold lead to hold them. Older records wrote tags inline in a sentence, so
   * `wk lint` reports these instead of failing `wk check`; such a tag is not an item.
   */
  readonly unaddressed: readonly RepositoryDiagnostic[];
}

const cache = new WeakMap<RepositoryDiscovery, ProseItems>();

/** The tagged items of every prose field, and what is wrong with their tags. */
export function proseFieldItems(discovery: RepositoryDiscovery): ProseItems {
  const cached = cache.get(discovery);
  if (cached) return cached;
  const items: TaggedItem[] = [];
  const diagnostics: RepositoryDiagnostic[] = [];
  const unaddressed: RepositoryDiagnostic[] = [];
  for (const block of blocksOf(discovery)) {
    const { model, findings } = parseMarkdownRecord(block.text);
    for (const item of model.items)
      items.push({
        address: `${block.owner}#${item.slug}`,
        slug: item.slug,
        verb: item.verb,
        ...(item.judge === undefined ? {} : { judge: item.judge }),
        date: item.date,
        ...(item.detail === undefined ? {} : { detail: item.detail }),
        text: item.text,
        paragraph: item.paragraph,
        filePath: block.filePath,
        line: physicalLine(block, item.line, needleOf(block, item.line)),
      });
    for (const finding of findings) {
      const placed = {
        filePath: block.filePath,
        line: physicalLine(block, finding.line, needleOf(block, finding.line)),
        code: finding.code,
        message: finding.message,
      };
      (finding.code === "TAG_NO_ITEM" ? unaddressed : diagnostics).push(placed);
    }
  }
  const found = { items, diagnostics, unaddressed };
  cache.set(discovery, found);
  return found;
}
