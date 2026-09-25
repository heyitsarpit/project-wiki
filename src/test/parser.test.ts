import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { parseLayout } from "../parser.js";
import { buildSpecModel } from "../spec-model.js";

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

test("the canonical line AST projects to typed requirements and verification data", async () => {
  const source = await readFile(fixture, "utf8");
  const model = buildSpecModel(parseLayout(source));

  assert.equal(model.name, "TransactionExecution");
  assert.equal(model.requirements.length, 4);
  assert.equal(model.requirements[0]?.source.length, 1);
  assert.equal(model.requirements[0]?.must.length, 1);
  assert.equal(model.owners.length, 1);
  assert.equal(model.invariants.length, 6);
  assert.equal(model.coverage.length, 4);
  assert.equal(model.attacks.length, 5);
  assert.equal(model.tests.length, 5);
});

test("tabs at line start are reported as a syntax error", () => {
  const parsed = parseLayout("spec Example\n\tstatus proposed\n");

  assert.ok(parsed.syntaxIssues.some((issue) => issue.kind === "lexer"));
});
