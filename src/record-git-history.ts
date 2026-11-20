import { runGit, runGitBytes } from "./git-run.js";
import { parseMarkdownRecord, type MarkdownItem } from "./markdown-records.js";
import { withoutCodeSpans } from "./markdown-scan.js";
import { renderTag, scanTags } from "./record-tags.js";

/**
 * What git knows about Markdown records: the commits that name one, the history of one item, and
 * whether a user's decision was reworded.
 *
 * When to use: `wk show` of a record or an item, and `wk lint`. Nothing here writes to git or to a
 * file, and nothing is stored twice: commits link to records through the `Refs:` trailer, and an
 * item's history is its own line across commits.
 *
 * Details: every function runs from the repository root, so a root that is a subdirectory of the git
 * top level works. Paths are repository-root-relative and are passed to git as `./PATH`.
 */

/** A commit that names a record in its `Refs:` trailer. */
export interface DocumentCommit {
  /** The 7-character short hash. */
  readonly hash: string;
  readonly date: string;
  readonly subject: string;
}

/** One commit that changed an item's lines, with the tag the item carried there. */
export interface ItemHistoryStep {
  readonly hash: string;
  readonly date: string;
  /** The tag as written at that commit; empty when the commit removed it. */
  readonly tag: string;
}

const shortHash = (hash: string): string => hash.slice(0, 7);

/** Whether `root` is inside a git working tree. */
export async function insideGitRepository(root: string): Promise<boolean> {
  const result = await runGit(root, ["rev-parse", "--is-inside-work-tree"]);
  return result.ok && result.stdout.trim() === "true";
}

/** The text of a file at a revision, or undefined when git has no such file there. */
export async function fileAtRevision(
  root: string,
  revision: string,
  path: string,
): Promise<string | undefined> {
  const result = await runGit(root, ["show", `${revision}:./${path}`]);
  return result.ok ? result.stdout : undefined;
}

/** Whether a `Refs:` value names the record, or one of its items. */
function namesRecord(value: string, address: string): boolean {
  return value
    .split(/[\s,]+/)
    .some((token) => token === address || token.startsWith(`${address}#`));
}

/**
 * The commits whose `Refs:` trailer names a record, oldest first.
 *
 * Details: the trailer is read by git itself, so only the final trailer paragraph counts and `#`
 * comment lines never do. A repository with no commit yet has none.
 */
export async function documentCommits(
  root: string,
  address: string,
): Promise<DocumentCommit[] | undefined> {
  const result = await runGit(root, [
    "log",
    "--reverse",
    "--no-color",
    "--fixed-strings",
    `--grep=${address}`,
    "--format=%x1e%H%x1f%aI%x1f%s%x1f%(trailers:key=Refs,valueonly,unfold)",
  ]);
  if (!result.ok) return undefined;
  return result.stdout.split("\x1e").flatMap((block) => {
    const [hash, date, subject, refs = ""] = block.split("\x1f");
    if (!hash || date === undefined || subject === undefined) return [];
    return namesRecord(refs, address)
      ? [{ hash: shortHash(hash.trim()), date: date.slice(0, 10), subject }]
      : [];
  });
}

/** The first tag on the new side of a diff hunk: its context and added lines. */
function tagInHunk(patch: readonly string[]): string {
  for (const line of patch) {
    if (line.startsWith("+++") || !/^[ +]/.test(line)) continue;
    const found = scanTags(withoutCodeSpans(line.slice(1))).find(
      (entry) => entry.tag,
    )?.tag;
    if (found) return renderTag(found);
  }
  return "";
}

/** The lines of an item, as `start,end`, in the file at HEAD. */
function itemRange(item: MarkdownItem): string {
  return `${item.line},${item.paragraphEnd}`;
}

/**
 * The history of one item: each commit that changed any of its lines, oldest first, with the tag it
 * carried there.
 *
 * Details: it asks `git log -L` about the item's lines as committed at HEAD, so a working-tree edit
 * does not shift them; git follows the file across a rename. An item not committed yet has none.
 */
export async function itemHistory(
  root: string,
  path: string,
  slug: string,
): Promise<ItemHistoryStep[] | undefined> {
  const committed = await runGit(root, ["show", `HEAD:./${path}`]);
  if (!committed.ok) return undefined;
  const item = parseMarkdownRecord(committed.stdout).model.items.find(
    (entry) => entry.slug === slug,
  );
  if (!item) return [];
  const result = await runGit(root, [
    "log",
    "--no-color",
    "--no-ext-diff",
    "--format=%x1e%H%x1f%aI",
    `-L${itemRange(item)}:${path}`,
    "HEAD",
  ]);
  if (!result.ok) return undefined;
  return result.stdout
    .split("\x1e")
    .flatMap((block) => {
      const [head = "", ...patch] = block.split("\n");
      const [hash, date] = head.split("\x1f");
      return hash && date
        ? [{ hash: shortHash(hash), date: date.slice(0, 10), tag: tagInHunk(patch) }]
        : [];
    })
    .reverse();
}

const collapse = (text: string): string => text.replace(/\s+/g, " ").trim();

/** A decision the user made, as the guard compares it. */
const userDecision = (item: MarkdownItem): boolean =>
  item.verb === "decided" && item.judge === "user";

/** The commits that changed a file, newest first, each with the file's path as of that commit. */
async function fileCommits(
  root: string,
  path: string,
): Promise<{ readonly hash: string; readonly path: string }[]> {
  const result = await runGit(root, [
    "log",
    "--follow",
    "--relative",
    "--name-only",
    "--no-color",
    "--format=%x1e%H",
    "--",
    `./${path}`,
  ]);
  if (!result.ok) return [];
  return result.stdout.split("\x1e").flatMap((block) => {
    const [hash = "", ...names] = block.split("\n").filter((line) => line.trim() !== "");
    const name = names[0];
    return hash === "" || name === undefined ? [] : [{ hash: hash.trim(), path: name }];
  });
}

/**
 * The user decisions of one Markdown file whose text changed while their tag date did not.
 *
 * When to use: `wk lint`, to catch an agent narrowing a call the user made. The text is compared
 * with whitespace collapsed, so rewrapping is not rewording.
 *
 * Details: each decision's text now is compared with its text in the oldest commit of its history
 * that carries the same tag, so a reword stays flagged after later unrelated commits. A decision
 * whose tag is not the one committed is a new decision and is not compared.
 *
 * Returns: the 1-based working-tree line of each such item, in file order.
 */
export async function rewordedUserDecisions(
  root: string,
  path: string,
  content: string,
): Promise<number[]> {
  const decisions = parseMarkdownRecord(content).model.items.filter(userDecision);
  if (decisions.length === 0) return [];
  const setters = new Map<string, string>();
  let active = decisions;
  for (const commit of await fileCommits(root, path)) {
    if (active.length === 0) break;
    const text = await fileAtRevision(root, commit.hash, commit.path);
    const items = text === undefined ? [] : parseMarkdownRecord(text).model.items;
    active = active.filter((decision) => {
      const earlier = items.find(({ slug }) => slug === decision.slug);
      const same =
        earlier !== undefined &&
        userDecision(earlier) &&
        earlier.date === decision.date;
      if (same) setters.set(decision.slug, earlier.text);
      return same;
    });
  }
  return decisions
    .filter(
      ({ slug, text }) =>
        setters.has(slug) && collapse(setters.get(slug)!) !== collapse(text),
    )
    .map(({ line }) => line);
}

/** Each record path's commits, newest first, from one `git log`; undefined when per-file follow is needed. */
async function commitsByPath(
  root: string,
): Promise<Map<string, string[]> | undefined> {
  const result = await runGit(root, [
    "log",
    "-M",
    "--no-color",
    "--name-status",
    "--format=%x1e%H %P",
  ]);
  if (!result.ok) return undefined;
  const commits = new Map<string, string[]>();
  for (const block of result.stdout.split("\x1e").slice(1)) {
    const [head = "", ...lines] = block.split("\n");
    const [hash = "", ...parents] = head.split(" ");
    if (parents.length > 1) return undefined;
    for (const line of lines) {
      const [status = "", name = ""] = line.split("\t");
      if (line === "" || !line.includes("\t")) continue;
      if (/^[RC]/.test(status) || name.startsWith('"')) return undefined;
      const list = commits.get(name) ?? [];
      list.push(hash);
      commits.set(name, list);
    }
  }
  return commits;
}

/** The text of many `<commit>:./<path>` blobs in one git process; undefined where git has none. */
async function blobsAtRevisions(
  root: string,
  specs: readonly string[],
): Promise<(string | undefined)[]> {
  if (specs.length === 0) return [];
  const result = await runGitBytes(root, ["cat-file", "--batch"], `${specs.join("\n")}\n`);
  if (!result.ok) return specs.map(() => undefined);
  const bytes = result.stdout;
  let position = 0;
  return specs.map(() => {
    const end = bytes.indexOf(10, position);
    const header = bytes.toString("utf8", position, end).split(" ");
    position = end + 1;
    if (header[header.length - 1] === "missing" || header.length !== 3) return undefined;
    const size = Number(header[2]);
    const text = bytes.toString("utf8", position, position + size);
    position += size + 1;
    return text;
  });
}

/**
 * The reworded user decisions of many Markdown files, from a fixed number of git processes.
 *
 * When to use: `wk lint`, for every record at once. Same findings as {@link rewordedUserDecisions}
 * on each file, but git runs once for the commit list and once for all the texts, and not at all
 * when no file has a `decided: user` item.
 *
 * Details: the commit list comes from one `git log -M --name-status` over the repository. When that
 * log holds a rename or copy, a merge, a quoted path, or the root is a subdirectory of the
 * repository top, the per-file function runs instead, so the findings never change.
 *
 * Returns: for each file that has findings, the 1-based working-tree lines of its reworded items.
 */
export async function rewordedUserDecisionsByFile(
  root: string,
  files: readonly { readonly path: string; readonly content: string }[],
): Promise<Map<string, number[]>> {
  const found = new Map<string, number[]>();
  // A user decision is written with the verb "decided", so no file without that word can have one.
  if (!files.some(({ content }) => content.includes("decided"))) return found;
  const prefix = await runGit(root, ["rev-parse", "--show-prefix"]);
  if (!prefix.ok) return found;
  const decisionsByPath = new Map<string, MarkdownItem[]>();
  for (const { path, content } of files) {
    const decisions = parseMarkdownRecord(content).model.items.filter(userDecision);
    if (decisions.length > 0) decisionsByPath.set(path, decisions);
  }
  if (decisionsByPath.size === 0) return found;
  const commits =
    prefix.stdout.trim() === "" ? await commitsByPath(root) : undefined;
  if (commits === undefined) {
    for (const { path, content } of files) {
      const lines = await rewordedUserDecisions(root, path, content);
      if (lines.length > 0) found.set(path, lines);
    }
    return found;
  }
  const specs: string[] = [];
  for (const path of decisionsByPath.keys())
    for (const hash of commits.get(path) ?? []) specs.push(`${hash}:./${path}`);
  const texts = new Map<string, string | undefined>();
  const blobs = await blobsAtRevisions(root, specs);
  specs.forEach((spec, index) => texts.set(spec, blobs[index]));
  for (const [path, decisions] of decisionsByPath) {
    const setters = new Map<string, string>();
    let active = decisions;
    for (const hash of commits.get(path) ?? []) {
      if (active.length === 0) break;
      const text = texts.get(`${hash}:./${path}`);
      const items = text === undefined ? [] : parseMarkdownRecord(text).model.items;
      active = active.filter((decision) => {
        const earlier = items.find(({ slug }) => slug === decision.slug);
        const same =
          earlier !== undefined && userDecision(earlier) && earlier.date === decision.date;
        if (same) setters.set(decision.slug, earlier.text);
        return same;
      });
    }
    const lines = decisions
      .filter(({ slug, text }) => setters.has(slug) && collapse(setters.get(slug)!) !== collapse(text))
      .map(({ line }) => line);
    if (lines.length > 0) found.set(path, lines);
  }
  return found;
}
