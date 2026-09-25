import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { parseDocument } from "../document.js";
import { formatDocument, formatSpec } from "../formatter.js";
import { parseLayout } from "../parser.js";
import { buildSpecModel } from "../spec-model.js";

const fixtureNames = [
  "transaction-execution",
  "actor-lifecycle",
  "context-lineage",
  "submission-overlap",
] as const;

const cli = fileURLToPath(new URL("../cli.js", import.meta.url));

function fixture(name: string, extension: string): string {
  return fileURLToPath(new URL(`../../test/fixtures/${name}${extension}`, import.meta.url));
}

function invoke(...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
}

test("CLI parse, check, and format commands cover every canonical .spec and .md fixture", async (t) => {
  for (const name of fixtureNames) {
    await t.test(name, async () => {
      const specPath = fixture(name, ".spec");
      const markdownPath = fixture(name, ".md");
      const specText = await readFile(specPath, "utf8");
      const markdownText = await readFile(markdownPath, "utf8");
      const specModel = buildSpecModel(parseLayout(specText));
      const markdownModel = buildSpecModel(parseDocument(markdownText, "markdown").layout);
      const canonicalSpec = formatSpec(specText);
      const canonicalMarkdown = formatDocument(parseDocument(markdownText, "markdown"));

      for (const path of [specPath, markdownPath]) {
        const parsed = invoke("parse", path);
        assert.equal(parsed.status, 0, parsed.stderr);
        const expectedModel = path === specPath ? specModel : markdownModel;
        const parsedModel = JSON.parse(parsed.stdout) as {
          name: string;
          requirements: { line: number }[];
        };
        assert.equal(parsedModel.name, expectedModel.name);
        assert.equal(parsedModel.requirements[0]?.line, expectedModel.requirements[0]?.line);

        const checked = invoke("check", path);
        assert.equal(checked.status, 0, checked.stderr);
        assert.equal(checked.stdout, `${specModel.name}: valid\n`);
      }

      const specFormatted = invoke("format", specPath);
      assert.equal(specFormatted.status, 0, specFormatted.stderr);
      assert.equal(specFormatted.stdout, canonicalSpec);
      assert.equal(buildSpecModel(parseLayout(specFormatted.stdout)).name, specModel.name);
      const specFormatCheck = invoke("format", "--check", specPath);
      assert.equal(specFormatCheck.status, 0, specFormatCheck.stderr);

      const markdownFormatted = invoke("format", markdownPath);
      assert.equal(markdownFormatted.status, 0, markdownFormatted.stderr);
      assert.equal(markdownFormatted.stdout, canonicalMarkdown);
      assert.equal(buildSpecModel(parseDocument(markdownFormatted.stdout, "markdown").layout).name, markdownModel.name);
      const markdownFormatCheck = invoke("format", "--", "--check", markdownPath);
      assert.equal(markdownFormatCheck.status, 0, markdownFormatCheck.stderr);
    });
  }
});

test("format --check accepts canonical output and rejects mangled input", async () => {
  const canonicalPath = fixture("actor-lifecycle", ".expected.spec");
  const canonicalCheck = invoke("format", "--check", canonicalPath);
  assert.equal(canonicalCheck.status, 0, canonicalCheck.stderr);
  assert.match(canonicalCheck.stdout, /: formatted\n$/);

  const mangledPath = fixture("actor-lifecycle", ".input.spec");
  const mangledCheck = invoke("format", "--check", mangledPath);
  assert.equal(mangledCheck.status, 1);
  assert.match(mangledCheck.stdout, /: formatting needed\n$/);
});

test("format --write updates only the explicitly named file to canonical output", async () => {
  const directory = await mkdtemp(join(tmpdir(), "code-spec-cli-"));
  const target = join(directory, "lifecycle.spec");
  try {
    const input = await readFile(fixture("actor-lifecycle", ".input.spec"), "utf8");
    const expected = await readFile(fixture("actor-lifecycle", ".expected.spec"), "utf8");
    await writeFile(target, input, "utf8");

    const written = invoke("format", "--", "--write", target);
    assert.equal(written.status, 0, written.stderr);
    assert.match(written.stdout, /: formatted\n$/);
    assert.equal(await readFile(target, "utf8"), expected);

    const secondWrite = invoke("format", "--write", target);
    assert.equal(secondWrite.status, 0, secondWrite.stderr);
    assert.match(secondWrite.stdout, /: already formatted\n$/);
    assert.equal((await readFile(target, "utf8")), expected);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("format --write refuses a symbolic link without changing its target", async () => {
  const directory = await mkdtemp(join(tmpdir(), "code-spec-cli-link-"));
  const target = join(directory, "source.spec");
  const link = join(directory, "linked.spec");
  try {
    const input = await readFile(fixture("actor-lifecycle", ".input.spec"), "utf8");
    await writeFile(target, input, "utf8");
    await symlink(target, link);

    const result = invoke("format", "--write", link);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Refusing to replace a symbolic link/);
    assert.equal(await readFile(target, "utf8"), input);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
