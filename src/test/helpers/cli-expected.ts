import { readFile } from "node:fs/promises";

import { CLI_NAME, CLI_TITLE } from "../../workflow-cli/program.js";

/**
 * Expected CLI fixtures write the installed command name as `{{cli}}` and the
 * help banner title as `{{title}}`, so fixtures do not hard-code CLI_NAME.
 */
const FIXTURE_NAME_WIDTH = "workflow".length;

/**
 * Help examples pad the command to a fixed column, so the spaces after a command depend on the
 * name's length. Fixtures were written with an 8-character name; shift that first padding run.
 */
function substituteLine(line: string): string {
  const count = line.split("{{cli}}").length - 1;
  if (count === 0) return line;
  const delta = count * (FIXTURE_NAME_WIDTH - CLI_NAME.length);
  return line
    .replaceAll("{{cli}}", CLI_NAME)
    .replace(/(?<=\S) {2,}(?=\S)/, (run) =>
      " ".repeat(Math.max(2, run.length + delta)),
    );
}

function substitutePlaceholders(value: unknown): unknown {
  if (typeof value === "string")
    return value
      .split("\n")
      .map(substituteLine)
      .join("\n")
      .replaceAll("{{title}}", CLI_TITLE);
  if (Array.isArray(value)) return value.map(substitutePlaceholders);
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        substitutePlaceholders(entry),
      ]),
    );
  return value;
}

/** Load an expected CLI fixture JSON file with placeholders substituted. */
export async function readExpectedFixture<T = unknown>(
  path: string,
): Promise<T> {
  const substituted = substitutePlaceholders(
    JSON.parse(await readFile(path, "utf8")),
  );
  const unknown = JSON.stringify(substituted).match(/\{\{\s*\w+\s*\}\}/);
  if (unknown !== null)
    throw new Error(`Unknown placeholder ${unknown[0]} in fixture ${path}`);
  return substituted as T;
}
