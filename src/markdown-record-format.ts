import { stepPattern } from "./markdown-records.js";
import { fencedLines, maskedLines, withoutCodeSpans } from "./markdown-scan.js";
import { renderTag, scanTags, tagVerbs } from "./record-tags.js";

/**
 * The canonical spelling of a Markdown record's frontmatter and inline tags.
 *
 * When to use: `wk format` on a `.md` file under the records folder, after the table formatter. It
 * changes spacing only: a frontmatter line that does not read as one of the known shapes, a bracket
 * that is not a tag, and everything in code spans, fences and tables stay as written.
 *
 * Details: `<kind> <name>` and `supersedes <link>` take single spaces; `status` takes one space
 * before its step, history steps are indented four spaces, and a step is `<value> [<judge>] <date>
 * [<links>]` with links joined by `, `. A tag is `[<verb>: <judge> <date>(; <detail>)]`.
 */

const frontmatterClose = /^---\s*$/;
const frontmatterOpen = /^\uFEFF?---\s*$/;

/** One status step as it is written, or undefined when the text is not a step. */
function canonicalStep(text: string): string | undefined {
  const parts = stepPattern.exec(text.trim().replace(/\s+/g, " "));
  if (!parts) return undefined;
  const links =
    parts[4] === undefined
      ? ""
      : ` [${parts[4]
          .split(",")
          .map((link) => link.trim())
          .filter(Boolean)
          .join(", ")}]`;
  return `${parts[1]}${parts[2] === undefined ? "" : ` ${parts[2]}`} ${parts[3]}${links}`;
}

function frontmatterLine(text: string): string {
  const content = text.trimEnd();
  if (content.trim() === "") return text;
  const indented = /^\s/.test(content);
  if (indented) {
    const step = canonicalStep(content);
    return step === undefined ? text : `    ${step}`;
  }
  const [word = "", ...rest] = content.trim().split(/\s+/);
  const value = rest.join(" ");
  if (word === "status") {
    const step = canonicalStep(value);
    return step === undefined ? text : `status ${step}`;
  }
  if (word === "supersedes" && rest.length === 1) return `supersedes ${value}`;
  return text;
}

const looseTag = new RegExp(`\\[\\s*(${tagVerbs.join("|")})\\s*:([^\\[\\]\\n]*)\\]`, "g");

/** The tags of one line spelled canonically; columns outside code spans only. */
function canonicalTags(line: string, masked = withoutCodeSpans(line)): string {
  let output = "";
  let from = 0;
  for (const match of masked.matchAll(looseTag)) {
    const end = match.index + match[0].length;
    if (masked[end] === "(") continue;
    const raw = line.slice(match.index, end);
    const inner = raw.slice(raw.indexOf(":") + 1, -1);
    const [head = "", ...detail] = inner.split(";");
    const candidate = `[${match[1]}: ${head.trim().replace(/\s+/g, " ")}${detail.length ? `; ${detail.join(";").trim()}` : ""}]`;
    const [found, ...more] = scanTags(candidate);
    if (!found?.tag || more.length > 0) continue;
    const { start: _start, end: _end, ...tag } = found.tag;
    output += line.slice(from, match.index) + renderTag(tag);
    from = end;
  }
  return output + line.slice(from);
}

/**
 * Format one Markdown file's frontmatter and tags.
 *
 * Details: a file without a closed frontmatter block that opens with `<kind> <name>` keeps its
 * frontmatter as written; tag spelling is normalised in every file. Line endings are kept.
 */
export function formatMarkdownRecord(source: string): string {
  const lines = source.split("\n");
  const body = lines.map((line) => line.replace(/\r$/, ""));
  const cr = (index: number) => (lines[index]!.endsWith("\r") ? "\r" : "");
  let bodyStart = 0;
  const output: string[] = [];
  const close = body.findIndex(
    (line, index) => index > 0 && frontmatterClose.test(line),
  );
  const firstIndex = body.findIndex(
    (line, index) => index > 0 && index < close && line.trim() !== "",
  );
  if (
    frontmatterOpen.test(body[0] ?? "") &&
    close > 0 &&
    firstIndex > 0 &&
    /^[A-Za-z][A-Za-z0-9-]*\s+\S+\s*$/.test(body[firstIndex]!)
  ) {
    output.push(lines[0]!);
    for (let index = 1; index < close; index += 1) {
      const text = body[index]!;
      output.push(
        (index === firstIndex ? text.trim().replace(/\s+/g, " ") : frontmatterLine(text)) +
          cr(index),
      );
    }
    output.push(lines[close]!);
    bodyStart = close + 1;
  }
  const fenced = fencedLines(body);
  const maskedBody = maskedLines(body);
  for (let index = bodyStart; index < lines.length; index += 1) {
    const text = body[index]!;
    output.push(
      fenced[index] || /^\s*\|/.test(text) ? lines[index]! : canonicalTags(text, maskedBody[index]!) + cr(index),
    );
  }
  return output.join("\n");
}
