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

function fixture(name: string, area: "input" | "expected", extension = "spec"): string {
  return fileURLToPath(
    new URL(`../../test/fixtures/${area}/${name}.${extension}`, import.meta.url),
  );
}

function invoke(...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
}

test("CLI parse, check, and format commands cover all canonical and mangled .spec fixtures", async (t) => {
  for (const name of fixtureNames) {
    await t.test(name, async () => {
      const specPath = fixture(name, "expected");
      const inputPath = fixture(name, "input");
      const specText = await readFile(specPath, "utf8");
      const inputText = await readFile(inputPath, "utf8");
      const specModel = buildSpecModel(parseLayout(specText));
      const canonicalSpec = formatSpec(specText);

      for (const path of [specPath, inputPath]) {
        const parsed = invoke("parse", path);
        assert.equal(parsed.status, 0, parsed.stderr);
        const parsedModel = JSON.parse(parsed.stdout) as {
          name: string;
          requirements: { line: number }[];
        };
        assert.equal(parsedModel.name, specModel.name);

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

      const inputFormatted = invoke("format", inputPath);
      assert.equal(inputFormatted.status, 0, inputFormatted.stderr);
      assert.equal(inputFormatted.stdout, canonicalSpec);
      assert.equal(buildSpecModel(parseLayout(inputFormatted.stdout)).name, specModel.name);
      assert.equal(invoke("format", "--check", inputPath).status, 1);

      const directory = await mkdtemp(join(tmpdir(), "code-spec-cli-case-"));
      const target = join(directory, `${name}.spec`);
      try {
        await writeFile(target, inputText, "utf8");
        const written = invoke("format", "--write", target);
        assert.equal(written.status, 0, written.stderr);
        assert.equal(await readFile(target, "utf8"), specText);
        assert.equal(invoke("format", "--check", target).status, 0);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    });
  }
});

test("format --check accepts canonical output and rejects mangled input", async () => {
  const canonicalPath = fixture("actor-lifecycle", "expected");
  const canonicalCheck = invoke("format", "--check", canonicalPath);
  assert.equal(canonicalCheck.status, 0, canonicalCheck.stderr);
  assert.match(canonicalCheck.stdout, /: formatted\n$/);

  const mangledPath = fixture("actor-lifecycle", "input");
  const mangledCheck = invoke("format", "--check", mangledPath);
  assert.equal(mangledCheck.status, 1);
  assert.match(mangledCheck.stdout, /: formatting needed\n$/);
});

test("format --write updates only the explicitly named file to canonical output", async () => {
  const directory = await mkdtemp(join(tmpdir(), "code-spec-cli-"));
  const target = join(directory, "lifecycle.spec");
  try {
    const input = await readFile(fixture("actor-lifecycle", "input"), "utf8");
    const expected = await readFile(fixture("actor-lifecycle", "expected"), "utf8");
    await writeFile(target, input, "utf8");

    const written = invoke("format", "--", "--write", target);
    assert.equal(written.status, 0, written.stderr);
    assert.match(written.stdout, /: formatted\n$/);
    assert.equal(await readFile(target, "utf8"), expected);

    const secondWrite = invoke("format", "--write", target);
    assert.equal(secondWrite.status, 0, secondWrite.stderr);
    assert.match(secondWrite.stdout, /: already formatted\n$/);
    assert.equal(await readFile(target, "utf8"), expected);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("format --write refuses a symbolic link without changing its target", async () => {
  const directory = await mkdtemp(join(tmpdir(), "code-spec-cli-link-"));
  const target = join(directory, "source.spec");
  const link = join(directory, "linked.spec");
  try {
    const input = await readFile(fixture("actor-lifecycle", "input"), "utf8");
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

test("Markdown CLI preserves the outer document on preview, check, and write", async () => {
  const input = fixture("markdown-preservation", "input", "md");
  const expected = await readFile(fixture("markdown-preservation", "expected", "md"), "utf8");
  const preview = invoke("format", input);
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(preview.stdout, expected);
  assert.equal(invoke("format", "--check", input).status, 1);
  assert.equal(
    invoke("format", "--check", fixture("markdown-preservation", "expected", "md")).status,
    0,
  );

  const directory = await mkdtemp(join(tmpdir(), "code-spec-cli-md-"));
  const target = join(directory, "preserve.md");
  try {
    await writeFile(target, await readFile(input, "utf8"), "utf8");
    const written = invoke("format", "--write", target);
    assert.equal(written.status, 0, written.stderr);
    assert.equal(await readFile(target, "utf8"), expected);
    assert.equal(
      formatDocument(parseDocument(await readFile(target, "utf8"), "markdown")),
      expected,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("format --write leaves invalid sources byte-identical", async () => {
  const directory = await mkdtemp(join(tmpdir(), "code-spec-cli-invalid-"));
  const target = join(directory, "invalid.spec");
  const invalid =
    "spec Example\nstatus proposed\nbasis inferred\nlocation test\nrequirements\n    R1\n        source evidence\n        must behavior\ncoverage\n    R1\n        enforced-by code\n        proven-by T99\n";
  try {
    await writeFile(target, invalid, "utf8");
    const result = invoke("format", "--write", target);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /UNRESOLVED_REFERENCE/);
    assert.equal(await readFile(target, "utf8"), invalid);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
