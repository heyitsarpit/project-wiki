import type { RepositoryDiscovery } from "./repository-discovery.js";

/** The text of a record file in the discovery, or undefined when it has none. */
export function sourceOf(
  discovery: RepositoryDiscovery,
  path: string,
): string | undefined {
  const spec = discovery.specs.find((artifact) => artifact.path === path);
  if (spec)
    return (
      spec.source ??
      spec.model.lines
        .map(({ indentation, content }) => `${indentation}${content}`)
        .join("\n")
    );
  return [
    ...discovery.plans,
    ...discovery.epics,
    ...discovery.logs,
    ...discovery.phases,
  ].find((artifact) => artifact.path === path)?.source;
}

/**
 * The object's lines, dedented: its first line and every blank or deeper line
 * after it.
 */
export function excerpt(source: string, line: number): string {
  const lines = source.split("\n");
  const first = lines[line - 1];
  if (first === undefined) return "";
  const indentation = /^\s*/.exec(first)![0].length;
  let end = line;
  while (
    end < lines.length &&
    (!lines[end]!.trim() || /^\s*/.exec(lines[end]!)![0].length > indentation)
  )
    end += 1;
  while (end > line && !lines[end - 1]!.trim()) end -= 1;
  return lines
    .slice(line - 1, end)
    .map((text) =>
      text.slice(Math.min(indentation, /^\s*/.exec(text)![0].length)),
    )
    .join("\n");
}

/** `@spec.Turn.R2` to `@spec.Turn`. */
export function recordOf(id: string): string {
  return id.split(".").slice(0, 2).join(".");
}

/** Whitespace collapsed to single spaces and cut to `max` characters. */
export function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}

/** Text up to and including its first sentence end (`.`, `!` or `?` then a space). */
export function firstSentence(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const end = /[.!?](?:\s|$)/.exec(flat);
  return end ? flat.slice(0, end.index + 1) : flat;
}

/**
 * One short line naming a declared item or whole record.
 *
 * Details: a whole record is its `title` line, or else its first line; an
 * object is its first line without the id, or, when the id stands alone, its
 * first `must`, `should` or `may` line, or else its second line, without the
 * keyword.
 */
export function itemTitle(id: string, text: string, max = 100): string {
  const lines = text.split("\n").filter((line) => line.trim());
  if (recordOf(id) === id) {
    const title = lines.find((line) => /^title\s+\S/.test(line));
    return oneLine(
      title ? title.replace(/^title\s+/, "") : (lines[0] ?? ""),
      max,
    );
  }
  const first = lines[0]?.trim() ?? "";
  const rest = /^\S+\s+(\S.*)$/.exec(first)?.[1];
  if (rest !== undefined) return oneLine(rest, max);
  const keyed = lines
    .slice(1)
    .find((line) => /^\s*(?:must|must_not|should|may)\s/.test(line));
  const next = keyed ?? lines[1] ?? first;
  return oneLine(next.trim().replace(/^[a-z_]+\s{2,}/, ""), max);
}
