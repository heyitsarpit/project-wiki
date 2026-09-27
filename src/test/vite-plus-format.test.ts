import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const vp = fileURLToPath(
  new URL("../../node_modules/.bin/vp", import.meta.url),
);
const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));

function formatWithVitePlus(source: string): string {
  return execFileSync(
    vp,
    ["fmt", "--stdin-filepath=src/test/vite-plus-format.test.ts"],
    {
      cwd: repositoryRoot,
      input: source,
      encoding: "utf8",
    },
  );
}

test("Vite+ formatting uses an 80-column width", () => {
  const sourceAtWidth =
    "const options = { preserveAuthoredLineBreaks: true, resolveLocalTargets: true };\n";
  const sourceOverWidth =
    "const options = { preserveAuthoredLineBreaks: true, canonicalizeLocalReferences: true };\n";

  assert.equal(sourceAtWidth.trimEnd().length, 80);
  assert.equal(formatWithVitePlus(sourceAtWidth), sourceAtWidth);

  assert.equal(sourceOverWidth.trimEnd().length, 88);
  const formatted = formatWithVitePlus(sourceOverWidth);
  assert.equal(
    formatted,
    "const options = {\n  preserveAuthoredLineBreaks: true,\n  canonicalizeLocalReferences: true,\n};\n",
  );
  assert.ok(formatted.split(/\r?\n/).every((line) => line.length <= 80));
});
