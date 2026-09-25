import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { formatSpec, SpecSyntaxError, SpecValidationError } from "../formatter.js";
import { parseLayout } from "../parser.js";
import { buildSpecModel } from "../spec-model.js";
import { validateSpec } from "../validator.js";

const fixtureNames = [
  "transaction-execution",
  "actor-lifecycle",
  "context-lineage",
  "submission-overlap",
] as const;

function fixture(name: string, suffix: string): string {
  return fileURLToPath(new URL(`../../test/fixtures/${name}${suffix}`, import.meta.url));
}

function semanticProjection(source: string) {
  const model = buildSpecModel(parseLayout(source));
  return {
    name: model.name,
    header: model.header,
    requirements: model.requirements.map(({ id, source: sources, must, supersedes }) => ({ id, source: sources, must, supersedes })),
    openItems: model.openItems.map(({ kind, id, description, descriptionContinuations, assumes, outcomes }) => ({
      kind, id, description, descriptionContinuations, assumes, outcomes,
    })),
    modelDefinitions: model.modelDefinitions.map(({ name, expressionLines }) => ({
      name,
      expressionLines: expressionLines.map((line) => line.replace(/^\|\s*/, "")),
    })),
    owners: model.owners.map(({ name }) => name),
    invariants: model.invariants.map(({ id, statement, requirementRefs }) => ({ id, statement, requirementRefs })),
    operations: model.operations.map((operation) => ({
      name: operation.name,
      signature: operation.signature,
      fields: Array.from(operation.fields),
    })),
    composition: model.composition
      ? {
          flow: model.composition.flow,
          uses: model.composition.uses.map((use) => ({ name: use.name, fields: Array.from(use.fields) })),
          boundaries: model.composition.boundaries.map((boundary) => ({
            from: boundary.from,
            to: boundary.to,
            fields: Array.from(boundary.fields),
          })),
        }
      : undefined,
    coverage: model.coverage.map((row) => ({
      requirementId: row.requirementId,
      enforcedByText: row.enforcedByText,
      provenBy: row.provenBy,
      openBy: row.openBy,
    })),
    attacks: model.attacks.map((attack) => ({
      id: attack.id,
      scenario: attack.scenario,
      dispositionText: attack.dispositionText,
    })),
    tests: model.tests.map(({ id, description }) => ({ id, description })),
  };
}

test("all four canonical Specs validate and format idempotently", async (t) => {
  for (const name of fixtureNames) {
    await t.test(name, async () => {
      const source = await readFile(fixture(name, ".spec"), "utf8");
      const formatted = formatSpec(source);

      assert.deepEqual(validateSpec(parseLayout(source)).diagnostics, []);
      assert.equal(formatted, source);
      assert.equal(formatSpec(formatted), formatted);
    });
  }
});

test("mangled lifecycle, lineage, and overlap inputs reach their canonical goldens", async (t) => {
  for (const name of ["actor-lifecycle", "context-lineage", "submission-overlap"] as const) {
    await t.test(name, async () => {
      const source = await readFile(fixture(name, ".input.spec"), "utf8");
      const expected = await readFile(fixture(name, ".expected.spec"), "utf8");
      const formatted = formatSpec(source);

      assert.deepEqual(validateSpec(parseLayout(source)).diagnostics, []);
      assert.equal(formatted, expected);
      assert.equal(formatSpec(formatted), formatted);
      assert.deepEqual(semanticProjection(formatted), semanticProjection(source));
    });
  }
});

test("formatting normalizes CRLF, outer blank lines, trailing spaces, and repeated blank lines", async () => {
  const source = await readFile(fixture("transaction-execution", ".spec"), "utf8");
  const canonical = formatSpec(source);
  const noisy = `\r\n${source.replace("spec TransactionExecution\n", "spec TransactionExecution  \n").replaceAll("\n\n", "\n   \n").replaceAll("\n", "\r\n")}\r\n\r\n`;

  assert.equal(formatSpec(noisy), canonical);
  assert.equal(formatSpec(canonical), canonical);
});

test("compact lists remain compact while block records receive one separator", async () => {
  const source = await readFile(fixture("transaction-execution", ".spec"), "utf8");
  const formatted = formatSpec(source);
  const between = (start: string, end: string) =>
    formatted.slice(formatted.indexOf(start), formatted.indexOf(end)).trimEnd();

  assert.doesNotMatch(between("invariants\n", "operations\n"), /\n\n/);
  assert.doesNotMatch(between("transitions\n", "owner ExecutionRun\n"), /\n\n/);
  assert.doesNotMatch(between("rules\n", "realization effect-v4\n"), /\n\n/);
  const formattedModel = buildSpecModel(parseLayout(formatted));
  const realization = formattedModel.sections.find((section) => section.kind === "realization");
  const outputLines = formatted.split("\n");
  for (const entry of realization?.entries.slice(1) ?? []) {
    assert.notEqual(outputLines[entry.line - 2], "");
  }
  assert.doesNotMatch(formatted.slice(formatted.indexOf("\ntests\n")).trimEnd(), /\n\n/);
  assert.doesNotMatch(formatted, /FB\d+[^\n]*\n\n\s+FB\d+/);
  assert.match(formatted, /R1\n\s+source[\s\S]*?\n\n\s+R2\n/);
  assert.match(formatted, /A1[^\n]*\n\s+blocked-by[^\n]*\n\n\s+A2/);
  assert.match(formatted, /T1[^\n]*\n\s+T2/);
});

test("formatter refuses syntax errors, semantic errors, and unknown top-level structure", async () => {
  const source = await readFile(fixture("transaction-execution", ".spec"), "utf8");
  assert.throws(() => formatSpec("spec Example\n\tstatus proposed\n"), SpecSyntaxError);
  assert.throws(() => formatSpec(`${source}\nunknown top-level value\n`), SpecValidationError);
  assert.throws(() => formatSpec(source.replace(/^coverage\n[\s\S]*?(?=^attacks$)/m, "")), SpecValidationError);
});
