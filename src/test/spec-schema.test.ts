import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Schema } from "effect";

import { parseDocument, validateDocument } from "../document.js";
import { buildSpecModel, SpecModelSchema } from "../spec-model.js";
import { parseLayout } from "../parser.js";
import { modelJson, SpecModelJsonSchema } from "../spec-model-json.js";
import { validateSpecProjection } from "../validator.js";

function nextValue(state: number): number {
  let value = state | 0;
  value ^= value << 13;
  value ^= value >>> 17;
  value ^= value << 5;
  return value >>> 0;
}

function generatedSource(
  seed: number,
  caseIndex: number,
): {
  readonly source: string;
  readonly expectedCode: string;
  readonly expectedLine: number;
} {
  const variant = nextValue(seed ^ Math.imul(caseIndex + 1, 0x9e3779b1)) % 5;
  const newline = caseIndex % 2 === 0 ? "\n" : "\r\n";
  const lines = [
    "spec SeededSchema",
    "status proposed",
    "basis inferred",
    "location design/spec.md",
    "requirements",
    "    R1",
    "        source a deterministic seeded case",
    "        must preserve the projected model",
    "        supersedes [@spec.SeededSchema.R2]",
    "tests",
    "    T1 verifies seeded case",
  ];
  let expectedCode = "UNRESOLVED_REFERENCE";
  let expectedLine = 9;

  if (variant === 0) {
    lines.splice(1, 1);
    expectedCode = "METADATA_CARDINALITY";
    expectedLine = 1;
  } else if (variant === 1) {
    lines.splice(3, 0, "basis duplicated");
    expectedCode = "DUPLICATE_METADATA";
    expectedLine = 4;
  } else if (variant === 2) {
    lines.splice(7, 0, "        surprise nested field");
    expectedCode = "UNKNOWN_RECORD_FIELD";
    expectedLine = 8;
  } else if (variant === 3) {
    lines[8] = "        supersedes [@spec.SeededSchema.R2, legacy]";
    expectedCode = "REFERENCE_SYNTAX";
    expectedLine = 9;
  } else {
    lines.splice(8, 0, "            multiline continuation");
    expectedCode = "UNRESOLVED_REFERENCE";
    expectedLine = 10;
  }

  return {
    source: `${lines.join(newline)}${newline}`,
    expectedCode,
    expectedLine,
  };
}

test("Spec models decode through the runtime schema and map nested failures to source lines", () => {
  const source = [
    "spec SchemaAdmission",
    "status proposed",
    "basis inferred",
    "location design/spec.md",
    "requirements",
    "    R1",
    "        source one source line",
    "        must keep nested projection lines",
    "tests",
    "    T1 verifies schema admission",
  ].join("\n");
  const model = buildSpecModel(parseLayout(source));

  assert.equal(Schema.is(SpecModelSchema)(model), true);

  const requirements = model.roots.find(
    (root) => root.content === "requirements",
  )!;
  const record = requirements.children[0]!;
  const sourceField = record.children[0]!;
  const malformed = {
    ...model,
    roots: model.roots.map((root) =>
      root === requirements
        ? {
            ...root,
            children: [
              {
                ...record,
                children: [{ ...sourceField, content: 42 }],
              },
            ],
          }
        : root,
    ),
  };
  const validation = validateSpecProjection(parseLayout(source), malformed);

  assert.equal(validation.model.name, "SchemaAdmission");
  assert.equal(Schema.is(SpecModelSchema)(validation.model), true);
  assert.deepEqual(
    validation.diagnostics.map(({ code, line }) => ({ code, line })),
    [{ code: "SPEC_MODEL_SCHEMA", line: sourceField.line }],
  );
  assert.match(
    validation.diagnostics[0]?.message ?? "",
    /roots\[\d+\].children/,
  );

  const multipleMalformed = {
    ...malformed,
    lines: model.lines.map((line, index) =>
      index === 9 ? { ...line, content: 42 } : line,
    ),
  };
  const multipleValidation = validateSpecProjection(
    parseLayout(source),
    multipleMalformed,
  );
  const repeatedMultipleValidation = validateSpecProjection(
    parseLayout(source),
    multipleMalformed,
  );
  assert.deepEqual(
    multipleValidation.diagnostics.map(({ code, line }) => ({ code, line })),
    [
      { code: "SPEC_MODEL_SCHEMA", line: sourceField.line },
      { code: "SPEC_MODEL_SCHEMA", line: model.lines[9]!.number },
    ],
  );
  assert.deepEqual(
    repeatedMultipleValidation.diagnostics,
    multipleValidation.diagnostics,
  );
});

test("module invariants survive the runtime and exported model schemas", () => {
  const source = [
    "spec ModuleInvariantExport",
    "requirements",
    "    R1",
    "        source the shared contract",
    "        must preserve the module behavior",
    "invariants",
    "    I1  module-wide invariant [@R1]",
  ].join("\n");
  const model = buildSpecModel(parseLayout(source));
  const exported = modelJson(model);

  assert.equal(Schema.is(SpecModelSchema)(model), true);
  assert.equal(Schema.is(SpecModelJsonSchema)(exported), true);
  assert.ok(exported.sections.some(({ kind }) => kind === "invariants"));
  assert.deepEqual(
    exported.invariants.map(({ id, requirementRefs }) => ({
      id,
      requirementRefs,
    })),
    [{ id: "I1", requirementRefs: ["@R1"] }],
  );
});

test("same-line diagnostics use locale-independent code ordering", () => {
  const source = [
    "spec StableDiagnosticOrder",
    "status proposed",
    "basis inferred",
    "location design/spec.md",
    "requirements",
    "    R1",
    "        source one source line",
    "        must keep diagnostic lines stable",
    "tests",
    "    T1 verifies diagnostic order",
  ].join("\n");
  const layout = parseLayout(source);
  const model = buildSpecModel(layout);
  const requirementSection = model.roots.find(
    (root) => root.content === "requirements",
  )!;
  const requirement = requirementSection.children[0]!;
  const declaration = model.declarations.find(
    (item) => item.kind === "R" && item.id === "R1",
  )!;
  const projection = {
    ...model,
    roots: model.roots.map((root) =>
      root === requirementSection
        ? {
            ...root,
            children: root.children.map((entry) =>
              entry === requirement
                ? {
                    ...entry,
                    children: [
                      ...entry.children,
                      {
                        content: "surprise unknown field",
                        line: 7,
                        indentation: 8,
                        children: [],
                      },
                    ],
                  }
                : entry,
            ),
          }
        : root,
    ),
    declarations: [...model.declarations, { ...declaration, line: 7 }],
  };

  const localeCompareDescriptor = Object.getOwnPropertyDescriptor(
    String.prototype,
    "localeCompare",
  )!;
  try {
    Object.defineProperty(String.prototype, "localeCompare", {
      ...localeCompareDescriptor,
      value: () => {
        throw new Error(
          "diagnostic ordering must not consult the runtime locale",
        );
      },
    });
    const diagnostics = validateSpecProjection(layout, projection).diagnostics;
    assert.deepEqual(
      diagnostics
        .filter((diagnostic) => diagnostic.line === 7)
        .map(({ code }) => code),
      ["DUPLICATE_ID", "UNKNOWN_RECORD_FIELD"],
    );
  } finally {
    Object.defineProperty(
      String.prototype,
      "localeCompare",
      localeCompareDescriptor,
    );
  }
});

test("CRLF Markdown fixture retains the unresolved reference source path and line", async () => {
  const relativePath =
    "test/fixtures/fuzz/schema-diagnostics/input/unresolved-supersedes.md";
  const inputPath = fileURLToPath(
    new URL(`../../${relativePath}`, import.meta.url),
  );
  const expectedPath = fileURLToPath(
    new URL(
      "../../test/fixtures/fuzz/schema-diagnostics/expected/unresolved-supersedes.json",
      import.meta.url,
    ),
  );
  const source = (await readFile(inputPath, "utf8")).replace(/\n/g, "\r\n");
  const expected = JSON.parse(await readFile(expectedPath, "utf8"));

  assert.ok(
    source.includes("\r\n"),
    `${relativePath} must remain a CRLF Markdown fixture`,
  );
  assert.ok(
    !/(?<!\r)\n/.test(source),
    `${relativePath} must not contain bare LF bytes`,
  );
  assert.deepEqual(
    validateDocument(parseDocument(source, "markdown")).diagnostics,
    expected,
    `fixture=${relativePath}`,
  );
});

test("seeded schema-diagnostics preserve public validation and exact source lines", () => {
  for (const seed of [1, 24301, 12648430]) {
    for (let caseIndex = 0; caseIndex < 64; caseIndex += 1) {
      const generated = generatedSource(seed, caseIndex);
      const prefix =
        caseIndex % 2 === 0
          ? "# Seeded\n\n```spec\n"
          : "# Seeded\r\n\r\n```spec\r\n";
      const suffix = caseIndex % 2 === 0 ? "```\n" : "```\r\n";
      const source = `${prefix}${generated.source}${suffix}`;
      const actual = validateDocument(
        parseDocument(source, "markdown"),
      ).diagnostics;
      const repeated = validateDocument(
        parseDocument(source, "markdown"),
      ).diagnostics;
      const context = `seed=${seed} boundary=schema-diagnostics case=${caseIndex}`;

      assert.deepEqual(
        actual,
        repeated,
        `${context}: diagnostics must be repeatable`,
      );
      assert.ok(
        actual.some(
          (diagnostic) =>
            diagnostic.code === generated.expectedCode &&
            diagnostic.line === generated.expectedLine + 3,
        ),
        `${context}: expected ${generated.expectedCode} at document line ${generated.expectedLine + 3}; got ${JSON.stringify(actual)}; input=${JSON.stringify(source)}`,
      );
      assert.equal(
        buildSpecModel(parseLayout(generated.source)).name,
        "SeededSchema",
        `${context}: parser projection must retain the Spec name across multiline/CRLF input`,
      );
    }
  }
});
