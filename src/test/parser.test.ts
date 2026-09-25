import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { parseLayout } from "../parser.js";

const fixture = fileURLToPath(
  new URL("../../test/fixtures/transaction-execution.spec", import.meta.url),
);

test("Langium parses every physical line in the canonical Spec block", async () => {
  const source = await readFile(fixture, "utf8");
  const parsed = parseLayout(source);

  assert.deepEqual(parsed.syntaxIssues, []);
  assert.ok(parsed.lines.length > 200);
  assert.equal(parsed.lines[0]?.content, "spec TransactionExecution");
  assert.ok(parsed.lines.some((line) => line.content === "tests"));
});

test("tabs at line start are reported as a syntax error", () => {
  const parsed = parseLayout("spec Example\n\tstatus proposed\n");

  assert.ok(parsed.syntaxIssues.some((issue) => issue.kind === "lexer"));
});
