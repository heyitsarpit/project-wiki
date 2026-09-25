import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { parseLayout } from "../parser.js";
import { validateSpec } from "../validator.js";

const fixture = fileURLToPath(
  new URL("../../test/fixtures/transaction-execution.spec", import.meta.url),
);

async function canonicalSource() {
  return readFile(fixture, "utf8");
}

test("canonical Spec passes semantic validation", async () => {
  const result = validateSpec(parseLayout(await canonicalSource()));

  assert.deepEqual(result.diagnostics, []);
});

test("duplicate stable IDs are rejected", async () => {
  const source = (await canonicalSource()).replace(
    "A4 close the UI while confirmation is pending",
    "A3 close the UI while confirmation is pending",
  );
  const result = validateSpec(parseLayout(source));

  assert.ok(result.diagnostics.some((diagnostic) => diagnostic.code === "DUPLICATE_ID"));
});

test("explicit references must resolve", async () => {
  const source = (await canonicalSource()).replace(
    /^implements\s+R1 R2 R3 R4$/m,
    "implements R1 R2 R3 R99",
  );
  const result = validateSpec(parseLayout(source));

  assert.ok(result.diagnostics.some((diagnostic) => diagnostic.code === "UNRESOLVED_REFERENCE" && diagnostic.message.includes("R99")));
});

test("every requirement needs exactly one coverage row", async () => {
  const source = (await canonicalSource()).replace(/^coverage\n[\s\S]*?(?=^attacks$)/m, "");
  const result = validateSpec(parseLayout(source));

  assert.ok(result.diagnostics.some((diagnostic) => diagnostic.code === "REQUIREMENT_COVERAGE_MISSING"));
});

test("an attack must have exactly one disposition", async () => {
  const source = (await canonicalSource()).replace(
    "    outcome     interruption cancels scoped work and publishes Failed{Interrupted}",
    "    outcome     interruption cancels scoped work and publishes Failed{Interrupted}\n    blocked-by  scoped confirmation",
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
