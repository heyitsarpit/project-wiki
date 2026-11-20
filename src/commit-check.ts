import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  checkRepositoryOnce,
  readCheckedRepositoryLinks,
} from "./checked-repository.js";
import { runGit } from "./git-run.js";
import type { RepositoryDiagnostic } from "./repository-discovery.js";
import { declaredObjects } from "./workflow-links.js";

/**
 * The commit-message check behind `wk check --commit FILE`, for a commit-msg hook.
 *
 * When to use: before a commit is made. It reads one message file and says whether its subject names
 * a listed area and every record its `Refs:` trailer names exists. It reads the repository for the
 * records and the project config; it never reports the repository's own findings.
 *
 * Details: a line starting with `#` is a comment and is ignored, as `git commit` does. The subject is
 * the first line left. `Merge `, `Revert `, `fixup!`, `squash!` and `amend!` subjects skip the area
 * check. `Refs:` is read with `git interpret-trailers --parse`, so only the final trailer paragraph
 * counts; its values are record links separated by spaces or commas.
 */

const areaFreeSubject = /^(?:Merge |Revert |fixup! |squash! |amend! )/;
const subjectArea = /^([^\s:][^:]*):(?:\s|$)/;

interface MessageLine {
  readonly text: string;
  /** 1-based line in the message file. */
  readonly line: number;
}

/** The text of the message file; a file that is not there is one plain error. */
async function readMessage(messageFile: string): Promise<string> {
  try {
    return await readFile(resolve(messageFile), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new Error(`Commit message file ${messageFile} not found.`);
    throw error;
  }
}

/** The message's lines without `#` comment lines, each with its place in the file. */
function messageLines(text: string): MessageLine[] {
  return text
    .split(/\r?\n/)
    .map((line, index) => ({ text: line, line: index + 1 }))
    .filter(({ text: line }) => !line.startsWith("#"));
}

/** The values of the `Refs:` trailers of a message, each with the file line it is on. */
async function refsValues(
  root: string,
  lines: readonly MessageLine[],
): Promise<
  | { readonly ok: true; readonly refs: readonly { value: string; line: number }[] }
  | { readonly ok: false; readonly message: string }
> {
  const result = await runGit(
    root,
    ["interpret-trailers", "--parse"],
    `${lines.map(({ text }) => text).join("\n")}\n`,
  );
  if (!result.ok) return { ok: false, message: result.message };
  const values = result.stdout
    .split("\n")
    .flatMap((line) => {
      const value = /^refs:\s*(.*)$/i.exec(line)?.[1];
      return value === undefined ? [] : [value];
    });
  // The trailers are the last paragraph, so they are the last `Refs:` lines written.
  const written = lines.filter(({ text }) => /^refs:/i.test(text));
  const first = written.length - values.length;
  const refs = values.map((value, index) => ({
    value,
    line: written[first + index]?.line ?? lines.at(-1)?.line ?? 1,
  }));
  return { ok: true, refs };
}

/** The findings of one commit message file; empty when the message is fine. */
export async function checkCommitMessage(
  rootDirectory: string,
  messageFile: string,
): Promise<RepositoryDiagnostic[]> {
  const root = resolve(rootDirectory);
  const filePath = messageFile;
  const lines = messageLines(await readMessage(messageFile));
  if (lines.every(({ text }) => text.trim() === ""))
    return [
      {
        filePath,
        line: 1,
        code: "COMMIT_EMPTY",
        message: "The commit message is empty: write a subject line.",
      },
    ];
  const checked = await checkRepositoryOnce(root);
  const config = readCheckedRepositoryLinks(checked)?.config ?? {};
  const diagnostics: RepositoryDiagnostic[] = [];
  const subject = lines.find(({ text }) => text.trim() !== "");
  if (subject && config.areas !== undefined && !areaFreeSubject.test(subject.text)) {
    const area = subjectArea.exec(subject.text)?.[1]?.trim();
    if (area === undefined || !config.areas.includes(area))
      diagnostics.push({
        filePath,
        line: subject.line,
        code: "COMMIT_AREA",
        message: `The subject must start with a listed area and a colon (${config.areas.join(", ")}): ${subject.text}`,
      });
  }
  const trailers = await refsValues(root, lines);
  if (!trailers.ok)
    return [
      ...diagnostics,
      {
        filePath,
        line: 1,
        code: "COMMIT_TRAILERS",
        message: `git could not read the trailers: ${trailers.message}`,
      },
    ];
  const declared = declaredObjects(checked.discovery);
  for (const { value, line } of trailers.refs)
    for (const token of value.split(/[\s,]+/).filter(Boolean))
      if (!declared.has(token))
        diagnostics.push({
          filePath,
          line,
          code: "UNRESOLVED_PROSE_REFERENCE",
          message: `Refs: ${token} does not resolve to a record or item.`,
        });
  return diagnostics;
}
