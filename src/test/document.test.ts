import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { parseDocument, validateDocument } from "../document.js";
import { formatDocument } from "../formatter.js";

const markdownFixtures = [
  "transaction-execution",
  "actor-lifecycle",
  "context-lineage",
  "submission-overlap",
] as const;

function fixture(name: string, extension: string): string {
  return fileURLToPath(new URL(`../../test/fixtures/${name}${extension}`, import.meta.url));
}

test("Markdown fixtures parse, validate, preserve outside text, and round-trip idempotently", async (t) => {
  for (const name of markdownFixtures) {
    await t.test(name, async () => {
      const source = await readFile(fixture(name, ".md"), "utf8");
      const extracted = await readFile(fixture(name, ".spec"), "utf8");
      const document = parseDocument(source, "markdown");
      const result = validateDocument(document);
      const formatted = formatDocument(document);

      assert.deepEqual(document.documentIssues, []);
      assert.deepEqual(document.layout.syntaxIssues, []);
      assert.deepEqual(result.diagnostics, []);
      assert.equal(document.body, extracted);
      assert.ok(formatted.startsWith(document.prefix));
      assert.ok(formatted.endsWith(document.suffix));
      assert.equal(formatDocument(parseDocument(formatted, "markdown")), formatted);
    });
  }
});

test("Markdown parser reports missing, multiple, and unclosed Spec fences", () => {
  assert.equal(parseDocument("# No DSL here\n", "markdown").documentIssues[0]?.code, "SPEC_FENCE_MISSING");
  assert.equal(
    parseDocument("```spec\nspec A\n```\n```spec\nspec B\n```\n", "markdown").documentIssues[0]?.code,
    "SPEC_FENCE_MULTIPLE",
  );
  const unclosed = parseDocument("# Title\n```spec\nspec A\n", "markdown");
  assert.equal(unclosed.documentIssues[0]?.code, "SPEC_FENCE_UNCLOSED");
  assert.equal(unclosed.documentIssues[0]?.line, 2);
});

test("Markdown diagnostics use original document line numbers", () => {
  const syntax = parseDocument("# Title\n\n```spec\nspec Example\n\tstatus proposed\n```\n", "markdown");
  assert.equal(syntax.layout.syntaxIssues[0]?.line, 5);

  const semantic = parseDocument(
    "# Title\n\n```spec\nspec Example\nstatus proposed\nbasis inferred\nlocation x\nrequirements\n    R1\n```\n",
    "markdown",
  );
  const result = validateDocument(semantic);
  assert.ok(result.diagnostics.some((diagnostic) => diagnostic.code === "REQUIREMENT_FIELDS" && diagnostic.line === 9));
});
