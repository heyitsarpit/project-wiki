import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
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
  "qualified-references",
] as const;

const cli = fileURLToPath(new URL("../cli.js", import.meta.url));
const cliLockStateHome = join(tmpdir(), `code-spec-cli-locks-${process.pid}`);

function fixture(name: string, area: "input" | "expected", extension = "spec"): string {
  return fileURLToPath(
    new URL(`../../test/fixtures/${area}/${name}.${extension}`, import.meta.url),
  );
}

function invoke(...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], {
    encoding: "utf8",
    env: { ...process.env, XDG_STATE_HOME: cliLockStateHome },
  });
}

function invokeFrom(cwd: string, env: NodeJS.ProcessEnv, ...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], {
    encoding: "utf8",
    cwd,
    env: { ...process.env, XDG_STATE_HOME: cliLockStateHome, ...env },
  });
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

test("qualified reference arrays retain their full targets and reject legacy IDs at the CLI boundary", async () => {
  const expectedPath = fixture("qualified-references", "expected");
  const expected = await readFile(expectedPath, "utf8");
  const parsed = invoke("parse", expectedPath);
  assert.equal(parsed.status, 0, parsed.stderr);
  const model = JSON.parse(parsed.stdout) as {
    header: { derivesFrom: string[] };
    requirements: { id: string; supersedes: string[] }[];
    invariants: { requirementRefs: string[] }[];
    coverage: {
      requirementRef: string;
      enforcedBy: string[];
      provenBy: string[];
      openBy: string[];
    }[];
  };
  assert.deepEqual(model.header.derivesFrom, [
    "@plan.RebuildWorkflow.O1",
    "@task.RebuildWorkflow.T1A23",
  ]);
  assert.equal(model.requirements[0]?.id, "R1");
  assert.deepEqual(model.requirements[1]?.supersedes, ["@spec.QualifiedReferences.R1"]);
  assert.deepEqual(model.invariants[0]?.requirementRefs, [
    "@spec.QualifiedReferences.R1",
    "@spec.QualifiedReferences.R2",
  ]);
  assert.equal(model.coverage[0]?.requirementRef, "@spec.QualifiedReferences.R1");
  assert.deepEqual(model.coverage[0]?.enforcedBy, ["@spec.QualifiedReferences.I1"]);
  assert.deepEqual(model.coverage[0]?.provenBy, ["@spec.QualifiedReferences.T1"]);
  assert.deepEqual(model.coverage[1]?.openBy, ["@spec.QualifiedReferences.Q1"]);
  assert.equal(invoke("check", expectedPath).status, 0);
  assert.equal(invoke("format", expectedPath).stdout, expected);

  const directory = await mkdtemp(join(tmpdir(), "code-spec-cli-legacy-ref-"));
  try {
    const legacySources = [
      expected.replace("[@spec.QualifiedReferences.R1, @spec.QualifiedReferences.R2]", "[R1 R2]"),
      expected.replace(/supersedes\s+\[@spec\.QualifiedReferences\.R1\]/, "supersedes [R1]"),
      expected.replace("enforced-by  [@spec.QualifiedReferences.I1]", "enforced-by  [I1]"),
      expected.replace("proven-by    [@spec.QualifiedReferences.T1]", "proven-by    [T1]"),
      expected.replace("open-by      [@spec.QualifiedReferences.Q1]", "open-by      [Q1]"),
      expected.replace(/^    @spec\.QualifiedReferences\.R1$/m, "    R1"),
    ];
    for (const [index, legacySource] of legacySources.entries()) {
      assert.notEqual(
        legacySource,
        expected,
        `legacy mutation ${index} did not change the fixture`,
      );
      const legacyPath = join(directory, `legacy-${index}.spec`);
      await writeFile(legacyPath, legacySource, "utf8");
      const result = invoke("parse", legacyPath);
      assert.equal(
        result.status,
        1,
        `parse unexpectedly accepted unqualified reference mutation ${index}`,
      );
      assert.match(result.stderr, /UNQUALIFIED_REFERENCE/);
    }
    const wrongLocalTargets = [
      {
        source: expected.replace(
          /supersedes\s+\[@spec\.QualifiedReferences\.R1\]/,
          "supersedes [@spec.Other.R1]",
        ),
        diagnostic: /REFERENCE_SCOPE/,
      },
      {
        source: expected.replace(
          /supersedes\s+\[@spec\.QualifiedReferences\.R1\]/,
          "supersedes [@spec.QualifiedReferences.I1]",
        ),
        diagnostic: /REFERENCE_TARGET/,
      },
    ];
    for (const [index, item] of wrongLocalTargets.entries()) {
      assert.notEqual(
        item.source,
        expected,
        `wrong local target mutation ${index} did not change the fixture`,
      );
      const targetPath = join(directory, `wrong-target-${index}.spec`);
      await writeFile(targetPath, item.source, "utf8");
      const result = invoke("parse", targetPath);
      assert.equal(
        result.status,
        1,
        `parse unexpectedly accepted wrong local target mutation ${index}`,
      );
      assert.match(result.stderr, item.diagnostic);
    }
    const legacyPath = join(directory, "legacy-invariant.spec");
    await writeFile(legacyPath, legacySources[0]!, "utf8");
    for (const command of ["check", "format"] as const) {
      const result = invoke(command, legacyPath);
      assert.equal(
        result.status,
        1,
        `${command} unexpectedly accepted an unqualified invariant reference`,
      );
      assert.match(result.stderr, /UNQUALIFIED_REFERENCE/);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }

  const removedFieldDirectory = await mkdtemp(join(tmpdir(), "code-spec-cli-removed-field-"));
  const removedFieldPath = join(removedFieldDirectory, "removed-field.spec");
  try {
    await writeFile(
      removedFieldPath,
      expected.replace("\n\nrequirements\n", "\nimplements R1\n\nrequirements\n"),
      "utf8",
    );
    for (const command of ["parse", "check", "format"] as const) {
      const result = invoke(command, removedFieldPath);
      assert.equal(
        result.status,
        1,
        `${command} unexpectedly accepted the removed implements field`,
      );
      assert.match(result.stderr, /UNKNOWN_TOP_LEVEL/);
    }
  } finally {
    await rm(removedFieldDirectory, { recursive: true, force: true });
  }
});

test("parse rejects a bare local ID after an enforced-by reference array", async () => {
  const expected = await readFile(fixture("qualified-references", "expected"), "utf8");
  const invalid = expected.replace(
    "enforced-by  [@spec.QualifiedReferences.I1]",
    "enforced-by  [@spec.QualifiedReferences.I1], R2",
  );
  assert.notEqual(invalid, expected);

  const directory = await mkdtemp(join(tmpdir(), "code-spec-cli-reference-suffix-"));
  const target = join(directory, "invalid.spec");
  try {
    await writeFile(target, invalid, "utf8");
    const result = invoke("parse", target);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /UNQUALIFIED_REFERENCE/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("check rejects an empty enforced-by invariant array", async () => {
  const expected = await readFile(fixture("qualified-references", "expected"), "utf8");
  const invalid = expected.replace(
    "enforced-by  [@spec.QualifiedReferences.I1]",
    "enforced-by  []",
  );
  assert.notEqual(invalid, expected);

  const directory = await mkdtemp(join(tmpdir(), "code-spec-cli-empty-enforced-by-"));
  const target = join(directory, "invalid.spec");
  try {
    await writeFile(target, invalid, "utf8");
    const result = invoke("check", target);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /COVERAGE_ENFORCED_IDS/);
  } finally {
    await rm(directory, { recursive: true, force: true });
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
    await chmod(target, 0o640);

    const written = invoke("format", "--", "--write", target);
    assert.equal(written.status, 0, written.stderr);
    assert.match(written.stdout, /: formatted\n$/);
    assert.equal(await readFile(target, "utf8"), expected);
    assert.equal((await stat(target)).mode & 0o777, 0o640);

    const secondWrite = invoke("format", "--write", target);
    assert.equal(secondWrite.status, 0, secondWrite.stderr);
    assert.match(secondWrite.stdout, /: already formatted\n$/);
    assert.equal(await readFile(target, "utf8"), expected);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("format --write acquires the repository lock before reading the target", async () => {
  const directory = await mkdtemp(join(tmpdir(), "code-spec-cli-lock-before-read-"));
  const blockedStateHome = join(directory, "state-is-a-file");
  const missing = join(directory, "missing.spec");
  try {
    await writeFile(blockedStateHome, "cannot create lock directory", "utf8");
    const result = invokeFrom(
      directory,
      { XDG_STATE_HOME: blockedStateHome },
      "format",
      "--write",
      missing,
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /ENOTDIR|not a directory/i);
    assert.doesNotMatch(result.stderr, /missing\.spec/);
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
    "spec Example\nstatus proposed\nbasis inferred\nlocation test\nrequirements\n    R1\n        source evidence\n        must behavior\ncoverage\n    @spec.Example.R1\n        enforced-by implementation code\n        proven-by [@spec.Example.T99]\n";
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
