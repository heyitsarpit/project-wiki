import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  parseLayout,
  parseLayoutWithGrammar,
  type ParsedLayout,
} from "../parser.js";

// The clean-text layout must equal the grammar's layout exactly. Text with a tab or a carriage
// return takes the grammar in both calls, so those cases agree by construction.

function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** The grammar layout moved by a line and source offset, as parseLayout applies them. */
function shifted(
  layout: ParsedLayout,
  lineOffset: number,
  sourceOffset: number,
): ParsedLayout {
  const move = (span: { readonly start: number; readonly end: number }) => ({
    start: span.start + sourceOffset,
    end: span.end + sourceOffset,
  });
  return {
    ...layout,
    sourceOffset,
    lines: layout.lines.map((line) => ({
      ...line,
      number: line.number + lineOffset,
      span: move(line.span),
      contentSpan: move(line.contentSpan),
    })),
    syntaxIssues: layout.syntaxIssues.map((issue) => ({
      ...issue,
      line: issue.line + lineOffset,
    })),
  };
}

const alphabet = [
  "a",
  "b",
  "spec X",
  " ",
  "  ",
  "   ",
  "\n",
  "\n",
  "\n",
  "#",
  "@task.P1",
  "`code`",
  "é",
  " ",
  " ",
  "\0",
  "-",
  ":",
  "\t",
  "\r",
  "\r\n",
];

function randomSources(
  seed: number,
  symbols: readonly string[],
  count: number,
  check: (source: string, random: () => number) => void,
): void {
  const random = seeded(seed);
  for (let iteration = 0; iteration < count; iteration += 1) {
    const length = Math.floor(random() * 40);
    let source = "";
    for (let index = 0; index < length; index += 1)
      source += symbols[Math.floor(random() * symbols.length)]!;
    check(source, random);
  }
}

test("layout of random Spec text matches the grammar, with offsets", () => {
  randomSources(20261113, alphabet, 4000, (source, random) => {
    const lineOffset = Math.floor(random() * 3);
    const sourceOffset = Math.floor(random() * 5);
    assert.deepEqual(
      parseLayout(source, lineOffset, sourceOffset),
      shifted(parseLayoutWithGrammar(source), lineOffset, sourceOffset),
      `source ${JSON.stringify(source)}`,
    );
  });
});

const cleanAlphabet = alphabet.filter((symbol) => !/[\t\r]/.test(symbol));

test("layout of random tab-free, CR-free Spec text matches the grammar", () => {
  randomSources(7, cleanAlphabet, 6000, (source, random) => {
    const lineOffset = Math.floor(random() * 3);
    const sourceOffset = Math.floor(random() * 5);
    assert.deepEqual(
      parseLayout(source, lineOffset, sourceOffset),
      shifted(parseLayoutWithGrammar(source), lineOffset, sourceOffset),
      `source ${JSON.stringify(source)}`,
    );
  });
});

test("layout of every Spec, Plan and Task fixture matches the grammar", async () => {
  const root = fileURLToPath(new URL("../../test/fixtures", import.meta.url));
  const files: string[] = [];
  const visit = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (/\.(spec|task|plan)$/.test(entry.name)) files.push(path);
    }
  };
  await visit(root);
  assert.ok(files.length > 0);
  for (const file of files) {
    const source = await readFile(file, "utf8");
    assert.deepEqual(parseLayout(source), parseLayoutWithGrammar(source), file);
  }
});
