import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test, { after, before } from "node:test";

import { migrateSpecReferences } from "../spec-reference-migration.js";

const previousStateHome = process.env.XDG_STATE_HOME;
let isolatedStateHome: string | undefined;

before(async () => {
  isolatedStateHome = await mkdtemp(
    join(tmpdir(), "spec-reference-migration-state-"),
  );
  process.env.XDG_STATE_HOME = isolatedStateHome;
});

after(async () => {
  if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME;
  else process.env.XDG_STATE_HOME = previousStateHome;
  if (isolatedStateHome)
    await rm(isolatedStateHome, { recursive: true, force: true });
});

const inputFixture = fileURLToPath(
  new URL(
    "../../test/fixtures/input/spec-reference-migration.spec",
    import.meta.url,
  ),
);
const migrationModule = fileURLToPath(
  new URL("../spec-reference-migration.js", import.meta.url),
);
const expectedFixture = fileURLToPath(
  new URL(
    "../../test/fixtures/expected/spec-reference-migration.spec",
    import.meta.url,
  ),
);
const markdownInputFixture = fileURLToPath(
  new URL(
    "../../test/fixtures/input/spec-reference-migration.md",
    import.meta.url,
  ),
);
const markdownExpectedFixture = fileURLToPath(
  new URL(
    "../../test/fixtures/expected/spec-reference-migration.md",
    import.meta.url,
  ),
);
const ambiguousInputFixture = fileURLToPath(
  new URL(
    "../../test/fixtures/input/spec-reference-migration-ambiguous.spec",
    import.meta.url,
  ),
);
const ambiguousExpectedFixture = fileURLToPath(
  new URL(
    "../../test/fixtures/expected/spec-reference-migration-ambiguous.spec",
    import.meta.url,
  ),
);
const unresolvedInputFixture = fileURLToPath(
  new URL(
    "../../test/fixtures/input/spec-reference-migration-unresolved.spec",
    import.meta.url,
  ),
);
const unresolvedExpectedFixture = fileURLToPath(
  new URL(
    "../../test/fixtures/expected/spec-reference-migration-unresolved.spec",
    import.meta.url,
  ),
);
const malformedInputFixture = fileURLToPath(
  new URL(
    "../../test/fixtures/input/spec-reference-migration-malformed.spec",
    import.meta.url,
  ),
);
const malformedExpectedFixture = fileURLToPath(
  new URL(
    "../../test/fixtures/expected/spec-reference-migration-malformed.spec",
    import.meta.url,
  ),
);
const unterminatedCitationInputFixture = fileURLToPath(
  new URL(
    "../../test/fixtures/input/spec-reference-migration-unterminated-citation.spec",
    import.meta.url,
  ),
);
const unterminatedCitationExpectedFixture = fileURLToPath(
  new URL(
    "../../test/fixtures/expected/spec-reference-migration-unterminated-citation.spec",
    import.meta.url,
  ),
);
const multipleMarkdownFencesInputFixture = fileURLToPath(
  new URL(
    "../../test/fixtures/input/spec-reference-migration-multiple-fences.md",
    import.meta.url,
  ),
);
const multipleMarkdownFencesExpectedFixture = fileURLToPath(
  new URL(
    "../../test/fixtures/expected/spec-reference-migration-multiple-fences.md",
    import.meta.url,
  ),
);
const multipleCitationGroupsInputFixture = fileURLToPath(
  new URL(
    "../../test/fixtures/input/spec-reference-migration-multiple-citations.spec",
    import.meta.url,
  ),
);
const multipleCitationGroupsExpectedFixture = fileURLToPath(
  new URL(
    "../../test/fixtures/expected/spec-reference-migration-multiple-citations.spec",
    import.meta.url,
  ),
);

async function writeRepositoryFile(
  root: string,
  path: string,
  source: string,
): Promise<void> {
  const absolutePath = join(root, path);
  await mkdir(dirname(absolutePath), { recursive: true });
  await writeFile(absolutePath, source, "utf8");
}

function sourceSpanAtLine(source: string, line: number) {
  let start = 0;
  for (let current = 1; current < line; current += 1) {
    const newline = source.indexOf("\n", start);
    assert.notEqual(newline, -1);
    start = newline + 1;
  }
  const newline = source.indexOf("\n", start);
  const end =
    newline < 0
      ? source.length
      : newline - (source[newline - 1] === "\r" ? 1 : 0);
  return { start, end };
}

test("reference migration keeps source-map spans for Spec and fenced Markdown diagnostics", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "spec-reference-migration-spans-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const specSource = "spec Broken\nstatus proposed\n";
  const markdownSource =
    "# Notes\r\n\r\n```spec\r\nspec MarkdownBroken\r\nstatus proposed\r\n```\r\n";
  await writeRepositoryFile(root, "specs/Broken.spec", specSource);
  await writeRepositoryFile(root, "docs/Trace.md", markdownSource);

  const result = await migrateSpecReferences(root, { dryRun: true });

  for (const [filePath, source] of [
    ["specs/Broken.spec", specSource],
    ["docs/Trace.md", markdownSource],
  ] as const) {
    const diagnostic = result.diagnostics.find(
      (candidate) =>
        candidate.code === "METADATA_CARDINALITY" &&
        candidate.filePath === filePath,
    );
    assert.ok(diagnostic, `expected a Spec diagnostic in ${filePath}`);
    assert.deepEqual(
      { start: diagnostic.start, end: diagnostic.end },
      sourceSpanAtLine(source, diagnostic.line),
    );
    assert.ok(source.slice(diagnostic.start!, diagnostic.end!).length > 0);
  }
});

test("one-time migration uses bare local references and preserves existing mixed arrays", async () => {
  const root = await mkdtemp(
    join(tmpdir(), "spec-reference-migration-success-"),
  );
  try {
    const input = await readFile(inputFixture, "utf8");
    const expected = await readFile(expectedFixture, "utf8");
    await writeRepositoryFile(root, "src/MigrationSlice.spec", input);

    const result = await migrateSpecReferences(root);

    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.written, true);
    assert.equal(result.preview.length, 1);
    assert.doesNotMatch(
      result.preview[0]!.after ?? "",
      /@spec\.MigrationSlice\./,
    );
    assert.equal(
      await readFile(join(root, "src/MigrationSlice.spec"), "utf8"),
      expected,
    );

    const secondRun = await migrateSpecReferences(root);
    assert.deepEqual(secondRun.diagnostics, []);
    assert.equal(secondRun.written, false);
    assert.deepEqual(secondRun.preview, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("one-time migration normalizes module invariant citations and coverage refs", async () => {
  const root = await mkdtemp(
    join(tmpdir(), "spec-reference-migration-module-invariants-"),
  );
  try {
    const input = (await readFile(inputFixture, "utf8"))
      .replace(
        "\nowner MigrationService",
        "\ninvariants\n    I3 Module-wide behavior remains coherent [R3]\n\nowner MigrationService",
      )
      .replace(
        "enforced_by repository review",
        "enforced_by I1 I3, repository review",
      );
    await writeRepositoryFile(root, "src/MigrationSlice.spec", input);

    const result = await migrateSpecReferences(root);
    const migrated = await readFile(
      join(root, "src/MigrationSlice.spec"),
      "utf8",
    );

    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.written, true);
    assert.match(
      migrated,
      /I3[ \t]+Module-wide behavior remains coherent \[@R3\]/,
    );
    assert.match(migrated, /enforced_by\s+\[@I1, @I3\], repository review/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("migration writes through the checked repository mutation lifecycle", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "spec-reference-migration-lifecycle-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  const input = await readFile(inputFixture, "utf8");
  await writeRepositoryFile(root, "src/MigrationSlice.spec", input);

  const stages: string[] = [];
  const result = await migrateSpecReferences(root, {
    mutationObserver: { onStage: (stage) => stages.push(stage) },
  });

  assert.equal(result.written, true);
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(stages, [
    "lock-acquired",
    "snapshot-captured",
    "checked-admitted",
    "proposal-built",
    "validated",
    "transaction-applied",
    "postcondition-verified",
  ]);
});

test("migration aborts if a new reference candidate appears at the staged snapshot boundary", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "spec-reference-migration-inventory-race-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  const input = await readFile(inputFixture, "utf8");
  const newCandidate = input.replace("MigrationSlice", "AddedCandidate");
  await writeRepositoryFile(root, "src/MigrationSlice.spec", input);

  let snapshotChecks = 0;
  const migration = migrateSpecReferences(root, {
    assertReadSnapshot: async () => {
      snapshotChecks += 1;
      if (snapshotChecks === 2) {
        await writeRepositoryFile(
          root,
          "src/AddedCandidate.spec",
          newCandidate,
        );
      }
    },
  });

  await assert.rejects(
    migration,
    /Repository source inventory changed after preflight/,
  );
  assert.equal(snapshotChecks, 2);
  assert.equal(
    await readFile(join(root, "src/MigrationSlice.spec"), "utf8"),
    input,
  );
  assert.equal(
    await readFile(join(root, "src/AddedCandidate.spec"), "utf8"),
    newCandidate,
  );
});

test("migration preserves a concurrent edit to a target file at the staged snapshot boundary", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "spec-reference-migration-target-race-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  const input = await readFile(inputFixture, "utf8");
  const targetPath = join(root, "src/MigrationSlice.spec");
  await writeRepositoryFile(root, "src/MigrationSlice.spec", input);

  const concurrentSource = `${input}\n# external edit\n`;
  let snapshotChecks = 0;
  const migration = migrateSpecReferences(root, {
    assertReadSnapshot: async () => {
      snapshotChecks += 1;
      if (snapshotChecks === 2)
        await writeFile(targetPath, concurrentSource, "utf8");
    },
  });

  await assert.rejects(
    migration,
    /(?:File changed|Repository source changed) after preflight: src\/MigrationSlice\.spec/,
  );
  assert.equal(snapshotChecks, 2);
  assert.equal(await readFile(targetPath, "utf8"), concurrentSource);
});

test("migration rolls back earlier targets when a later target is edited during commit", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "spec-reference-migration-multi-file-race-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  const firstInput = await readFile(inputFixture, "utf8");
  const firstExpected = await readFile(expectedFixture, "utf8");
  const secondInput = firstInput.replaceAll(
    "MigrationSlice",
    "OtherMigrationSlice",
  );
  const firstPath = join(root, "src/A.spec");
  const secondPath = join(root, "src/B.spec");
  await writeRepositoryFile(root, "src/A.spec", firstInput);
  await writeRepositoryFile(root, "src/B.spec", secondInput);
  const concurrentSecond = `${secondInput}\n# external edit\n`;

  let externalEditApplied = false;
  const migration = migrateSpecReferences(root, {
    assertReadSnapshot: async () => {
      if (
        externalEditApplied ||
        (await readFile(firstPath, "utf8")) !== firstExpected
      )
        return;
      externalEditApplied = true;
      await writeFile(secondPath, concurrentSecond, "utf8");
    },
  });

  await assert.rejects(
    migration,
    /(?:File changed|Repository source changed) after preflight: src\/B\.spec/,
  );
  assert.equal(externalEditApplied, true);
  assert.equal(await readFile(firstPath, "utf8"), firstInput);
  assert.equal(await readFile(secondPath, "utf8"), concurrentSecond);
});

test("migration refuses a workflow/spec.index change after checked admission", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "spec-reference-migration-index-race-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  const input = await readFile(inputFixture, "utf8");
  await writeRepositoryFile(root, "src/MigrationSlice.spec", input);

  let injected = false;
  const migration = migrateSpecReferences(root, {
    assertReadSnapshot: async () => {
      if (injected) return;
      injected = true;
      await writeFile(
        join(root, "workflow/spec.index"),
        "specs/External.spec\n",
      );
    },
  });

  await assert.rejects(
    migration,
    /File changed after preflight: workflow\/spec\.index/,
  );
  assert.equal(injected, true);
  assert.equal(
    await readFile(join(root, "src/MigrationSlice.spec"), "utf8"),
    input,
  );
  assert.equal(
    await readFile(join(root, "workflow/spec.index"), "utf8"),
    "specs/External.spec\n",
  );
});

test("dry-run previews fenced Markdown migration without changing CRLF surroundings", async () => {
  const root = await mkdtemp(
    join(tmpdir(), "spec-reference-migration-markdown-"),
  );
  try {
    const input = (await readFile(markdownInputFixture, "utf8")).replace(
      /\n/g,
      "\r\n",
    );
    const expected = (await readFile(markdownExpectedFixture, "utf8")).replace(
      /\n/g,
      "\r\n",
    );
    const specInput = await readFile(inputFixture, "utf8");
    const specExpected = await readFile(expectedFixture, "utf8");
    await writeRepositoryFile(root, "docs/Spec.md", input);
    await writeRepositoryFile(root, "src/MigrationSlice.spec", specInput);

    const layoutParses: string[] = [];
    const schemaAdmissions: string[] = [];
    const result = await migrateSpecReferences(root, {
      dryRun: true,
      specArtifactCodecObserver: {
        onLayoutParse: (kind) => layoutParses.push(kind),
        onSchemaDecode: (kind) => schemaAdmissions.push(kind),
      },
    });

    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.written, false);
    assert.deepEqual(layoutParses, ["spec", "spec", "spec", "spec"]);
    assert.deepEqual(schemaAdmissions, layoutParses);
    assert.deepEqual(
      result.preview.map(({ path }) => path),
      ["docs/Spec.md", "src/MigrationSlice.spec"],
    );
    assert.equal(result.preview[0]?.before, input);
    assert.equal(result.preview[0]?.after, expected);
    assert.equal(result.preview[1]?.before, specInput);
    assert.equal(result.preview[1]?.after, specExpected);
    assert.equal(await readFile(join(root, "docs/Spec.md"), "utf8"), input);
    assert.equal(
      await readFile(join(root, "src/MigrationSlice.spec"), "utf8"),
      specInput,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("ambiguous fields and prose references prevent every repository write", async () => {
  const root = await mkdtemp(
    join(tmpdir(), "spec-reference-migration-ambiguous-"),
  );
  try {
    const eligible = await readFile(inputFixture, "utf8");
    const expectedEligible = await readFile(expectedFixture, "utf8");
    const ambiguous = await readFile(ambiguousInputFixture, "utf8");
    const expectedAmbiguous = await readFile(ambiguousExpectedFixture, "utf8");
    await writeRepositoryFile(root, "a/Eligible.spec", eligible);
    await writeRepositoryFile(root, "z/Ambiguous.spec", ambiguous);

    const result = await migrateSpecReferences(root);

    assert.equal(result.written, false);
    assert.ok(
      result.diagnostics.some(
        ({ code }) => code === "MIGRATION_AMBIGUOUS_FIELD",
      ),
    );
    assert.ok(
      result.diagnostics.some(
        ({ code }) => code === "MIGRATION_AMBIGUOUS_REFERENCE",
      ),
    );
    assert.deepEqual(
      result.preview.map(({ path }) => path),
      ["a/Eligible.spec", "z/Ambiguous.spec"],
    );
    assert.equal(result.preview[0]?.after, expectedEligible);
    assert.equal(
      await readFile(join(root, "a/Eligible.spec"), "utf8"),
      eligible,
    );
    assert.equal(
      await readFile(join(root, "z/Ambiguous.spec"), "utf8"),
      expectedAmbiguous,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("unresolved local IDs prevent a write", async () => {
  const root = await mkdtemp(
    join(tmpdir(), "spec-reference-migration-unresolved-"),
  );
  try {
    const input = await readFile(unresolvedInputFixture, "utf8");
    const expected = await readFile(unresolvedExpectedFixture, "utf8");
    await writeRepositoryFile(root, "src/UnresolvedMigration.spec", input);

    const result = await migrateSpecReferences(root);

    assert.equal(result.written, false);
    assert.ok(
      result.diagnostics.some(
        ({ code }) => code === "MIGRATION_UNRESOLVED_REFERENCE",
      ),
    );
    assert.equal(
      await readFile(join(root, "src/UnresolvedMigration.spec"), "utf8"),
      expected,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("malformed arrays and qualified references refuse the whole migration", async () => {
  const root = await mkdtemp(
    join(tmpdir(), "spec-reference-migration-malformed-"),
  );
  try {
    const eligible = await readFile(inputFixture, "utf8");
    const expectedEligible = await readFile(expectedFixture, "utf8");
    const malformed = await readFile(malformedInputFixture, "utf8");
    const expectedMalformed = await readFile(malformedExpectedFixture, "utf8");
    await writeRepositoryFile(root, "a/Eligible.spec", eligible);
    await writeRepositoryFile(root, "z/Malformed.spec", malformed);

    const result = await migrateSpecReferences(root);

    assert.equal(result.written, false);
    assert.ok(
      result.diagnostics.some(
        ({ code }) => code === "MIGRATION_AMBIGUOUS_REFERENCE",
      ),
    );
    assert.ok(
      result.diagnostics.some(
        ({ code }) =>
          code === "UNQUALIFIED_REFERENCE" || code === "REFERENCE_SYNTAX",
      ),
    );
    assert.equal(
      result.preview.find(({ path }) => path === "a/Eligible.spec")?.after,
      expectedEligible,
    );
    assert.equal(
      await readFile(join(root, "a/Eligible.spec"), "utf8"),
      eligible,
    );
    assert.equal(
      await readFile(join(root, "z/Malformed.spec"), "utf8"),
      expectedMalformed,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("unterminated invariant citations prevent migration writes", async () => {
  const root = await mkdtemp(
    join(tmpdir(), "spec-reference-migration-unterminated-"),
  );
  try {
    const input = await readFile(unterminatedCitationInputFixture, "utf8");
    const expected = await readFile(
      unterminatedCitationExpectedFixture,
      "utf8",
    );
    const eligible = await readFile(inputFixture, "utf8");
    await writeRepositoryFile(root, "a/Unterminated.spec", input);
    await writeRepositoryFile(root, "z/Eligible.spec", eligible);

    const result = await migrateSpecReferences(root);

    assert.equal(result.written, false);
    assert.ok(
      result.diagnostics.some(
        ({ code, filePath }) =>
          code === "MIGRATION_AMBIGUOUS_REFERENCE" &&
          filePath === "a/Unterminated.spec",
      ),
    );
    assert.equal(
      await readFile(join(root, "a/Unterminated.spec"), "utf8"),
      expected,
    );
    assert.equal(
      await readFile(join(root, "z/Eligible.spec"), "utf8"),
      eligible,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("multiple or surrounded invariant citations refuse all repository writes", async () => {
  const root = await mkdtemp(
    join(tmpdir(), "spec-reference-migration-multiple-citations-"),
  );
  try {
    const input = await readFile(multipleCitationGroupsInputFixture, "utf8");
    const expected = await readFile(
      multipleCitationGroupsExpectedFixture,
      "utf8",
    );
    const eligible = await readFile(inputFixture, "utf8");
    const expectedEligible = await readFile(expectedFixture, "utf8");
    await writeRepositoryFile(root, "a/MultipleCitations.spec", input);
    await writeRepositoryFile(root, "z/Eligible.spec", eligible);

    const result = await migrateSpecReferences(root);

    assert.equal(result.written, false);
    assert.ok(
      result.diagnostics.some(
        ({ code, filePath }) =>
          code === "MIGRATION_AMBIGUOUS_REFERENCE" &&
          filePath === "a/MultipleCitations.spec",
      ),
    );
    assert.equal(
      result.preview.find(({ path }) => path === "z/Eligible.spec")?.after,
      expectedEligible,
    );
    assert.equal(
      await readFile(join(root, "a/MultipleCitations.spec"), "utf8"),
      expected,
    );
    assert.equal(
      await readFile(join(root, "z/Eligible.spec"), "utf8"),
      eligible,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("multiple Markdown fences report one document diagnostic", async () => {
  const root = await mkdtemp(
    join(tmpdir(), "spec-reference-migration-fences-"),
  );
  try {
    const input = await readFile(multipleMarkdownFencesInputFixture, "utf8");
    const expected = await readFile(
      multipleMarkdownFencesExpectedFixture,
      "utf8",
    );
    await writeRepositoryFile(root, "docs/Multiple.md", input);

    const result = await migrateSpecReferences(root);

    assert.equal(result.written, false);
    assert.equal(
      result.diagnostics.filter(({ code }) => code === "SPEC_FENCE_MULTIPLE")
        .length,
      1,
    );
    assert.equal(
      await readFile(join(root, "docs/Multiple.md"), "utf8"),
      expected,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("duplicate or missing source spec IDs prevent every write", async () => {
  const root = await mkdtemp(
    join(tmpdir(), "spec-reference-migration-identities-"),
  );
  try {
    const input = await readFile(inputFixture, "utf8");
    const missingId = input.replace(/^spec MigrationSlice\n/, "");
    await writeRepositoryFile(root, "a/First.spec", input);
    await writeRepositoryFile(root, "b/Second.spec", input);
    await writeRepositoryFile(root, "c/Missing.spec", missingId);

    const result = await migrateSpecReferences(root);

    assert.equal(result.written, false);
    assert.ok(
      result.diagnostics.some(
        ({ code }) => code === "MIGRATION_DUPLICATE_SPEC_ID",
      ),
    );
    assert.ok(
      result.diagnostics.some(
        ({ code }) => code === "MIGRATION_MISSING_SPEC_ID",
      ),
    );
    assert.equal(await readFile(join(root, "a/First.spec"), "utf8"), input);
    assert.equal(await readFile(join(root, "b/Second.spec"), "utf8"), input);
    assert.equal(
      await readFile(join(root, "c/Missing.spec"), "utf8"),
      missingId,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("migration diagnostics sort Unicode paths by code point across locales", async () => {
  const root = await mkdtemp(
    join(tmpdir(), "spec-reference-migration-locale-order-"),
  );
  try {
    const input = await readFile(inputFixture, "utf8");
    const duplicateWithAmbiguousField = input.replace(
      "status proposed\n",
      "implements R1\nstatus proposed\n",
    );
    await writeRepositoryFile(root, "specs/alpha.spec", input);
    await writeRepositoryFile(
      root,
      "specs/zeta.spec",
      duplicateWithAmbiguousField,
    );
    await writeRepositoryFile(root, "specs/äther.spec", input);

    const expected = [
      {
        filePath: "specs/zeta.spec",
        line: 1,
        code: "MIGRATION_DUPLICATE_SPEC_ID",
      },
      {
        filePath: "specs/zeta.spec",
        line: 2,
        code: "MIGRATION_AMBIGUOUS_FIELD",
      },
      {
        filePath: "specs/zeta.spec",
        line: 2,
        code: "UNKNOWN_TOP_LEVEL",
      },
      {
        filePath: "specs/äther.spec",
        line: 1,
        code: "MIGRATION_DUPLICATE_SPEC_ID",
      },
    ];
    const script = [
      'import { pathToFileURL } from "node:url";',
      "const { migrateSpecReferences } = await import(pathToFileURL(process.argv[2]));",
      "const result = await migrateSpecReferences(process.argv[1], { dryRun: true });",
      "process.stdout.write(JSON.stringify(result.diagnostics.map(({ filePath, line, code }) => ({ filePath, line, code }))));",
    ].join("\n");

    for (const locale of ["en_US.UTF-8", "sv_SE.UTF-8"]) {
      const result = spawnSync(
        process.execPath,
        ["--input-type=module", "--eval", script, root, migrationModule],
        {
          encoding: "utf8",
          env: { ...process.env, LANG: locale, LC_ALL: locale },
        },
      );

      assert.equal(
        result.status,
        0,
        `migration subprocess under ${locale}: ${result.stderr}`,
      );
      assert.deepEqual(
        JSON.parse(result.stdout),
        expected,
        `diagnostic order under ${locale}`,
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("preflight rejects an existing local reference with the wrong source scope", async () => {
  const root = await mkdtemp(join(tmpdir(), "spec-reference-migration-scope-"));
  try {
    const eligible = await readFile(inputFixture, "utf8");
    const expectedEligible = await readFile(expectedFixture, "utf8");
    const otherSpec = eligible.replace(
      /^spec MigrationSlice\n/,
      "spec OtherSpec\n",
    );
    const expectedOtherSpec = expectedEligible
      .replace(/^spec MigrationSlice\n/, "spec OtherSpec\n")
      .replaceAll("@spec.MigrationSlice.", "@spec.OtherSpec.");
    const input = (await readFile(expectedFixture, "utf8")).replace(
      "supersedes [@R1]",
      "supersedes [@spec.OtherSpec.R1]",
    );
    await writeRepositoryFile(root, "src/MigrationSlice.spec", input);
    await writeRepositoryFile(root, "src/OtherSpec.spec", otherSpec);

    const result = await migrateSpecReferences(root);

    assert.equal(result.written, false);
    assert.ok(
      result.diagnostics.some(({ code }) => code === "REFERENCE_SCOPE"),
    );
    assert.equal(
      result.preview.find(({ path }) => path === "src/OtherSpec.spec")?.after,
      expectedOtherSpec,
    );
    assert.equal(
      await readFile(join(root, "src/MigrationSlice.spec"), "utf8"),
      input,
    );
    assert.equal(
      await readFile(join(root, "src/OtherSpec.spec"), "utf8"),
      otherSpec,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
