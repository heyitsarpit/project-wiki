import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { parseDocument, validateDocument } from "../document.js";
import { formatDocument, SpecDocumentError } from "../formatter.js";

function fixture(
  name: string,
  area: "input" | "expected",
  extension: string,
): string {
  return fileURLToPath(
    new URL(
      `../../test/fixtures/${area}/${name}.${extension}`,
      import.meta.url,
    ),
  );
}

test("Markdown preserves surrounding CRLF bytes and formats only its Spec fence", async () => {
  const input = await readFile(
    fixture("markdown-preservation", "input", "md"),
    "utf8",
  );
  const expectedMarkdown = await readFile(
    fixture("markdown-preservation", "expected", "md"),
    "utf8",
  );
  const source = input.replace(/\n/g, "\r\n");
  const document = parseDocument(source, "markdown");
  const expectedDocument = parseDocument(expectedMarkdown, "markdown");
  const body = expectedDocument.body;
  const result = validateDocument(document);
  const formatted = formatDocument(document);
  const expected = `${document.prefix}${body}${document.suffix}`;

  assert.deepEqual(document.documentIssues, []);
  assert.deepEqual(document.layout.syntaxIssues, []);
  assert.deepEqual(result.diagnostics, []);
  assert.equal(
    document.body,
    source.slice(
      source.indexOf("```spec\r\n") + "```spec\r\n".length,
      source.indexOf("```\r\ntail"),
    ),
  );
  assert.equal(formatted, expected);
  assert.ok(
    formatted.includes("RK1  retry behavior remains explicitly unresolved\n"),
  );
  assert.equal(document.prefix, expectedDocument.prefix.replace(/\n/g, "\r\n"));
  assert.equal(document.suffix, expectedDocument.suffix.replace(/\n/g, "\r\n"));
  assert.ok(formatted.includes("before fence punctuation: a:b -> c?\r\n\r\n"));
  assert.ok(formatted.endsWith("tail with punctuation: done\r\n"));
  assert.equal(formatDocument(parseDocument(formatted, "markdown")), formatted);
});

test("Markdown Spec source ranges point into the original document", () => {
  const source =
    "# Intro\r\n```spec\r\nspec Offset\r\nstatus proposed\r\n```\r\n";
  const document = parseDocument(source, "markdown");
  const header = document.layout.lines[0]!;
  const expectedStart = source.indexOf("spec Offset");

  assert.equal(document.layout.sourceOffset, expectedStart);
  assert.deepEqual(header.span, {
    start: expectedStart,
    end: expectedStart + "spec Offset".length,
  });
  assert.equal(source.slice(header.span.start, header.span.end), "spec Offset");
});

test("Markdown parser reports missing, multiple, and unclosed Spec fences", () => {
  assert.equal(
    parseDocument("# No DSL here\n", "markdown").documentIssues[0]?.code,
    "SPEC_FENCE_MISSING",
  );
  assert.equal(
    parseDocument("```spec\nspec A\n```\n```spec\nspec B\n```\n", "markdown")
      .documentIssues[0]?.code,
    "SPEC_FENCE_MULTIPLE",
  );
  const unclosed = parseDocument("# Title\n```spec\nspec A\n", "markdown");
  assert.equal(unclosed.documentIssues[0]?.code, "SPEC_FENCE_UNCLOSED");
  assert.equal(unclosed.documentIssues[0]?.line, 2);
});

test("Markdown formatter fails closed on missing, multiple, and unclosed fences", () => {
  const malformed = [
    "# No fence\n",
    "```spec\nspec A\n```\n```spec\nspec B\n```\n",
    "# Title\n```spec\nspec A\n",
  ];
  for (const source of malformed) {
    assert.throws(
      () => formatDocument(parseDocument(source, "markdown")),
      SpecDocumentError,
    );
  }
});

test("Markdown diagnostics use original document line numbers", () => {
  const syntax = parseDocument(
    "# Title\n\n```spec\nspec Example\n\tstatus proposed\n```\n",
    "markdown",
  );
  assert.equal(syntax.layout.syntaxIssues[0]?.line, 5);

  const semantic = parseDocument(
    "# Title\n\n```spec\nspec Example\nstatus proposed\nbasis inferred\nlocation x\nrequirements\n    R1\n```\n",
    "markdown",
  );
  const result = validateDocument(semantic);
  assert.ok(
    result.diagnostics.some(
      (diagnostic) =>
        diagnostic.code === "REQUIREMENT_FIELDS" && diagnostic.line === 9,
    ),
  );
});
