import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

const fixture = fileURLToPath(
  new URL("../../test/fixtures/transaction-execution.spec", import.meta.url),
);
const cli = fileURLToPath(new URL("../cli.js", import.meta.url));

function invoke(command: string, separator = false): string {
  return execFileSync(process.execPath, [cli, command, ...(separator ? ["--"] : []), fixture], { encoding: "utf8" });
}

test("CLI parse, check, and format commands accept the canonical fixture", async () => {
  const parsed = JSON.parse(invoke("parse")) as { name: string; requirements: unknown[] };
  assert.equal(parsed.name, "TransactionExecution");
  assert.equal(parsed.requirements.length, 4);
  assert.equal(invoke("check", true), "TransactionExecution: valid\n");
  assert.equal(invoke("format"), await readFile(fixture, "utf8"));
});
