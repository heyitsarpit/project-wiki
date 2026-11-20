import assert from "node:assert/strict";
import test from "node:test";

import { formatSpec, SpecValidationError } from "../formatter.js";
import { parseLayout } from "../parser.js";
import { buildSpecModel } from "../spec-model.js";
import { validateSpec } from "../validator.js";

const before = [
  "spec Ledger",
  "status    proposed",
  "basis     approved serialized keys",
  "location  src/ledger.ts",
  "",
  "requirements",
  "    R1",
  "        source  Callers need one stable vocabulary.",
  "        must    Keys stay stable.",
  "",
  "    R2",
  "        source  Callers need a second rule.",
  "        must    The second rule holds.",
  "",
  "    R8",
  "        source  Callers need an eighth rule.",
  "        must    The eighth rule holds.",
  "",
  "open",
  "    Q1  an open obligation is retained until evidence is available",
  "",
  "owner Store",
  "    lifetime  one service",
  "    state     the snapshot",
  "",
  "    invariants",
  "        I1  one [@R1]",
  "        I2  two [@R2]",
  "        I3  three [@R2]",
  "        I8  eight [@R8]",
  "",
  "coverage",
].join("\n");

const after = [
  "",
  "attacks",
  "    A1  a stale write is rejected",
  "        blocked_by  concurrent snapshot",
  "",
  "tests",
  "    T1  reads keep keys",
  "",
].join("\n");

const specWith = (coverage: readonly string[]) =>
  `${before}\n${coverage.join("\n")}\n${after}`;

const canonicalCoverage = [
  "    @R1   enforced_by [@I1]                          open_by [@Q1]",
  "    @R2   enforced_by [@I2, @I3]                     open_by [@Q1]",
  "    @R8   enforced_by [@I8], placement input rule    open_by [@Q1]",
];

test("a coverage entry is one line and reads as one row", () => {
  const source = specWith(canonicalCoverage);
  const result = validateSpec(parseLayout(source));
  assert.deepEqual(result.diagnostics, []);
  const rows = buildSpecModel(parseLayout(source)).coverage;
  assert.deepEqual(
    rows.map((row) => [row.requirementId, row.enforcedBy, row.openBy]),
    [
      ["R1", ["@I1"], ["@Q1"]],
      ["R2", ["@I2", "@I3"], ["@Q1"]],
      ["R8", ["@I8"], ["@Q1"]],
    ],
  );
  assert.equal(rows[2]?.enforcedByText[0], "[@I8], placement input rule");
  assert.deepEqual(
    rows.map((row) => row.line),
    [33, 34, 35],
  );
});

test("the formatter aligns the coverage columns", () => {
  const messy = specWith([
    "    @R1 enforced_by [@I1] open_by [@Q1]",
    "    @R2    enforced_by [@I2, @I3]   open_by [@Q1]",
    "",
    "    @R8 enforced_by [@I8], placement input rule open_by [@Q1]",
  ]);
  const formatted = formatSpec(messy);
  assert.equal(formatted, specWith(canonicalCoverage));
  assert.equal(formatSpec(formatted), formatted);
});

test("a proven_by column sits between the other two, and rows without one stay short", () => {
  const source = specWith([
    "    @R1 enforced_by [@I1] proven_by [@T1]",
    "    @R2 enforced_by [@I2, @I3] open_by [@Q1]",
    "    @R8 enforced_by [@I8] proven_by [@T1] ",
  ]);
  const formatted = formatSpec(source);
  assert.match(
    formatted,
    new RegExp(
      [
        "    @R1   enforced_by \\[@I1\\] {9}proven_by \\[@T1\\]\\n",
        "    @R2   enforced_by \\[@I2, @I3\\] {23}open_by \\[@Q1\\]\\n",
        "    @R8   enforced_by \\[@I8\\] {9}proven_by \\[@T1\\]\\n",
      ].join(""),
    ),
  );
  assert.equal(formatSpec(formatted), formatted);
  assert.equal(
    buildSpecModel(parseLayout(formatted)).coverage[0]?.provenBy[0],
    "@T1",
  );
});

test("only an entry over 120 characters wraps, onto an indented continuation line", () => {
  const longProse =
    "the host checks placement of every input rule before a turn runs and on replay";
  const source = specWith([
    "    @R1   enforced_by [@I1]   open_by [@Q1]",
    `    @R2   enforced_by [@I2, @I3], ${longProse}   open_by [@Q1]`,
    "    @R8   enforced_by [@I8]   open_by [@Q1]",
  ]);
  const formatted = formatSpec(source);
  const lines = formatted.split("\n");
  const start = lines.findIndex((line) => line.startsWith("    @R1"));
  assert.equal(lines[start], "    @R1   enforced_by [@I1]    open_by [@Q1]");
  assert.equal(
    lines[start + 1],
    `    @R2   enforced_by [@I2, @I3], ${longProse}`,
  );
  assert.equal(lines[start + 2], "          open_by [@Q1]");
  assert.ok(lines.every((line) => line.length <= 120));
  assert.equal(formatSpec(formatted), formatted);
  const rows = buildSpecModel(parseLayout(formatted)).coverage;
  assert.deepEqual(rows[1]?.openBy, ["@Q1"]);
  assert.equal(rows[1]?.enforcedByText[0], `[@I2, @I3], ${longProse}`);
  assert.deepEqual(validateSpec(parseLayout(formatted)).diagnostics, []);
});

test("the old block form is a parse error that shows the new form", () => {
  const source = specWith([
    "    @R1",
    "        enforced_by  [@I1]",
    "        open_by      [@Q1]",
    "",
    "    @R2   enforced_by [@I2, @I3]   open_by [@Q1]",
    "    @R8   enforced_by [@I8]   open_by [@Q1]",
  ]);
  const { diagnostics } = validateSpec(parseLayout(source));
  assert.deepEqual(
    diagnostics.map(({ code, line }) => [code, line]),
    [["COVERAGE_BLOCK_FORM", 33]],
  );
  assert.match(
    diagnostics[0]!.message,
    /@R1 {3}enforced_by \[@I1\] {3}open_by \[@Q1\]/,
  );
  assert.throws(() => formatSpec(source), SpecValidationError);
});

test("a coverage entry with no field, or with stray text, is refused", () => {
  const stray = validateSpec(
    parseLayout(
      specWith([
        "    @R1   because enforced_by [@I1]   open_by [@Q1]",
        "    @R2   enforced_by [@I2, @I3]   open_by [@Q1]",
        "    @R8   enforced_by [@I8]   open_by [@Q1]",
      ]),
    ),
  ).diagnostics;
  assert.deepEqual(
    stray.map(({ code }) => code),
    ["COVERAGE_ENTRY"],
  );
  const bare = validateSpec(
    parseLayout(
      specWith([
        "    @R1",
        "    @R2   enforced_by [@I2, @I3]   open_by [@Q1]",
        "    @R8   enforced_by [@I8]   open_by [@Q1]",
      ]),
    ),
  ).diagnostics;
  assert.ok(bare.some(({ code }) => code === "COVERAGE_ENFORCEMENT"));
});

test("a field repeated on one coverage line is refused", () => {
  const { diagnostics } = validateSpec(
    parseLayout(
      specWith([
        "    @R1   enforced_by [@I1]   open_by [@Q1]   open_by [@Q1]",
        "    @R2   enforced_by [@I2, @I3]   open_by [@Q1]",
        "    @R8   enforced_by [@I8]   open_by [@Q1]",
      ]),
    ),
  );
  assert.deepEqual(
    diagnostics.map(({ code }) => code),
    ["DUPLICATE_RECORD_FIELD"],
  );
});
