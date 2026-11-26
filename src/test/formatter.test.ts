import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  analyzeSpecArtifact,
  analyzeSpecDocument,
  formatSpec,
  SpecSyntaxError,
  SpecValidationError,
  validateSpecArtifact,
} from "../formatter.js";
import { parseDocument } from "../document.js";
import { parseLayout } from "../parser.js";
import { buildSpecModel, foldSoftWrapContinuations } from "../spec-model.js";
import { validateSpec } from "../validator.js";

const fixtureNames = [
  "transaction-execution",
  "actor-lifecycle",
  "context-lineage",
  "submission-overlap",
  "lowercase-fields",
  "workflow-formatting",
] as const;

function fixture(name: string, suffix: string): string {
  return fileURLToPath(
    new URL(`../../test/fixtures/${suffix}/${name}.spec`, import.meta.url),
  );
}

test("every recoverable fixture has the same relative path under input and expected", async () => {
  const input = fileURLToPath(
    new URL("../../test/fixtures/input", import.meta.url),
  );
  const expected = fileURLToPath(
    new URL("../../test/fixtures/expected", import.meta.url),
  );
  assert.deepEqual(
    (await readdir(input)).sort(),
    (await readdir(expected)).sort(),
  );
});

test("the Spec codec analyzes a paired artifact once and preserves authored text", async () => {
  const source = await readFile(
    fixture("workflow-formatting", "input"),
    "utf8",
  );
  const expected = await readFile(
    fixture("workflow-formatting", "expected"),
    "utf8",
  );
  let layoutParses = 0;
  let schemaDecodes = 0;
  let formatCalls = 0;

  const analysis = analyzeSpecArtifact(source, {
    onLayoutParse: (kind) => {
      assert.equal(kind, "spec");
      layoutParses += 1;
    },
    onSchemaDecode: (kind) => {
      assert.equal(kind, "spec");
      schemaDecodes += 1;
    },
    onFormat: (kind) => {
      assert.equal(kind, "spec");
      formatCalls += 1;
    },
  });

  assert.equal(layoutParses, 1);
  assert.equal(schemaDecodes, 1);
  assert.deepEqual(analysis.layout.syntaxIssues, []);
  assert.deepEqual(analysis.diagnostics, []);
  assert.equal(
    formatCalls,
    0,
    "analysis does not render until formatted is read",
  );
  assert.equal(analysis.formatted, expected);
  assert.equal(formatCalls, 1);
  assert.deepEqual(analysis.model.operations[0]?.fields.get("argument"), [
    "Plan and progress arrive at the call boundary.",
    "The caller does not own executor state.",
  ]);
  assert.equal(
    formatSpec(source, {
      onFormat: (kind) => {
        assert.equal(kind, "spec");
        formatCalls += 1;
      },
    }),
    expected,
  );
  assert.equal(formatCalls, 2);
});

test("Markdown Spec analysis defers formatting without spreading its lazy result", async () => {
  const source = await readFile(
    fixture("workflow-formatting", "input"),
    "utf8",
  );
  const expected = await readFile(
    fixture("workflow-formatting", "expected"),
    "utf8",
  );
  const prefix = "# Notes\n\n```spec\n";
  const suffix = "```\n";
  let formatCalls = 0;
  const analysis = analyzeSpecDocument(
    parseDocument(`${prefix}${source}${suffix}`, "markdown"),
    { onFormat: () => formatCalls++ },
  );

  assert.equal(formatCalls, 0);
  assert.equal(analysis.formatted, `${prefix}${expected}${suffix}`);
  assert.equal(formatCalls, 1);
});

test("Spec analysis maps domain diagnostics to repository paths and source ranges", () => {
  const source = "spec Broken\nstatus proposed\n";
  const analysis = analyzeSpecArtifact(source, {
    filePath: "wiki/specs/Broken.spec",
  });

  assert.ok(analysis.diagnostics.length > 0);
  for (const diagnostic of analysis.diagnostics) {
    const line = analysis.layout.lines.find(
      (candidate) => candidate.number === diagnostic.line,
    )!;
    assert.equal(diagnostic.filePath, "wiki/specs/Broken.spec");
    assert.deepEqual(
      { start: diagnostic.start, end: diagnostic.end },
      line.span,
    );
    assert.equal(
      source.slice(diagnostic.start, diagnostic.end),
      `${line.indentation}${line.content}`,
    );
  }
});

test("Spec validation analysis preserves diagnostics without rendering output", async () => {
  const source = await readFile(
    fixture("workflow-formatting", "input"),
    "utf8",
  );
  let layoutParses = 0;
  let schemaDecodes = 0;
  const observer = {
    onLayoutParse: (kind: "spec") => {
      assert.equal(kind, "spec");
      layoutParses += 1;
    },
    onSchemaDecode: (kind: "spec") => {
      assert.equal(kind, "spec");
      schemaDecodes += 1;
    },
  };

  const formatted = analyzeSpecArtifact(source);
  const validated = validateSpecArtifact(source, observer);

  assert.equal(formatted.formatted === undefined, false);
  assert.equal(validated.formatted, undefined);
  assert.deepEqual(
    validated.layout.syntaxIssues,
    formatted.layout.syntaxIssues,
  );
  assert.deepEqual(validated.diagnostics, formatted.diagnostics);
  assert.equal(layoutParses, 1);
  assert.equal(schemaDecodes, 1);
});

function semanticProjection(source: string) {
  const model = buildSpecModel(parseLayout(source));
  const local = (value: string) =>
    value
      .replace(
        /(@(?:spec|plan|task)\.[A-Za-z][A-Za-z0-9_-]*)\.\{([^{}]*)\}/g,
        (_group, prefix: string, members: string) =>
          members
            .split(",")
            .map((member) => `${prefix}.${member.trim()}`)
            .join(", "),
      )
      .replaceAll(`@spec.${model.name}.`, "@");
  return {
    name: model.name,
    header: model.header,
    requirements: model.requirements.map(
      ({ id, source: sources, must, supersedes }) => ({
        id,
        source: sources,
        must,
        supersedes: supersedes.map(local),
      }),
    ),
    openItems: model.openItems.map(
      ({
        kind,
        id,
        description,
        descriptionContinuations,
        assumes,
        outcomes,
      }) => ({
        kind,
        id,
        description,
        descriptionContinuations,
        assumes,
        outcomes,
      }),
    ),
    modelDefinitions: model.modelDefinitions.map(
      ({ name, expressionLines }) => ({
        name,
        expressionLines: expressionLines.map((line) =>
          line.replace(/^\|\s*/, ""),
        ),
      }),
    ),
    owners: model.owners.map(({ name }) => name),
    invariants: model.invariants.map(({ id, statement, requirementRefs }) => ({
      id,
      statement,
      requirementRefs: requirementRefs.map(local),
    })),
    operations: model.operations.map((operation) => ({
      name: operation.name,
      signature: operation.signature,
      fields: Array.from(operation.fields),
    })),
    composition: model.composition
      ? {
          flow: model.composition.flow,
          uses: model.composition.uses.map((use) => ({
            name: use.name,
            fields: Array.from(use.fields),
          })),
          boundaries: model.composition.boundaries.map((boundary) => ({
            from: boundary.from,
            to: boundary.to,
            fields: Array.from(boundary.fields),
          })),
        }
      : undefined,
    coverage: model.coverage.map((row) => ({
      requirementId: row.requirementId,
      enforcedByText: row.enforcedByText.map(local),
      provenBy: row.provenBy.map(local),
      openBy: row.openBy.map(local),
    })),
    attacks: model.attacks.map((attack) => ({
      id: attack.id,
      scenario: attack.scenario,
      dispositionText: attack.dispositionText,
    })),
    tests: model.tests.map(({ id, description }) => ({ id, description })),
  };
}

test("all canonical Specs validate and format idempotently", async (t) => {
  for (const name of fixtureNames) {
    await t.test(name, async () => {
      const source = await readFile(fixture(name, "expected"), "utf8");
      const formatted = formatSpec(source);

      assert.deepEqual(validateSpec(parseLayout(source)).diagnostics, []);
      assert.equal(formatted, source);
      assert.equal(formatSpec(formatted), formatted);
      assert.ok(formatted.split("\n").every((line) => line.length <= 120));
    });
  }
});

test("long prose fields and reference arrays wrap at 120 columns without changing meaning", async () => {
  const canonical = await readFile(
    fixture("qualified-references", "expected"),
    "utf8",
  );
  const longSource =
    "the coverage ledger records proof and open obligations while preserving each authored observation " +
    "across formatter passes without dropping any words or changing its meaning for later review " +
    "x".repeat(115);
  const references = Array.from(
    { length: 10 },
    (_, index) => `@plan.ExternalWorkflow${index}.O1`,
  );
  const source = canonical
    .replace(
      "derives_from  [@plan.RebuildWorkflow.O1, @task.RebuildWorkflow.T1A23]",
      `derives_from  [${references.join(", ")}]`,
    )
    .replace(
      "source      the coverage ledger records proof and open obligations",
      `source      ${longSource}`,
    )
    .replace(
      `source      ${longSource}\n        must`,
      `source      ${longSource}\n\n        must`,
    );
  const formatted = formatSpec(source);
  const lines = formatted.split("\n");
  const overlong = lines
    .map((line, index) => ({
      line: index + 1,
      length: line.length,
      text: line,
    }))
    .filter(({ length }) => length > 120);

  assert.deepEqual(overlong, []);
  assert.match(formatted, /^ {8}source +[^\n]* \n {20}/m);
  assert.match(
    formatted,
    /^derives_from  \[\n {14}@plan\.[^\n]*,\n {14}@plan\./m,
  );
  assert.match(formatted, /^ {14}\]$/m);
  assert.match(formatted, /\n\n        must/m);
  assert.equal(formatSpec(formatted), formatted);
  assert.deepEqual(semanticProjection(formatted), semanticProjection(source));

  const literalBackslash = canonical.replace(
    "source  the requirements introduce stable local declaration IDs",
    "source  the source contains a literal terminal backslash \\",
  );
  const literalBackslashFormatted = formatSpec(literalBackslash);
  assert.match(literalBackslashFormatted, /^ {8}source +[^\n]*\\$/m);
  assert.deepEqual(
    semanticProjection(literalBackslashFormatted),
    semanticProjection(literalBackslash),
  );
});

test("repeated separator spaces survive forced wraps across multiple rows", async () => {
  const canonical = await readFile(
    fixture("qualified-references", "expected"),
    "utf8",
  );
  for (const spaceCount of [80, 300]) {
    const authoredValue = `${"x".repeat(103)}${" ".repeat(spaceCount)}tail`;
    const source = canonical.replace(
      "the requirements introduce stable local declaration IDs",
      authoredValue,
    );
    const formatted = formatSpec(source);
    const sourceValue = (value: string) =>
      buildSpecModel(parseLayout(value)).requirements[0]?.source[0];
    const lines = formatted.split("\n");
    const sourceLine = lines.findIndex((line) => line.includes("x".repeat(40)));
    const tailLine = lines.findIndex(
      (line, index) => index > sourceLine && line.trim() === "tail",
    );
    const whitespaceRows = lines
      .slice(sourceLine + 1, tailLine)
      .filter((line) => /^ *$/.test(line));

    assert.equal(sourceValue(source), authoredValue);
    assert.equal(sourceValue(formatted), authoredValue);
    assert.deepEqual(semanticProjection(formatted), semanticProjection(source));
    assert.equal(formatSpec(formatted), formatted);
    assert.ok(formatted.split("\n").every((line) => line.length <= 120));
    assert.deepEqual(
      whitespaceRows.map((line) => line.length),
      spaceCount === 80 ? [95] : [120, 120, 107],
    );
  }
});

test("prose never wraps so a continuation starts with a Spec field name", async () => {
  const canonical = await readFile(
    fixture("qualified-references", "expected"),
    "utf8",
  );
  const authoredValue = `${"word ".repeat(20)}state of the lane stays one value`;
  const source = canonical.replace(
    "the requirements introduce stable local declaration IDs",
    authoredValue,
  );
  const formatted = formatSpec(source);
  const sourceValue = (value: string) =>
    buildSpecModel(parseLayout(value)).requirements[0]?.source;

  assert.deepEqual(sourceValue(formatted), [authoredValue]);
  assert.ok(!formatted.split("\n").some((line) => /^ +state /.test(line)));
  assert.equal(formatSpec(formatted), formatted);
});

test("deeper authored content is not folded as separator overflow", async () => {
  const canonical = await readFile(
    fixture("qualified-references", "expected"),
    "utf8",
  );
  const value = "x".repeat(83);
  const source = canonical.replace(
    "source  the requirements introduce stable local declaration IDs",
    `source  ${value} \n${" ".repeat(20)}nested content`,
  );
  const sourceModel = buildSpecModel(parseLayout(source));

  assert.deepEqual(sourceModel.requirements[0]?.source, [
    value,
    "nested content",
  ]);

  const formatted = formatSpec(source);
  assert.deepEqual(semanticProjection(formatted), semanticProjection(source));
  assert.equal(formatSpec(formatted), formatted);
  assert.ok(formatted.split("\n").every((line) => line.length <= 120));
});

test("aligned field continuations need no marker and preserve split values", async () => {
  const canonical = await readFile(
    fixture("qualified-references", "expected"),
    "utf8",
  );
  const prose =
    "the coverage ledger records proof and open obligations while preserving each authored observation across formatter passes without dropping words";
  const longSource = canonical.replace(
    "source      the coverage ledger records proof and open obligations",
    `source      ${prose}`,
  );
  const formatted = formatSpec(longSource);

  assert.ok(formatted.split("\n").every((line) => line.length <= 120));
  assert.ok(!formatted.split("\n").some((line) => line.endsWith("\\")));
  assert.equal(formatSpec(formatted), formatted);
  assert.deepEqual(
    semanticProjection(formatted),
    semanticProjection(longSource),
  );

  const splitField = canonical.replace(
    "source  the requirements introduce stable local declaration IDs",
    "source  the requirements introduce stable \n" +
      "                local declaration IDs",
  );
  const splitModel = buildSpecModel(parseLayout(splitField));
  assert.equal(
    splitModel.requirements[0]?.source[0],
    "the requirements introduce stable local declaration IDs",
  );

  const repeatedSeparator = canonical.replace(
    "source  the requirements introduce stable local declaration IDs",
    "source  the requirements introduce stable   \n" +
      "                local declaration IDs",
  );
  const repeatedModel = buildSpecModel(parseLayout(repeatedSeparator));
  assert.equal(
    repeatedModel.requirements[0]?.source[0],
    "the requirements introduce stable   local declaration IDs",
  );
});

test("a titled heading continuation without a trailing space keeps its words apart", () => {
  const source = [
    "spec Demo",
    "status proposed",
    "basis contract",
    "location docs/x.md",
    "requirements",
    "    R1  Stable claim identity",
    "        across restarts",
    "        source A user.",
    "        must Every claim keeps its id.",
    "coverage",
    "    @R1   enforced_by tests   proven_by [@T1]",
    "tests",
    "    T1  Installs the package",
    "        in a clean consumer.",
    "",
  ].join("\n");

  const formatted = formatSpec(source);

  assert.match(formatted, /R1 {2}Stable claim identity across restarts\n/);
  assert.match(formatted, /T1 {2}Installs the package in a clean consumer\.\n/);
  assert.doesNotMatch(formatted, /identityacross|packagein/);
  assert.equal(formatSpec(formatted), formatted);
});

test("only an exact-width token split joins an uncued aligned field continuation", async () => {
  const canonical = await readFile(
    fixture("qualified-references", "expected"),
    "utf8",
  );
  const valueColumn = 16;
  const sourceFor = (first: string, continuationIndent: number) =>
    canonical.replace(
      "source  the requirements introduce stable local declaration IDs",
      `source  ${first}\n${" ".repeat(continuationIndent)}hard continuation`,
    );
  const sourceValue = (source: string) =>
    buildSpecModel(parseLayout(source)).requirements[0]?.source;

  const width119 = "x".repeat(103);
  const width119Source = sourceFor(width119, valueColumn);
  assert.equal(
    width119Source.split("\n").find((line) => line.includes(width119))?.length,
    119,
  );
  assert.deepEqual(sourceValue(width119Source), [
    width119,
    "hard continuation",
  ]);

  const width120 = "x".repeat(104);
  const width120HardSource = sourceFor(width120, valueColumn);
  assert.equal(
    width120HardSource.split("\n").find((line) => line.includes(width120))
      ?.length,
    120,
  );
  assert.deepEqual(sourceValue(width120HardSource), [
    width120,
    "hard continuation",
  ]);

  const width120TokenSplitSource = sourceFor(width120, valueColumn + 1);
  assert.deepEqual(sourceValue(width120TokenSplitSource), [
    `${width120}hard continuation`,
  ]);

  for (const source of [
    width119Source,
    width120HardSource,
    width120TokenSplitSource,
  ]) {
    const formatted = formatSpec(source);
    assert.deepEqual(semanticProjection(formatted), semanticProjection(source));
    assert.equal(formatSpec(formatted), formatted);
    assert.ok(formatted.split("\n").every((line) => line.length <= 120));
    assert.ok(!formatted.split("\n").some((line) => line.endsWith("\\")));
  }
});

test("hard field values stay separate when canonical alignment reaches the wrap threshold", async (t) => {
  for (const name of ["context-lineage", "submission-overlap"] as const) {
    await t.test(name, async () => {
      const source = await readFile(fixture(name, "input"), "utf8");
      const formatted = formatSpec(source);

      assert.deepEqual(
        semanticProjection(formatted),
        semanticProjection(source),
      );
      assert.equal(formatSpec(formatted), formatted);
    });
  }
});

test("long invariant titles wrap after whole words even when another separator is at column 120", async () => {
  const source = (
    await readFile(fixture("context-lineage", "expected"), "utf8")
  ).replace(
    "I4  a debt cut is removed",
    "I4  a debt cut is surely, and finally removed",
  );
  const formatted = formatSpec(source);

  assert.ok(
    formatted.includes(
      "I4  a debt cut is surely, and finally removed only when coverage has the same identity and a sufficient \n" +
        "            revision [@R3]",
    ),
  );
  assert.equal(formatSpec(formatted), formatted);
  assert.deepEqual(semanticProjection(formatted), semanticProjection(source));
});

test("operation signatures fold exact-width token continuations into their model value", async () => {
  const canonical = await readFile(
    fixture("submission-overlap", "expected"),
    "utf8",
  );
  const longType = "Outcome" + "x".repeat(140);
  const authoredSignature = [
    "observe(transactionId: TransactionId, generation: AttemptGeneration, outcome: ",
    longType,
    ") -> Unit",
  ].join("");
  const oldSignature = new RegExp(
    [
      "observe\\(transactionId: TransactionId, generation: AttemptGeneration, ",
      "outcome: AttemptOutcome\\)\\s*-> Unit",
    ].join(""),
  );
  const source = canonical.replace(oldSignature, authoredSignature);
  assert.notEqual(source, canonical);
  const signature = (value: string) =>
    buildSpecModel(parseLayout(value)).operations.find(
      (operation) => operation.name === "observe",
    )?.signature;
  const formatted = formatSpec(source);

  assert.equal(signature(source), authoredSignature);
  assert.equal(signature(formatted), authoredSignature);
  assert.equal(formatSpec(formatted), formatted);
  assert.ok(formatted.split("\n").every((line) => line.length <= 120));
});

test("short aligned title continuations and legacy markers retain separators", async () => {
  const canonical = await readFile(
    fixture("workflow-formatting", "expected"),
    "utf8",
  );
  const canonicalWithTitle = canonical.replace(
    "Stable claim identity",
    "Stable claim — identity",
  );
  const shortTitle = canonicalWithTitle.replace(
    "    R1  Stable claim — identity",
    "    R1  Stable claim \n        — identity",
  );
  const shortTitleFormatted = formatSpec(shortTitle);
  assert.equal(shortTitleFormatted, canonicalWithTitle);

  const legacyMarker = canonical.replace(
    "        source  agreed naming rule",
    "        source  agreed \\  \r\n                naming rule",
  );
  const legacyFormatted = formatSpec(legacyMarker);
  assert.equal(
    legacyFormatted,
    canonical.replace(
      "        source  agreed naming rule",
      "        source  agreed \n                naming rule",
    ),
  );
  assert.ok(!legacyFormatted.split("\n").some((line) => line.endsWith("\\")));
  assert.equal(formatSpec(legacyFormatted), legacyFormatted);
  assert.deepEqual(
    semanticProjection(legacyFormatted),
    semanticProjection(legacyMarker),
  );
});

test("terminal backslashes remain literal prose without escaping", async () => {
  const canonical = await readFile(
    fixture("qualified-references", "expected"),
    "utf8",
  );
  const source = canonical.replace(
    "the requirements introduce stable local declaration IDs",
    "the source ends with a literal backslash \\",
  );
  const model = buildSpecModel(parseLayout(source));
  const formatted = formatSpec(source);
  const formattedModel = buildSpecModel(parseLayout(formatted));

  assert.equal(
    model.requirements[0]?.source[0],
    "the source ends with a literal backslash \\",
  );
  assert.deepEqual(semanticProjection(formatted), semanticProjection(source));
  assert.equal(
    formattedModel.requirements[0]?.source[0],
    model.requirements[0]?.source[0],
  );
  assert.ok(formatted.split("\n").every((line) => line.length <= 120));
  assert.equal(formatSpec(formatted), formatted);
});

test("oversized reference items keep array structure and semantic identity", async () => {
  const canonical = await readFile(
    fixture("qualified-references", "expected"),
    "utf8",
  );
  const reference = `@plan.${"LongArtifact".repeat(12)}.O1`;
  const source = canonical.replace(
    /derives_from\s+\[[^\]]+\]/,
    `derives_from  [${reference}]`,
  );
  const formatted = formatSpec(source);

  assert.ok(formatted.split("\n").every((line) => line.length <= 120));
  assert.match(formatted, /^derives_from  \[\n {14}@plan\./m);
  assert.deepEqual(validateSpec(parseLayout(formatted)).diagnostics, []);
  assert.equal(formatSpec(formatted), formatted);
  assert.deepEqual(semanticProjection(formatted), semanticProjection(source));
});

test("wrapped prose preserves literal backslashes without exceeding the limit", async () => {
  const canonical = await readFile(
    fixture("qualified-references", "expected"),
    "utf8",
  );
  const longToken = `${"x".repeat(102)}\\${"y".repeat(40)}`;
  const source = canonical.replace(
    "the requirements introduce stable local declaration IDs",
    longToken,
  );
  const formatted = formatSpec(source);

  assert.ok(formatted.split("\n").every((line) => line.length <= 120));
  assert.equal(formatSpec(formatted), formatted);
  assert.deepEqual(semanticProjection(formatted), semanticProjection(source));

  const escapedToken = `${"x".repeat(101)}\\🧭${"y".repeat(40)}`;
  const escapedSource = canonical.replace(
    "the requirements introduce stable local declaration IDs",
    escapedToken,
  );
  const escapedFormatted = formatSpec(escapedSource);
  const escapedChunk = escapedFormatted
    .split("\n")
    .find((line) => line.includes("x".repeat(40)));

  assert.ok(escapedFormatted.split("\n").every((line) => line.length <= 120));
  assert.ok(escapedChunk?.endsWith("\\🧭"));
  assert.equal(formatSpec(escapedFormatted), escapedFormatted);
  assert.deepEqual(
    semanticProjection(escapedFormatted),
    semanticProjection(escapedSource),
  );
});

test("wrapped prose preserves multiple literal backslashes on its final line", async () => {
  const canonical = await readFile(
    fixture("qualified-references", "expected"),
    "utf8",
  );
  const prose = `the requirements introduce stable local declaration IDs and preserve every observation across formatter-created continuation lines ${"additional authored detail ".repeat(6)}\\\\`;
  const source = canonical.replace(
    "the requirements introduce stable local declaration IDs",
    prose,
  );
  const formatted = formatSpec(source);
  const finalEscapedContinuation = formatted
    .split("\n")
    .find((line) => line.endsWith("\\".repeat(2)));

  assert.ok(formatted.split("\n").every((line) => line.length <= 120));
  assert.ok(finalEscapedContinuation?.startsWith(" ".repeat(16)));
  assert.equal(formatSpec(formatted), formatted);
  assert.deepEqual(semanticProjection(formatted), semanticProjection(source));
});

test("wrapped prose preserves a single literal terminal backslash", async () => {
  const canonical = await readFile(
    fixture("qualified-references", "expected"),
    "utf8",
  );
  const prose = `the requirements introduce stable local declaration IDs and preserve every authored observation across formatter-created continuation lines ${"additional detail remains semantically intact ".repeat(4)}\\`;
  const source = canonical.replace(
    "the requirements introduce stable local declaration IDs",
    prose,
  );
  const formatted = formatSpec(source);
  const sourceModel = buildSpecModel(parseLayout(source));
  const finalContinuation = formatted
    .split("\n")
    .filter(
      (line) =>
        line.startsWith(" ".repeat(16)) && line.includes("semantically intact"),
    )
    .at(-1);

  assert.ok(sourceModel.requirements[0]?.source[0]?.endsWith("\\"));
  assert.ok(finalContinuation?.endsWith("\\"));
  assert.ok(formatted.split("\n").every((line) => line.length <= 120));
  assert.equal(formatSpec(formatted), formatted);
  assert.deepEqual(semanticProjection(formatted), semanticProjection(source));
});

test("long wrapped tokens reserve space for a literal terminal backslash", async () => {
  const canonical = await readFile(
    fixture("qualified-references", "expected"),
    "utf8",
  );
  const prose = `brief lead ${"x".repeat(166)}\\`;
  const source = canonical.replace(
    "the requirements introduce stable local declaration IDs",
    prose,
  );
  const formatted = formatSpec(source);

  assert.ok(formatted.split("\n").every((line) => line.length <= 120));
  assert.equal(formatSpec(formatted), formatted);
  assert.deepEqual(semanticProjection(formatted), semanticProjection(source));
});

test("long prose wrapping preserves repeated internal whitespace", async () => {
  const canonical = await readFile(
    fixture("qualified-references", "expected"),
    "utf8",
  );
  const prose =
    "the requirements introduce   stable local declaration IDs and preserve  repeated spaces across formatter wraps while retaining every authored word";
  const source = canonical.replace(
    "the requirements introduce stable local declaration IDs",
    prose,
  );
  const formatted = formatSpec(source);

  assert.ok(formatted.split("\n").every((line) => line.length <= 120));
  assert.ok(formatted.includes("introduce   stable"));
  assert.ok(formatted.includes("preserve  repeated"));
  assert.equal(formatSpec(formatted), formatted);
  assert.deepEqual(semanticProjection(formatted), semanticProjection(source));
});

test("long stable-ID headings wrap under the complete ID prefix", async () => {
  const canonical = await readFile(
    fixture("qualified-references", "expected"),
    "utf8",
  );
  const longTitle = "long heading text stays attached to its stable ID ".repeat(
    5,
  );
  const source = canonical
    .replace("    R2\n", `    R12  ${longTitle.trim()}\n`)
    .replaceAll("@R2", "@R12")
    .replace(
      "    Q1  further proof for R2 is not available in this fixture",
      `    FB10  ${longTitle.trim()}`,
    )
    .replaceAll("@Q1", "@FB10");
  const formatted = formatSpec(source);
  const overlong = formatted
    .split("\n")
    .map((line, index) => ({ line: index + 1, length: line.length }))
    .filter(({ length }) => length > 120);

  assert.deepEqual(validateSpec(parseLayout(source)).diagnostics, []);
  assert.deepEqual(overlong, []);
  assert.match(formatted, /^ {9}[^\n]+ \n {9}/m);
  assert.match(formatted, /^ {10}[^\n]+ \n {10}/m);
  assert.deepEqual(semanticProjection(formatted), semanticProjection(source));
  assert.equal(formatSpec(formatted), formatted);
});

test("multiple owners keep their invariants and operation arguments scoped", async () => {
  const expected = await readFile(
    fixture("workflow-formatting", "expected"),
    "utf8",
  );
  const formatted = formatSpec(
    await readFile(fixture("workflow-formatting", "input"), "utf8"),
  );
  const model = buildSpecModel(parseLayout(formatted));

  assert.equal(formatted, expected);
  assert.deepEqual(
    model.owners.map(({ name }) => name),
    ["ExecutionRun", "ConfirmationPoller"],
  );
  assert.deepEqual(
    model.invariants.map(({ id }) => id),
    ["I1", "I2", "I3"],
  );
  assert.deepEqual(model.operations[0]?.fields.get("argument"), [
    "Plan and progress arrive at the call boundary.",
    "The caller does not own executor state.",
  ]);
});

test("the stress repository spec uses canonical formatting", async () => {
  const source = await readFile(
    fileURLToPath(
      new URL(
        "../../test/fixtures/stress-repository/wiki/specs/StressContracts.spec",
        import.meta.url,
      ),
    ),
    "utf8",
  );

  const formatted = formatSpec(source);
  assert.equal(formatted, source);
  assert.equal(formatSpec(formatted), formatted);
});

test("formatting the stress repository spec preserves authored semantics", async () => {
  const source = await readFile(
    fileURLToPath(
      new URL(
        "../../test/fixtures/stress-repository/wiki/specs/StressContracts.spec",
        import.meta.url,
      ),
    ),
    "utf8",
  );
  const formatted = formatSpec(source);

  assert.deepEqual(semanticProjection(formatted), semanticProjection(source));
});

test("switching indentation widths preserves existing title soft wraps", async () => {
  const canonical = await readFile(
    fixture("qualified-references", "expected"),
    "utf8",
  );
  for (const [sourceWidth, targetWidth, titleLength] of [
    [2, 4, 92],
    [4, 2, 94],
  ] as const) {
    const sourceLayout = formatSpec(canonical, undefined, {
      indentationWidth: sourceWidth,
    });
    const heading =
      " ".repeat(sourceWidth) + "R1  " + "A".repeat(titleLength) + " ";
    const continuation = " ".repeat(sourceWidth + 4) + "continuation";
    const source = sourceLayout.replace(
      `${" ".repeat(sourceWidth)}R1\n`,
      `${heading}\n${continuation}\n`,
    );
    const canonicalSource = formatSpec(source, undefined, {
      indentationWidth: sourceWidth,
    });
    const formatted = formatSpec(canonicalSource, undefined, {
      indentationWidth: targetWidth,
    });
    const titledRequirement = (value: string) => {
      const model = buildSpecModel(parseLayout(value));
      const section = model.roots.find(
        (node) => node.content.trim() === "requirements",
      )!;
      const requirement = section.children.find((node) =>
        /^R1(?:\s|$)/.test(node.content.trim()),
      )!;
      return foldSoftWrapContinuations(
        requirement.content,
        requirement.children,
        requirement.indentation + "R1".length + 2,
        requirement.line,
      ).value;
    };

    assert.deepEqual(semanticProjection(formatted), semanticProjection(source));
    assert.equal(titledRequirement(formatted), titledRequirement(source));
    assert.ok(formatted.split("\n").every((line) => line.length <= 120));
  }
});

test("paired CLI Spec artifacts are canonical without losing authored content", async (t) => {
  const paths = [
    "../../test/fixtures/cli/expected/repair-cleanup-repository/wiki/specs/cleanup.spec",
    "../../test/fixtures/cli/expected/repair-migrate-repository/wiki/specs/MigrationSlice.spec",
  ];
  for (const path of paths) {
    await t.test(path, async () => {
      const source = await readFile(
        fileURLToPath(new URL(path, import.meta.url)),
        "utf8",
      );
      const formatted = formatSpec(source);

      assert.equal(formatted, source);
      assert.deepEqual(
        semanticProjection(formatted),
        semanticProjection(source),
      );
      if (path.endsWith("MigrationSlice.spec")) {
        assert.deepEqual(
          semanticProjection(source).requirements.map(({ must }) => must),
          [
            ["preserve existing behavior"],
            ["retain provenance"],
            ["retain prose enforcement"],
          ],
        );
        assert.deepEqual(semanticProjection(source).tests, [
          { id: "T1", description: "migration preserves local references" },
          { id: "T2", description: "migration retains existing arrays" },
        ]);
      }
    });
  }
});

test("design invariant citations preserve authored prose and typed references", async () => {
  const executionRun = await readFile(
    fileURLToPath(
      new URL(
        "../../test/fixtures/design-specs/ExecutionRun.spec",
        import.meta.url,
      ),
    ),
    "utf8",
  );
  const executionRunModel = buildSpecModel(parseLayout(executionRun));
  assert.ok(executionRunModel.invariants.length > 0);
  assert.ok(
    executionRunModel.invariants.every(
      ({ requirementRefs }) => requirementRefs.length === 0,
    ),
  );

  const taskClaims = await readFile(
    fileURLToPath(
      new URL(
        "../../test/fixtures/design-specs/TaskClaims.spec",
        import.meta.url,
      ),
    ),
    "utf8",
  );
  const taskClaimsModel = buildSpecModel(parseLayout(taskClaims));
  assert.deepEqual(
    taskClaimsModel.invariants.map(({ requirementRefs }) => requirementRefs),
    [["@R1", "@R2"]],
  );

  const proposal = await readFile(
    fileURLToPath(
      new URL("../../design/grammar-and-cli-proposal.md", import.meta.url),
    ),
    "utf8",
  );
  assert.ok(
    proposal.includes("I1  every task claim has one stable identity [R1 R2]"),
  );
});

test("standalone arguments are rejected", async () => {
  const source = await readFile(
    fixture("workflow-formatting", "expected"),
    "utf8",
  );
  const invalid = `${source}\nargument\n    this argument has no operation\n`;
  const result = validateSpec(parseLayout(invalid));
  assert.ok(
    result.diagnostics.some(({ code }) => code === "UNKNOWN_TOP_LEVEL"),
  );
  assert.throws(
    () => formatSpec(invalid),
    (error: unknown) =>
      error instanceof SpecValidationError &&
      error.diagnostics.some(({ code }) => code === "UNKNOWN_TOP_LEVEL"),
  );
});

test("module invariants share the local invariant namespace and round-trip", async () => {
  const source = await readFile(
    fixture("workflow-formatting", "expected"),
    "utf8",
  );
  const expected = source
    .replace(
      "\nowner ExecutionRun",
      "\ninvariants\n    I4  every module-level claim has a stable source [@R1]\n\nowner ExecutionRun",
    )
    .replace(
      "enforced_by owner-scoping assertions",
      `enforced_by [@I4]${" ".repeat(19)}`,
    );
  const moduleSpec = source
    .replace(
      "\nowner ExecutionRun",
      "\ninvariants\n I4 every module-level claim has a stable source [@spec.WorkflowFormatting.R1]\nowner ExecutionRun",
    )
    .replace(
      "enforced_by owner-scoping assertions",
      "enforced_by [@spec.WorkflowFormatting.I4]",
    );
  const validation = validateSpec(parseLayout(moduleSpec));

  assert.deepEqual(validation.diagnostics, []);
  assert.deepEqual(
    validation.model.invariants.map(({ id }) => id),
    ["I4", "I1", "I2", "I3"],
  );
  assert.deepEqual(
    validation.model.owners.map(({ name }) => name),
    ["ExecutionRun", "ConfirmationPoller"],
  );
  assert.equal(
    validation.model.sections.find(({ kind }) => kind === "invariants")?.title,
    "invariants",
  );
  assert.equal(formatSpec(moduleSpec), expected);
  assert.equal(formatSpec(expected), expected);
});

test("mangled inputs reach their canonical goldens without changing the typed projection", async (t) => {
  for (const name of fixtureNames) {
    await t.test(name, async () => {
      const source = await readFile(fixture(name, "input"), "utf8");
      const expected = await readFile(fixture(name, "expected"), "utf8");
      const formatted = formatSpec(source);

      assert.deepEqual(validateSpec(parseLayout(source)).diagnostics, []);
      assert.equal(formatted, expected);
      assert.equal(formatSpec(formatted), formatted);
      assert.deepEqual(
        semanticProjection(formatted),
        semanticProjection(source),
      );
    });
  }
});

test("formatter shortens qualified references that resolve inside the current Spec", async () => {
  const source = await readFile(
    fixture("qualified-references", "input"),
    "utf8",
  );
  const formatted = formatSpec(source);

  assert.match(formatted, /supersedes\s+\[@R1\]/);
  assert.match(formatted, /@R1 {3}enforced_by/);
  assert.match(formatted, /\[@R1, @R2\]/);
  assert.match(formatted, /enforced_by\s+\[@I1\]/);
  assert.match(formatted, /@plan\.RebuildWorkflow\.O1/);
  assert.match(formatted, /@task\.RebuildWorkflow\.T1A23/);
  assert.doesNotMatch(formatted, /@spec\.QualifiedReferences\./);
});

test("spec shared-prefix groups validate, expand in order, shorten local targets, and format idempotently", async () => {
  const canonical = await readFile(
    fixture("qualified-references", "expected"),
    "utf8",
  );
  const source = canonical
    .replace(
      "derives_from  [@plan.RebuildWorkflow.O1, @task.RebuildWorkflow.T1A23]",
      "derives_from  @plan.RebuildWorkflow.{O1,O2}",
    )
    .replace("supersedes  [@R1]", "supersedes  @spec.QualifiedReferences.{R1}")
    .replace(
      "I1  local requirement citations retain both spec and object identity [@R1, @R2]",
      "I1  local requirement citations retain both spec and object identity [@spec.QualifiedReferences.{R1,R2}]",
    )
    .replace(
      "enforced_by [@I1]",
      "enforced_by @spec.QualifiedReferences.{I1}, this is the invariant explanation",
    )
    .replace("proven_by [@T1]", "proven_by [@spec.QualifiedReferences.{T1}]");
  const expected = canonical
    .replace(
      "derives_from  [@plan.RebuildWorkflow.O1, @task.RebuildWorkflow.T1A23]",
      "derives_from  @plan.RebuildWorkflow.{O1,O2}",
    )
    .replace(
      "@R1   enforced_by [@I1]    proven_by [@T1]",
      "@R1   enforced_by [@I1], this is the invariant explanation    proven_by [@T1]",
    )
    .replace(
      "@R2   enforced_by [@I1]                       open_by",
      `@R2   enforced_by [@I1]${" ".repeat(58)}open_by`,
    );
  const checked = validateSpec(parseLayout(source));
  assert.deepEqual(checked.diagnostics, []);
  assert.deepEqual(checked.model.header.derivesFrom, [
    "@plan.RebuildWorkflow.O1",
    "@plan.RebuildWorkflow.O2",
  ]);
  assert.deepEqual(checked.model.requirements[1]?.supersedes, [
    "@spec.QualifiedReferences.R1",
  ]);
  assert.deepEqual(checked.model.invariants[0]?.requirementRefs, [
    "@spec.QualifiedReferences.R1",
    "@spec.QualifiedReferences.R2",
  ]);
  assert.deepEqual(checked.model.coverage[0]?.enforcedBy, [
    "@spec.QualifiedReferences.I1",
  ]);
  assert.deepEqual(checked.model.coverage[0]?.provenBy, [
    "@spec.QualifiedReferences.T1",
  ]);

  const formatted = formatSpec(source);
  assert.equal(formatted, expected);
  assert.equal(formatSpec(formatted), formatted);
});

test("formatter preserves qualified reference text outside typed reference fields", async () => {
  const source = (
    await readFile(fixture("qualified-references", "input"), "utf8")
  ).replace(
    "source the requirements introduce stable local declaration IDs",
    "source @spec.QualifiedReferences.R1 appears here as prose",
  );

  assert.match(
    formatSpec(source),
    /source\s+@spec\.QualifiedReferences\.R1 appears here as prose/,
  );
});

test("safely restores missing and inconsistent union bars", async () => {
  const source = await readFile(
    fixture("submission-overlap", "expected"),
    "utf8",
  );
  const original =
    "        | Success{value}\n        | Failure{error}\n        | Defect{cause}";
  const partial = source.replace(
    original,
    "        Success{value}\n        | Failure{error}\n        Defect{cause}",
  );
  const allMissing = source.replace(
    original,
    "        Success{value}\n        Failure{error}\n        Defect{cause}",
  );

  assert.notEqual(partial, source);
  assert.notEqual(allMissing, source);
  assert.equal(formatSpec(partial), source);
  assert.equal(formatSpec(allMissing), source);
  assert.equal(formatSpec(formatSpec(allMissing)), source);
});

test("formatter fails closed on mixed union prose and unknown fixed-record fields", async () => {
  const source = await readFile(
    fixture("submission-overlap", "expected"),
    "utf8",
  );
  const mixedUnion = source.replace(
    "        | Success{value}\n        | Failure{error}\n        | Defect{cause}",
    "        | Success{value}\n        failure explanation\n        | Defect{cause}",
  );
  const unknownRequirementField = source.replace(
    /^(        source .*\n)/m,
    "$1        note this extension is not defined by the requirement record\n",
  );

  assert.throws(
    () => formatSpec(mixedUnion),
    (error: unknown) =>
      error instanceof SpecValidationError &&
      error.diagnostics.some((item) => item.code === "MODEL_UNION_SHAPE"),
  );
  assert.throws(
    () => formatSpec(unknownRequirementField),
    (error: unknown) =>
      error instanceof SpecValidationError &&
      error.diagnostics.some((item) => item.code === "UNKNOWN_RECORD_FIELD"),
  );
});

test("missing structural blank lines, trailing spaces, CRLF, and final newline normalize to the golden", async (t) => {
  for (const name of fixtureNames) {
    await t.test(name, async () => {
      const source = await readFile(fixture(name, "expected"), "utf8");
      const sourceLines = source.split("\n");
      const noBlankLines = sourceLines
        .filter((line, index) => {
          if (line.trim()) return true;
          const previous = sourceLines[index - 1];
          const next = sourceLines[index + 1];
          if (!previous || !next) return false;
          const previousIndent = /^ */.exec(previous)?.[0].length ?? 0;
          const nextIndent = /^ */.exec(next)?.[0].length ?? 0;
          return (
            previousIndent === nextIndent &&
            (/[	 ]$/.test(previous) || previous.length >= 119)
          );
        })
        .join("\n");
      const lines = noBlankLines.split("\n");
      const noisy = lines
        .map((line, index) => {
          const next = lines[index + 1];
          const currentIndent = /^ */.exec(line)?.[0].length ?? 0;
          const nextIndent = next ? (/^ */.exec(next)?.[0].length ?? 0) : 0;
          const hasAlignedContinuation =
            next !== undefined &&
            next.trim() !== "" &&
            nextIndent >= currentIndent;
          return `${line}${hasAlignedContinuation ? "" : "  "}`;
        })
        .join("\r\n")
        .replace(/\r\n$/, "");

      assert.equal(formatSpec(noisy), source);
      assert.equal(formatSpec(source), source);
    });
  }
});

test("formatting normalizes CRLF, outer blank lines, trailing spaces, and repeated blank lines", async () => {
  const source = await readFile(
    fixture("transaction-execution", "expected"),
    "utf8",
  );
  const noisy = `\r\n${source.replace("spec TransactionExecution\n", "spec TransactionExecution  \n").replaceAll("\n\n", "\n   \n").replaceAll("\n", "\r\n")}\r\n\r\n`;

  assert.equal(formatSpec(noisy), source);
  assert.equal(formatSpec(source), source);
});

test("compact lists remain compact while block records receive one separator", async () => {
  const source = await readFile(
    fixture("transaction-execution", "expected"),
    "utf8",
  );
  const formatted = formatSpec(source);
  const between = (start: string, end: string) =>
    formatted.slice(formatted.indexOf(start), formatted.indexOf(end)).trimEnd();

  assert.doesNotMatch(between("invariants\n", "operations\n"), /\n\n/);
  assert.doesNotMatch(between("transitions\n", "owner ExecutionRun\n"), /\n\n/);
  assert.doesNotMatch(between("rules\n", "realization effect-v4\n"), /\n\n/);
  const formattedModel = buildSpecModel(parseLayout(formatted));
  const realization = formattedModel.sections.find(
    (section) => section.kind === "realization",
  );
  const outputLines = formatted.split("\n");
  for (const group of realization?.entries ?? []) {
    if (
      group.children.length > 1 &&
      group.children.every((child) => child.children.length === 0)
    ) {
      for (const row of group.children.slice(1))
        assert.notEqual(outputLines[row.line - 2], "");
    }
  }
  assert.doesNotMatch(
    formatted.slice(formatted.indexOf("\ntests\n")).trimEnd(),
    /\n\n/,
  );
  assert.doesNotMatch(formatted, /FB\d+[^\n]*\n\n\s+FB\d+/);
  assert.match(formatted, /R1\n\s+source[\s\S]*?\n\n\s+R2\n/);
  assert.match(formatted, /A1[^\n]*\n\s+blocked_by[^\n]*\n\n\s+A2/);
  assert.match(formatted, /T1[^\n]*\n\s+T2/);
});

test("formatter refuses syntax errors, semantic errors, and unknown top-level structure", async () => {
  const source = await readFile(
    fixture("transaction-execution", "expected"),
    "utf8",
  );
  assert.throws(
    () => formatSpec("spec Example\n\tstatus proposed\n"),
    SpecSyntaxError,
  );
  assert.throws(
    () =>
      formatSpec(
        source.replace(
          "        must    execute steps in declared order",
          "\t    must    execute steps in declared order",
        ),
      ),
    SpecSyntaxError,
  );
  assert.throws(
    () => formatSpec(`${source}\nunknown top-level value\n`),
    SpecValidationError,
  );
  assert.throws(
    () => formatSpec(source.replace(/^coverage\n[\s\S]*?(?=^attacks$)/m, "")),
    SpecValidationError,
  );
  assert.throws(
    () =>
      formatSpec(
        source.replace(
          "composition\n    flow",
          "composition\n    unknown extension\n    flow",
        ),
      ),
    SpecValidationError,
  );
  const outOfOrder = source.replace(
    /^coverage$/m,
    "tests\n    T99 proofless test\n\ncoverage",
  );
  assert.throws(
    () => formatSpec(outOfOrder),
    (error: unknown) =>
      error instanceof SpecValidationError &&
      error.diagnostics.some((item) => item.code === "SECTION_ORDER"),
  );
  assert.throws(
    () => formatSpec(source.replace("proven_by [@T1]", "proven_by [@T99]")),
    (error: unknown) =>
      error instanceof SpecValidationError &&
      error.diagnostics.some((item) => item.code === "UNRESOLVED_REFERENCE"),
  );
  assert.throws(
    () =>
      formatSpec(
        source.replace("proven_by [@T1]", "proven_by [@T1]   open_by [@RK1]"),
      ),
    (error: unknown) =>
      error instanceof SpecValidationError &&
      error.diagnostics.some((item) => item.code === "COVERAGE_EVIDENCE"),
  );
  const noEvidence = source.replace(
    /^(    @R1 .*?)\s+proven_by \[@T1\]$/m,
    "$1",
  );
  assert.throws(
    () => formatSpec(noEvidence),
    (error: unknown) =>
      error instanceof SpecValidationError &&
      error.diagnostics.some((item) => item.code === "COVERAGE_EVIDENCE"),
  );
});

test("long Spec prose keeps bracketed tags and Reopen if: unbroken across line wraps", async () => {
  const canonical = await readFile(fixture("lowercase-fields", "expected"), "utf8");
  const prose =
    "- **Choice** alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima [decided: user 2026-11-26] and [deferred: user 2026-11-26]: later alpha bravo charlie delta echo foxtrot Reopen if: a real app selects many rows.";
  const source = canonical.replace(
    "Serialized keys use lowercase snake_case; realized-by remains ordinary prose.",
    prose,
  );

  const formatted = formatSpec(source);
  assert.ok(formatted.split("\n").every((line) => line.length <= 120), formatted);
  assert.ok(formatted.includes("[decided: user 2026-11-26]"), formatted);
  assert.ok(formatted.includes("[deferred: user 2026-11-26]"), formatted);
  assert.ok(formatted.includes("Reopen if:"), formatted);
  assert.equal(formatSpec(formatted), formatted);
});
