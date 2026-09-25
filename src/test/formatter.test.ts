import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { formatSpec } from "../formatter.js";
import { parseLayout } from "../parser.js";
import { buildSpecModel } from "../spec-model.js";

const fixture = fileURLToPath(
  new URL("../../test/fixtures/transaction-execution.spec", import.meta.url),
);

test("canonical formatting preserves the complete fixture and is idempotent", async () => {
  const source = await readFile(fixture, "utf8");
  const formatted = formatSpec(source);

  assert.equal(formatted, source);
  assert.equal(formatSpec(formatted), formatted);
  assert.deepEqual(buildSpecModel(parseLayout(formatted)), buildSpecModel(parseLayout(source)));
});

test("formatting normalizes CRLF, outer blank lines, trailing spaces, and final newline", async () => {
  const source = await readFile(fixture, "utf8");
  const noisy = `\r\n${source.replace("spec TransactionExecution\n", "spec TransactionExecution  \n").replaceAll("\n\n", "\n   \n").replaceAll("\n", "\r\n")}\r\n\r\n`;
  const formatted = formatSpec(noisy);

  assert.equal(formatted, source);
  assert.equal(formatSpec(formatted), formatted);
});
