import { lstatSync, readFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";

/** The default records folder name, used when `wk.config.json` does not set `dir`. */
export const DEFAULT_RECORDS_DIR = "wiki";

/** The project config file at the repository root. */
export const PROJECT_CONFIG_FILE = "wk.config.json";

const reservedNames = new Set([".git", "node_modules"]);

/**
 * The records folder at a repository root, holding plans/ and tasks/.
 * Live binding: `configureRecordsDir(root)` sets it, once per process entry point (CLI start,
 * each application request, daemon start). Source never writes the name; text that mentions a
 * records path builds it from RECORDS_DIR or `recordsPath()`.
 */
export let RECORDS_DIR: string = DEFAULT_RECORDS_DIR;

/** Join a records-relative path onto the records folder: `recordsPath("plans")`. */
export function recordsPath(...segments: string[]): string {
  return [RECORDS_DIR, ...segments].join("/");
}

/**
 * Whether a repository-relative path is a record source: a Plan under `plans/`, a Task or log under
 * `tasks/`, a Spec under `specs/`, or a Markdown file anywhere, all inside the records folder.
 * Nothing outside the records folder is ever read.
 */
export function isRecordSourcePath(path: string): boolean {
  const prefix = `${RECORDS_DIR}/`;
  if (!path.startsWith(prefix)) return false;
  const rest = path.slice(prefix.length);
  const extension = extname(path);
  return (
    extension === ".md" ||
    (rest.startsWith("plans/") && extension === ".plan") ||
    (rest.startsWith("tasks/") && extension === ".task") ||
    ((rest.startsWith("tasks/") || rest.startsWith("specs/")) &&
      extension === ".log") ||
    (rest.startsWith("specs/") && extension === ".spec")
  );
}

/** Whether a path may hold a Spec: `<records>/specs/**.spec`. */
export function isSpecPath(path: string): boolean {
  return path.startsWith(`${RECORDS_DIR}/specs/`) && extname(path) === ".spec";
}

/** Escape a literal for use inside a RegExp source. */
export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Validate a configured folder name; returns an error message or undefined when valid. */
export function recordsDirProblem(dir: unknown): string | undefined {
  if (typeof dir !== "string" || dir.trim() === "")
    return `"dir" must be a non-empty relative folder name.`;
  if (dir.startsWith("/") || /^[A-Za-z]:/.test(dir) || dir.includes("\\"))
    return `"dir" must be a relative path with forward slashes: ${dir}`;
  const segments = dir.split("/");
  if (segments.some((s) => s === "" || s === "." || s === ".."))
    return `"dir" must not contain empty, "." or ".." segments: ${dir}`;
  if (segments.some((s) => reservedNames.has(s)))
    return `"dir" must not use a reserved folder (${[...reservedNames].join(", ")}): ${dir}`;
  return undefined;
}

/** Read `dir` from `<root>/wk.config.json`; a missing file means the default. Throws on a bad file. */
export function readRecordsDir(root: string): string {
  const file = join(root, PROJECT_CONFIG_FILE);
  let text: string;
  try {
    if (lstatSync(file).isSymbolicLink())
      throw new Error(`${PROJECT_CONFIG_FILE} must not be a symlink.`);
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      (error.code === "ENOENT" || error.code === "ENOTDIR")
    )
      return DEFAULT_RECORDS_DIR;
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(
      `${PROJECT_CONFIG_FILE} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw new Error(
      `${PROJECT_CONFIG_FILE} must be a JSON object like {"dir": "wiki"}.`,
    );
  const dir = (parsed as { dir?: unknown }).dir;
  if (dir === undefined) return DEFAULT_RECORDS_DIR;
  const problem = recordsDirProblem(dir);
  if (problem) throw new Error(`${PROJECT_CONFIG_FILE}: ${problem}`);
  return dir as string;
}

/** Resolve the records folder for a repository root and make it the process's RECORDS_DIR. */
export function configureRecordsDir(root: string): string {
  RECORDS_DIR = readRecordsDir(resolve(root));
  return RECORDS_DIR;
}

/**
 * Whether `directory` is a repository root: it holds its records folder (named by its own
 * wk.config.json, default `wiki`) as a real directory. An unreadable config counts as not a root.
 */
export function hasRecordsFolder(directory: string): boolean {
  try {
    const details = lstatSync(join(directory, readRecordsDir(directory)));
    return details.isDirectory() && !details.isSymbolicLink();
  } catch {
    return false;
  }
}
