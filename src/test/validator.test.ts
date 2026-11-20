import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { parseLayout } from "../parser.js";
import { buildSpecModel } from "../spec-model.js";
import { validateSpec } from "../validator.js";

const fixture = fileURLToPath(
  new URL(
    "../../test/fixtures/expected/transaction-execution.spec",
    import.meta.url,
  ),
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
        fileURLToPath(
          new URL(`../../test/fixtures/expected/${name}.spec`, import.meta.url),
        ),
        "utf8",
      );
      assert.deepEqual(validateSpec(parseLayout(source)).diagnostics, []);
    });
  }
});

test("duplicate stable IDs are rejected", async () => {
  const source = (await canonicalSource()).replace(
    "A4  close the UI while confirmation is pending",
    "A3  close the UI while confirmation is pending",
  );
  const result = validateSpec(parseLayout(source));

  assert.ok(
    result.diagnostics.some((diagnostic) => diagnostic.code === "DUPLICATE_ID"),
  );
});

test("qualified local references must resolve", async () => {
  const source = (await canonicalSource()).replace(
    /(proven_by\s+)\[@T1\]/,
    "$1[@spec.TransactionExecution.T99]",
  );
  const result = validateSpec(parseLayout(source));

  assert.ok(
    result.diagnostics.some(
      (diagnostic) =>
        diagnostic.code === "UNRESOLVED_REFERENCE" &&
        diagnostic.message.includes("T99"),
    ),
  );
});

test("structural supersedes arrays retain every local reference for validation", async () => {
  const source = (
    await readFile(
      fileURLToPath(
        new URL(
          "../../test/fixtures/expected/workflow-formatting.spec",
          import.meta.url,
        ),
      ),
      "utf8",
    )
  ).replace(
    "supersedes  [@R1]",
    "supersedes  [\n                    @R1,\n                    @R99\n                    ]",
  );
  const model = buildSpecModel(parseLayout(source));
  const references = model.references.filter(
    (reference) => reference.field === "supersedes",
  );

  assert.deepEqual(
    references.map(({ id }) => id),
    ["R1", "R99"],
  );
  assert.ok(
    validateSpec(parseLayout(source)).diagnostics.some(
      (diagnostic) =>
        diagnostic.code === "UNRESOLVED_REFERENCE" &&
        diagnostic.message.includes("R99"),
    ),
  );
});

test("malformed grouped references in prose-allowed fields are rejected", async () => {
  const source = await canonicalSource();
  const malformed = source.replace(
    "enforced_by  [@I1, @I2, @I3], execute steps 1-3",
    "enforced_by  @spec.TransactionExecution.{I1,}, execute steps 1-3",
  );
  assert.notEqual(malformed, source);

  const result = validateSpec(parseLayout(malformed));

  assert.ok(
    result.diagnostics.some(
      (diagnostic) => diagnostic.code === "UNQUALIFIED_REFERENCE",
    ),
    "a malformed qualified brace group must not hide its unqualified stable ID",
  );
});

test("invalid and empty brace-group attempts are not accepted as prose", async (t) => {
  const source = await canonicalSource();
  for (const group of ["{bogus}", "{}"] as const) {
    await t.test(group, () => {
      const malformed = source.replace(
        "enforced_by  [@I1, @I2, @I3], execute steps 1-3",
        `enforced_by  @spec.TransactionExecution.${group}, execute steps 1-3`,
      );
      assert.notEqual(malformed, source);

      const result = validateSpec(parseLayout(malformed));

      assert.ok(
        result.diagnostics.some(
          (diagnostic) => diagnostic.code === "REFERENCE_SYNTAX",
        ),
        `${group} must be rejected as a malformed reference group`,
      );
    });
  }
});

test("bare same-file references validate and retain their stable IDs", async () => {
  const source = (await canonicalSource()).replaceAll(
    "@spec.TransactionExecution.",
    "@",
  );
  const result = validateSpec(parseLayout(source));

  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(
    result.model.coverage.map((row) => row.requirementRef),
    ["@R1", "@R2", "@R3", "@R4"],
  );
  assert.deepEqual(result.model.coverage[0]?.provenBy, ["@T1"]);
});

test("every requirement needs exactly one coverage row", async () => {
  const source = (await canonicalSource()).replace(
    /^coverage\n[\s\S]*?(?=^attacks$)/m,
    "",
  );
  const result = validateSpec(parseLayout(source));

  assert.ok(
    result.diagnostics.some(
      (diagnostic) => diagnostic.code === "REQUIREMENT_COVERAGE_MISSING",
    ),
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
      source.replace(
        /^(\s*)open_by\s+\[@RK2\]$/m,
        "$1proven_by [@T7]\n$1open_by [@RK2]",
      ),
    ),
  );
  const neither = validateSpec(
    parseLayout(
      source.replace(
        /^(\s*)open_by\s+\[@RK2\]$/m,
        "$1enforced_by [@I5], reconcileOwnedContextDebtBatch step 2",
      ),
    ),
  );

  assert.ok(
    both.diagnostics.some(
      (diagnostic) => diagnostic.code === "COVERAGE_EVIDENCE",
    ),
  );
  assert.ok(
    neither.diagnostics.some(
      (diagnostic) => diagnostic.code === "COVERAGE_EVIDENCE",
    ),
  );
});

test("open coverage references resolve and remain proposed-only", async () => {
  const source = await lineageSource();
  const unresolved = validateSpec(
    parseLayout(
      source.replace(/(open_by\s+)\[@RK2\]/, "$1[@spec.ContextLineage.RK99]"),
    ),
  );
  const accepted = validateSpec(
    parseLayout(
      source.replace(/^status\s+proposed$/m, "status       accepted"),
    ),
  );

  assert.ok(
    unresolved.diagnostics.some(
      (diagnostic) =>
        diagnostic.code === "UNRESOLVED_REFERENCE" &&
        diagnostic.message.includes("RK99"),
    ),
  );
  assert.ok(
    accepted.diagnostics.some(
      (diagnostic) => diagnostic.code === "COVERAGE_OPEN_STATUS",
    ),
  );
});

test("a superseded Spec may keep its open coverage evidence", async () => {
  const source = await lineageSource();
  const superseded = validateSpec(
    parseLayout(
      source.replace(/^status\s+proposed$/m, "status       superseded"),
    ),
  );

  assert.ok(
    !superseded.diagnostics.some(
      (diagnostic) => diagnostic.code === "COVERAGE_OPEN_STATUS",
    ),
  );
});

test("an attack must have exactly one disposition", async () => {
  const source = (await canonicalSource()).replace(
    "        outcome  interruption cancels scoped work and publishes Failed{Interrupted}",
    "        outcome  interruption cancels scoped work and publishes Failed{Interrupted}\n        blocked_by  scoped confirmation",
  );
  const result = validateSpec(parseLayout(source));

  assert.ok(
    result.diagnostics.some(
      (diagnostic) => diagnostic.code === "ATTACK_DISPOSITION",
    ),
  );
});

test("owner service declarations repeat and each service validates its own invariants", async () => {
  const source = (await canonicalSource()).replace(
    /^operations$/m,
    "owner ProgressJournal\n    lifetime one journal service\n    invariants\n        I7 each service owns its invariant [@R1]\noperations",
  );
  const result = validateSpec(parseLayout(source));

  assert.ok(
    !result.diagnostics.some(
      ({ code }) =>
        code === "OWNER_CARDINALITY" || code === "DUPLICATE_SECTION",
    ),
  );
  assert.deepEqual(
    result.model.owners.map(({ name }) => name),
    ["ExecutionRun", "ProgressJournal"],
  );
  assert.ok(result.model.invariants.some(({ id }) => id === "I7"));

  const secondOwnerWithUnknownField = source.replace(
    "    lifetime one journal service",
    "    lifetime one journal service\n    unsupported old field",
  );
  const unknownFieldLine =
    secondOwnerWithUnknownField
      .split("\n")
      .findIndex((line) => line.trim() === "unsupported old field") + 1;
  assert.ok(
    validateSpec(parseLayout(secondOwnerWithUnknownField)).diagnostics.some(
      ({ code, line }) =>
        code === "UNKNOWN_RECORD_FIELD" && line === unknownFieldLine,
    ),
  );

  const secondOwnerWithUnknownInvariant = source.replace(
    "I7 each service owns its invariant [@R1]",
    "I7 each service owns its invariant [@R99]",
  );
  assert.ok(
    validateSpec(parseLayout(secondOwnerWithUnknownInvariant)).diagnostics.some(
      ({ code, line }) => code === "UNRESOLVED_REFERENCE" && line > 1,
    ),
  );
});

test("module invariants resolve citations and enforced_by references globally", async () => {
  const source = (await canonicalSource())
    .replace(
      /^owner ExecutionRun$/m,
      "invariants\n    I7 module-wide invariant [@R1]\n\nowner ExecutionRun",
    )
    .replace(
      "enforced_by  [@I1, @I2, @I3], execute steps 1-3",
      "enforced_by  [@I7], execute steps 1-3",
    );

  assert.deepEqual(validateSpec(parseLayout(source)).diagnostics, []);
  const accepted = buildSpecModel(parseLayout(source));
  assert.equal(
    accepted.declarations.find(({ id }) => id === "I7")?.context,
    "invariants",
  );
  assert.equal(
    accepted.declarations.find(({ id }) => id === "I1")?.context,
    "owner.invariants",
  );

  const unresolvedCitation = source.replace(
    "I7 module-wide invariant [@R1]",
    "I7 module-wide invariant [@R99]",
  );
  assert.ok(
    validateSpec(parseLayout(unresolvedCitation)).diagnostics.some(
      ({ code, line }) => code === "UNRESOLVED_REFERENCE" && line > 1,
    ),
  );

  const unresolvedEnforcement = source.replace(
    "enforced_by  [@I7], execute steps 1-3",
    "enforced_by  [@I99], execute steps 1-3",
  );
  assert.ok(
    validateSpec(parseLayout(unresolvedEnforcement)).diagnostics.some(
      ({ code, message }) =>
        code === "UNRESOLVED_REFERENCE" && message.includes("I99"),
    ),
  );

  const duplicate = source.replace(
    "I7 module-wide invariant",
    "I1 module-wide invariant",
  );
  assert.ok(
    validateSpec(parseLayout(duplicate)).diagnostics.some(
      ({ code }) => code === "DUPLICATE_ID",
    ),
  );
});

test("module invariant entries require an I ID and non-empty statement", async () => {
  const canonical = await canonicalSource();
  for (const declaration of [
    "not an invariant declaration",
    "I7",
    "I7 [@R1]",
  ]) {
    const source = canonical.replace(
      /^owner ExecutionRun$/m,
      `invariants\n    ${declaration}\n\nowner ExecutionRun`,
    );
    const result = validateSpec(parseLayout(source));

    assert.ok(
      result.diagnostics.some(({ code }) => code === "INVARIANT_ENTRY"),
      `expected ${JSON.stringify(declaration)} to be rejected`,
    );
  }
});

test("Spec serialized keys reject uppercase and hyphenated aliases", async () => {
  const source = await readFile(
    fileURLToPath(
      new URL(
        "../../test/fixtures/expected/lowercase-fields.spec",
        import.meta.url,
      ),
    ),
    "utf8",
  );
  const aliases = [
    ["derives_from", "DERIVES_FROM"],
    ["realized_by", "realized-by"],
    ["found_in", "found-in"],
    ["enforced_by", "enforced-by"],
    ["proven_by", "proven-by"],
    ["open_by", "open-by"],
    ["blocked_by", "blocked-by"],
  ] as const;

  for (const [canonical, alias] of aliases) {
    const input = source.replace(
      new RegExp(`^(\\s*)${canonical}(?=\\s)`, "m"),
      `$1${alias}`,
    );
    assert.notEqual(input, source, `${canonical} fixture field exists`);
    const aliasLine =
      input
        .split("\n")
        .findIndex((line) => new RegExp(`^\\s*${alias}(?:\\s|$)`).test(line)) +
      1;
    assert.ok(
      validateSpec(parseLayout(input)).diagnostics.some(
        ({ code, line }) =>
          line === aliasLine &&
          (code === "UNKNOWN_TOP_LEVEL" || code === "UNKNOWN_RECORD_FIELD"),
      ),
      `${alias} is not a runtime alias`,
    );
  }
});
