import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { parseLayout } from "../parser.js";
import { buildSpecModel } from "../spec-model.js";

const fixture = fileURLToPath(
  new URL(
    "../../test/fixtures/expected/transaction-execution.spec",
    import.meta.url,
  ),
);
const canonicalFixtures = [
  "transaction-execution",
  "actor-lifecycle",
  "context-lineage",
  "submission-overlap",
] as const;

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

test("all four canonical Specs parse and retain their high-value structures", async (t) => {
  for (const name of canonicalFixtures) {
    await t.test(name, async () => {
      const source = await readFile(
        fileURLToPath(
          new URL(`../../test/fixtures/expected/${name}.spec`, import.meta.url),
        ),
        "utf8",
      );
      const layout = parseLayout(source);
      const model = buildSpecModel(layout);

      assert.deepEqual(layout.syntaxIssues, []);
      assert.ok(model.name);
      assert.ok(model.modelDefinitions.length > 0);
      assert.ok(model.composition);
      assert.ok(model.composition.uses.length > 0);
      assert.ok(model.composition.boundaries.length > 0);
      assert.ok(
        model.attacks.every((attack) => attack.dispositionText[0]?.text.length),
      );
    });
  }
});

test("tabs at line start are reported as a syntax error", () => {
  const parsed = parseLayout("spec Example\n\tstatus proposed\n");

  assert.ok(parsed.syntaxIssues.some((issue) => issue.kind === "lexer"));
});

test("Langium source layout retains exact CRLF offsets for every line", () => {
  const source = "spec Ranges\r\n  title Greeting\r\n    café λ\r\n";
  const parsed = parseLayout(source);
  const expected = ["spec Ranges", "  title Greeting", "    café λ"];

  assert.deepEqual(
    parsed.lines.slice(0, expected.length).map((line, index) => {
      const range = line.span;
      assert.deepEqual(range, {
        start: source.indexOf(expected[index]!),
        end: source.indexOf(expected[index]!) + expected[index]!.length,
      });
      assert.deepEqual(line.contentSpan, {
        start: range.start + line.indentation.length,
        end: range.end,
      });
      return source.slice(range.start, range.end);
    }),
    expected,
  );
});

test("Spec line nodes retain the Langium source ranges used by codecs", () => {
  const source =
    "spec Ranges\nrequirements\n    R1  title\n      source prose\n";
  const layout = parseLayout(source);
  const model = buildSpecModel(layout);
  const root = model.roots[1]!;
  const entry = root.children[0]!;

  assert.deepEqual(root.span, layout.lines[1]!.span);
  assert.deepEqual(entry.contentSpan, layout.lines[2]!.contentSpan);
});
