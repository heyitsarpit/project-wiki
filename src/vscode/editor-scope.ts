import { RECORDS_DIR, isSpecPath } from "../records-dir.js";

/** The VS Code languages the extension owns. */
export const artifactLanguages = [
  "code-spec",
  "code-plan",
  "code-task",
  "code-log",
] as const;

/**
 * Markdown records: VS Code's own Markdown language, claimed only under a records folder.
 *
 * Details: the extension adds hover, definition, references and diagnostics providers for these
 * files and leaves the language, its grammar and its formatter to VS Code.
 */
export const markdownRecordSelector = {
  language: "markdown",
  pattern: "**/wiki/**/*.md",
} as const;

/** Whether a repository-relative path is a Markdown record: a `.md` file inside the records folder. */
export function isMarkdownRecordPath(path: string): boolean {
  return path.startsWith(`${RECORDS_DIR}/`) && path.endsWith(".md");
}

/** Whether a repository-relative path is a file the editor features serve. */
export function isEditorPath(path: string): boolean {
  if (
    !path ||
    path.includes("\\") ||
    path.includes("\0") ||
    path.startsWith("/") ||
    /^[A-Za-z]:/.test(path) ||
    path.split("/").some((part) => !part || part === "." || part === "..")
  )
    return false;
  if (isSpecPath(path) || isMarkdownRecordPath(path)) return true;
  if (path.startsWith(`${RECORDS_DIR}/plans/`) && path.endsWith(".plan"))
    return true;
  if (
    (path.startsWith(`${RECORDS_DIR}/tasks/`) ||
      path.startsWith(`${RECORDS_DIR}/specs/`)) &&
    path.endsWith(".log")
  )
    return true;
  return path.startsWith(`${RECORDS_DIR}/tasks/`) && path.endsWith(".task");
}
