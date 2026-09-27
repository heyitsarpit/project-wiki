import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { parseLayout } from "../parser.js";
import { validateSpec } from "../validator.js";

const fixture = fileURLToPath(
  new URL("../../test/fixtures/expected/transaction-execution.spec", import.meta.url),
);
const lineageFixture = fileURLToPath(
  new URL("../../test/fixtures/expected/context-lineage.spec", import.meta.url),
);

async function canonicalSource() {
  return readFile(fixture, "utf8");
}

async function lineageSource() {
  return readFile(lineageFixture, "utf8");
}

test("canonical Spec passes semantic validation", async () => {
  const result = validateSpec(parseLayout(await canonicalSource()));

  assert.deepEqual(result.diagnostics, []);
});

test("all four canonical Specs pass semantic validation", async (t) => {
  for (const name of [
    "transaction-execution",
    "actor-lifecycle",
    "context-lineage",
    "submission-overlap",
  ]) {
    await t.test(name, async () => {
      const source = await readFile(
        fileURLToPath(new URL(`../../test/fixtures/expected/${name}.spec`, import.meta.url)),
        "utf8",
      );
      assert.deepEqual(validateSpec(parseLayout(source)).diagnostics, []);
    });
  }
});

test("duplicate stable IDs are rejected", async () => {
  const source = (await canonicalSource()).replace(
    "A4 close the UI while confirmation is pending",
    "A3 close the UI while confirmation is pending",
  );
  const result = validateSpec(parseLayout(source));

  assert.ok(result.diagnostics.some((diagnostic) => diagnostic.code === "DUPLICATE_ID"));
});

test("qualified local references must resolve", async () => {
  const source = (await canonicalSource()).replace(
    /(proven-by\s+)\[@T1\]/,
    "$1[@spec.TransactionExecution.T99]",
  );
  const result = validateSpec(parseLayout(source));

  assert.ok(
    result.diagnostics.some(
      (diagnostic) =>
        diagnostic.code === "UNRESOLVED_REFERENCE" && diagnostic.message.includes("T99"),
    ),
  );
});

test("bare same-file references validate and retain their stable IDs", async () => {
  const source = (await canonicalSource()).replaceAll("@spec.TransactionExecution.", "@");
  const result = validateSpec(parseLayout(source));

  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(
    result.model.coverage.map((row) => row.requirementRef),
    ["@R1", "@R2", "@R3", "@R4"],
  );
  assert.deepEqual(result.model.coverage[0]?.provenBy, ["@T1"]);
});

test("every requirement needs exactly one coverage row", async () => {
  const source = (await canonicalSource()).replace(/^coverage\n[\s\S]*?(?=^attacks$)/m, "");
  const result = validateSpec(parseLayout(source));

  assert.ok(
    result.diagnostics.some((diagnostic) => diagnostic.code === "REQUIREMENT_COVERAGE_MISSING"),
  );
});

test("coverage may expose one proposed open obligation instead of a proof", async () => {
  const source = await lineageSource();
  const result = validateSpec(parseLayout(source));
  const row = result.model.coverage.find((item) => item.requirementId === "R4");

  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(row?.openBy, ["@RK2"]);
  assert.deepEqual(row?.provenBy, []);
});

test("coverage cannot claim both evidence lanes or neither", async () => {
  const source = await lineageSource();
  const both = validateSpec(
    parseLayout(
      source.replace(/^(\s*)open-by\s+\[@RK2\]$/m, "$1proven-by [@T7]\n$1open-by [@RK2]"),
    ),
  );
  const neither = validateSpec(
    parseLayout(
      source.replace(
        /^(\s*)open-by\s+\[@RK2\]$/m,
        "$1enforced-by [@I5], reconcileOwnedContextDebtBatch step 2",
      ),
    ),
  );

  assert.ok(both.diagnostics.some((diagnostic) => diagnostic.code === "COVERAGE_EVIDENCE"));
  assert.ok(neither.diagnostics.some((diagnostic) => diagnostic.code === "COVERAGE_EVIDENCE"));
});

test("open coverage references resolve and remain proposed-only", async () => {
  const source = await lineageSource();
  const unresolved = validateSpec(
    parseLayout(source.replace(/(open-by\s+)\[@RK2\]/, "$1[@spec.ContextLineage.RK99]")),
  );
  const accepted = validateSpec(
    parseLayout(source.replace(/^status\s+proposed$/m, "status       accepted")),
  );

  assert.ok(
    unresolved.diagnostics.some(
      (diagnostic) =>
        diagnostic.code === "UNRESOLVED_REFERENCE" && diagnostic.message.includes("RK99"),
    ),
  );
  assert.ok(accepted.diagnostics.some((diagnostic) => diagnostic.code === "COVERAGE_OPEN_STATUS"));
});

test("an attack must have exactly one disposition", async () => {
  const source = (await canonicalSource()).replace(
    "        outcome  interruption cancels scoped work and publishes Failed{Interrupted}",
    "        outcome  interruption cancels scoped work and publishes Failed{Interrupted}\n        blocked-by  scoped confirmation",
  );
  const result = validateSpec(parseLayout(source));

  assert.ok(result.diagnostics.some((diagnostic) => diagnostic.code === "ATTACK_DISPOSITION"));
});

test("a Spec may have at most one primary owner", async () => {
  const source = (await canonicalSource()).replace(
    /^operations$/m,
    "owner ProgressJournal\n  lifetime one execution\noperations",
  );
  const result = validateSpec(parseLayout(source));

  assert.ok(result.diagnostics.some((diagnostic) => diagnostic.code === "OWNER_CARDINALITY"));
});
