import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  chmod,
  mkdtemp,
  readFile,
  realpath,
  mkdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

import { runCli } from "../cli.js";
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
const repositoryLockModule = fileURLToPath(
  new URL("../repository-lock.js", import.meta.url),
);
const cliLockStateHome = join(tmpdir(), `code-spec-cli-locks-${process.pid}`);

function fixture(
  name: string,
  area: "input" | "expected",
  extension = "spec",
): string {
  return fileURLToPath(
    new URL(
      `../../test/fixtures/${area}/${name}.${extension}`,
      import.meta.url,
    ),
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

// Specs are repository source artifacts only under wiki/specs; format --write
// needs a repository root (a .git marker) that contains that directory.
async function specRepository(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  await mkdir(join(root, ".git"));
  await mkdir(join(root, "wiki", "specs"), { recursive: true });
  return root;
}

function waitForLine(child: ReturnType<typeof spawn>): Promise<string> {
  return new Promise((resolve, reject) => {
    const lines = createInterface({ input: child.stdout! });
    lines.once("line", (line) => {
      lines.close();
      resolve(line);
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      lines.close();
      reject(
        new Error(
          `Child exited before signaling readiness (code ${code}, signal ${signal}).`,
        ),
      );
    });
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
      assert.equal(
        buildSpecModel(parseLayout(specFormatted.stdout)).name,
        specModel.name,
      );
      const specFormatCheck = invoke("format", "--check", specPath);
      assert.equal(specFormatCheck.status, 0, specFormatCheck.stderr);

      const inputFormatted = invoke("format", inputPath);
      assert.equal(inputFormatted.status, 0, inputFormatted.stderr);
      assert.equal(inputFormatted.stdout, canonicalSpec);
      assert.equal(
        buildSpecModel(parseLayout(inputFormatted.stdout)).name,
        specModel.name,
      );
      assert.equal(invoke("format", "--check", inputPath).status, 1);

      const directory = await specRepository("code-spec-cli-case-");
      const target = join(directory, "wiki", "specs", `${name}.spec`);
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

test("code-spec format supports two- and four-space indentation in stdout, check, and write modes", async (t) => {
  const directory = await specRepository("code-spec-indent-width-");
  t.after(async () => rm(directory, { recursive: true, force: true }));
  const target = join(directory, "wiki", "specs", "WorkflowFormatting.spec");
  const source = await readFile(
    fixture("workflow-formatting", "input"),
    "utf8",
  );
  await writeFile(target, source, "utf8");

  const defaultFormat = invoke("format", target);
  const fourSpaceFormat = invoke("format", "--indent-width", "4", target);
  assert.equal(defaultFormat.status, 0, defaultFormat.stderr);
  assert.equal(fourSpaceFormat.status, 0, fourSpaceFormat.stderr);
  assert.equal(defaultFormat.stdout, fourSpaceFormat.stdout);
  assert.match(defaultFormat.stdout, /^    R1  Stable claim identity$/m);
  assert.ok(
    defaultFormat.stdout.split(/\r?\n/).every((line) => line.length <= 120),
  );

  const twoSpaceFormat = invoke("format", "--indent-width", "2", target);
  assert.equal(twoSpaceFormat.status, 0, twoSpaceFormat.stderr);
  assert.match(twoSpaceFormat.stdout, /^  R1  Stable claim identity$/m);
  assert.match(twoSpaceFormat.stdout, /^    source  agreed naming rule$/m);
  assert.doesNotMatch(
    twoSpaceFormat.stdout,
    /^    R1  Stable claim identity$/m,
  );
  assert.ok(
    twoSpaceFormat.stdout.split(/\r?\n/).every((line) => line.length <= 120),
  );

  const writeTwo = invoke("format", "--write", "--indent-width", "2", target);
  assert.equal(writeTwo.status, 0, writeTwo.stderr);
  assert.equal(await readFile(target, "utf8"), twoSpaceFormat.stdout);
  assert.equal(
    invoke("format", "--check", "--indent-width", "2", target).status,
    0,
  );
  assert.equal(invoke("format", "--check", target).status, 1);

  const writeFour = invoke("format", "--write", "--indent-width", "4", target);
  assert.equal(writeFour.status, 0, writeFour.stderr);
  assert.equal(await readFile(target, "utf8"), defaultFormat.stdout);
  assert.equal(
    invoke("format", "--check", "--indent-width", "4", target).status,
    0,
  );
  assert.equal(invoke("format", "--check", target).status, 0);
  const writeDefault = invoke("format", "--write", target);
  assert.equal(writeDefault.status, 0, writeDefault.stderr);
  assert.equal(await readFile(target, "utf8"), defaultFormat.stdout);

  const invalidWidth = invoke("format", "--indent-width", "3", target);
  assert.equal(invalidWidth.status, 2);
  assert.match(invalidWidth.stderr, /indent-width/i);
});

test("legacy CLI reuses one retained codec admission for check and format write", async (t) => {
  const directory = await specRepository("code-spec-cli-codec-counts-");
  t.after(async () => rm(directory, { recursive: true, force: true }));
  const target = join(directory, "wiki", "specs", "Actor.spec");
  const input = await readFile(fixture("actor-lifecycle", "input"), "utf8");
  const expected = await readFile(
    fixture("actor-lifecycle", "expected"),
    "utf8",
  );
  await writeFile(target, expected, "utf8");

  const checkCounts = { layout: 0, schema: 0 };
  assert.equal(
    await runCli(["check", target], {
      onLayoutParse: () => (checkCounts.layout += 1),
      onSchemaDecode: () => (checkCounts.schema += 1),
    }),
    0,
  );
  assert.deepEqual(checkCounts, { layout: 1, schema: 1 });

  await writeFile(target, input, "utf8");
  const writeCounts = { layout: 0, schema: 0 };
  assert.equal(
    await runCli(["format", "--write", target], {
      onLayoutParse: () => (writeCounts.layout += 1),
      onSchemaDecode: () => (writeCounts.schema += 1),
    }),
    0,
  );
  assert.deepEqual(writeCounts, { layout: 1, schema: 1 });
  assert.equal(await readFile(target, "utf8"), expected);
});

test("legacy format --write uses the checked repository mutation lifecycle", async (t) => {
  const directory = await specRepository("code-spec-cli-mutation-lifecycle-");
  t.after(async () => rm(directory, { recursive: true, force: true }));
  const target = join(directory, "wiki", "specs", "Actor.spec");
  const input = await readFile(fixture("actor-lifecycle", "input"), "utf8");
  const expected = await readFile(
    fixture("actor-lifecycle", "expected"),
    "utf8",
  );
  await writeFile(target, input, "utf8");

  const stages: string[] = [];
  const result = await runCli(["format", "--write", target], undefined, {
    onStage: (stage) => stages.push(stage),
  });

  assert.equal(result, 0);
  assert.equal(await readFile(target, "utf8"), expected);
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

test("bare local references and qualified cross-file references parse at the CLI boundary", async () => {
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
  assert.deepEqual(model.requirements[1]?.supersedes, ["@R1"]);
  assert.deepEqual(model.invariants[0]?.requirementRefs, ["@R1", "@R2"]);
  assert.equal(model.coverage[0]?.requirementRef, "@R1");
  assert.deepEqual(model.coverage[0]?.enforcedBy, ["@I1"]);
  assert.deepEqual(model.coverage[0]?.provenBy, ["@T1"]);
  assert.deepEqual(model.coverage[1]?.openBy, ["@Q1"]);
  assert.equal(invoke("check", expectedPath).status, 0);
  assert.equal(invoke("format", expectedPath).stdout, expected);

  const directory = await mkdtemp(join(tmpdir(), "code-spec-cli-legacy-ref-"));
  try {
    const legacySources = [
      expected.replace("[@R1, @R2]", "[R1 R2]"),
      expected.replace(/supersedes\s+\[@R1\]/, "supersedes [R1]"),
      expected.replace("enforced_by  [@I1]", "enforced_by  [I1]"),
      expected.replace("proven_by    [@T1]", "proven_by    [T1]"),
      expected.replace("open_by      [@Q1]", "open_by      [Q1]"),
      expected.replace(/^    @R1$/m, "    R1"),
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
          /supersedes\s+\[@R1\]/,
          "supersedes [@spec.Other.R1]",
        ),
        diagnostic: /REFERENCE_SCOPE/,
      },
      {
        source: expected.replace(
          /supersedes\s+\[@R1\]/,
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

  const removedFieldDirectory = await mkdtemp(
    join(tmpdir(), "code-spec-cli-removed-field-"),
  );
  const removedFieldPath = join(removedFieldDirectory, "removed-field.spec");
  try {
    await writeFile(
      removedFieldPath,
      expected.replace(
        "\n\nrequirements\n",
        "\nimplements R1\n\nrequirements\n",
      ),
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

test("parse rejects an unqualified legacy ID after an enforced_by reference array", async () => {
  const expected = await readFile(
    fixture("qualified-references", "expected"),
    "utf8",
  );
  const invalid = expected.replace(
    "enforced_by  [@I1]",
    "enforced_by  [@I1], R2",
  );
  assert.notEqual(invalid, expected);

  const directory = await mkdtemp(
    join(tmpdir(), "code-spec-cli-reference-suffix-"),
  );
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

test("check rejects an empty enforced_by invariant array", async () => {
  const expected = await readFile(
    fixture("qualified-references", "expected"),
    "utf8",
  );
  const invalid = expected.replace("enforced_by  [@I1]", "enforced_by  []");
  assert.notEqual(invalid, expected);

  const directory = await mkdtemp(
    join(tmpdir(), "code-spec-cli-empty-enforced_by-"),
  );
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
  const directory = await specRepository("code-spec-cli-");
  const target = join(directory, "wiki", "specs", "lifecycle.spec");
  try {
    const input = await readFile(fixture("actor-lifecycle", "input"), "utf8");
    const expected = await readFile(
      fixture("actor-lifecycle", "expected"),
      "utf8",
    );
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
  const directory = await mkdtemp(
    join(tmpdir(), "code-spec-cli-lock-before-read-"),
  );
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

test("format --write validates malformed arguments before attempting the repository lock", async () => {
  const directory = await mkdtemp(
    join(tmpdir(), "code-spec-cli-malformed-lock-"),
  );
  const blockedStateHome = join(directory, "state-is-a-file");
  const target = join(directory, "source.spec");
  const input = await readFile(fixture("actor-lifecycle", "input"), "utf8");
  try {
    await writeFile(blockedStateHome, "cannot create lock directory", "utf8");
    await writeFile(target, input, "utf8");

    const result = invokeFrom(
      directory,
      { XDG_STATE_HOME: blockedStateHome },
      "format",
      "--write",
      target,
      "extra",
    );

    assert.equal(result.status, 2);
    assert.match(result.stderr, /Usage: code-spec/);
    assert.doesNotMatch(result.stderr, /ENOTDIR|not a directory/i);
    assert.equal(await readFile(target, "utf8"), input);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("format --write derives an absolute target's canonical repository root", async (t) => {
  for (const gitMarker of ["directory", "worktree-file"] as const) {
    await t.test(gitMarker, async (subtest) => {
      const sandbox = await mkdtemp(
        join(tmpdir(), "code-spec-cli-external-repo-"),
      );
      subtest.after(async () => rm(sandbox, { recursive: true, force: true }));
      const repository = join(sandbox, "target-repository");
      const repositoryAlias = join(sandbox, "repository-alias");
      const caller = join(sandbox, "caller");
      const targetDirectory = join(repository, "wiki", "specs");
      const target = join(repositoryAlias, "wiki", "specs", "Actor.spec");
      const stateHome = join(sandbox, "state");
      const input = await readFile(fixture("actor-lifecycle", "input"), "utf8");
      await mkdir(targetDirectory, { recursive: true });
      await mkdir(caller);
      if (gitMarker === "directory") {
        await mkdir(join(repository, ".git"));
      } else {
        await writeFile(
          join(repository, ".git"),
          "gitdir: /tmp/fake-worktree-gitdir\n",
          "utf8",
        );
      }
      await symlink(repository, repositoryAlias, "dir");
      await writeFile(join(targetDirectory, "Actor.spec"), input, "utf8");

      const canonicalRoot = await realpath(repository);
      const lockDirectory = join(stateHome, "workflow", "locks");
      const targetRepositoryLock = join(
        lockDirectory,
        `${createHash("sha256").update(canonicalRoot).digest("hex")}.lock`,
      );
      const lockSentinel = join(sandbox, "lock-sentinel");
      await mkdir(lockDirectory, { recursive: true });
      await writeFile(lockSentinel, "must not follow lock symlinks", "utf8");
      await symlink(lockSentinel, targetRepositoryLock);

      const result = invokeFrom(
        caller,
        { XDG_STATE_HOME: stateHome },
        "format",
        "--write",
        target,
      );
      assert.equal(result.status, 1);
      assert.match(result.stderr, /ELOOP|symbolic link/i);
      assert.equal(await readFile(target, "utf8"), input);
    });
  }
});

test("format --write waits for the canonical target repository lock across directory aliases", async (t) => {
  const previousStateHome = process.env.XDG_STATE_HOME;
  t.after(() => {
    if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previousStateHome;
  });
  for (const gitMarker of ["directory", "worktree-file"] as const) {
    await t.test(gitMarker, async (subtest) => {
      const sandbox = await mkdtemp(
        join(tmpdir(), "code-spec-cli-target-lock-"),
      );
      subtest.after(async () => rm(sandbox, { recursive: true, force: true }));
      const repository = join(sandbox, "target-repository");
      const repositoryAlias = join(sandbox, "repository-alias");
      const targetDirectory = join(repository, "wiki", "specs");
      const target = join(repositoryAlias, "wiki", "specs", "Actor.spec");
      const input = await readFile(fixture("actor-lifecycle", "input"), "utf8");
      const expected = await readFile(
        fixture("actor-lifecycle", "expected"),
        "utf8",
      );
      await mkdir(targetDirectory, { recursive: true });
      if (gitMarker === "directory") {
        await mkdir(join(repository, ".git"));
      } else {
        await writeFile(
          join(repository, ".git"),
          "gitdir: /tmp/fake-worktree-gitdir\n",
          "utf8",
        );
      }
      await symlink(repository, repositoryAlias, "dir");
      await writeFile(join(targetDirectory, "Actor.spec"), input, "utf8");
      process.env.XDG_STATE_HOME = join(sandbox, "state");

      const canonicalRoot = await realpath(repository);
      const holderCode = [
        `const { withRepositoryLock } = await import(${JSON.stringify(pathToFileURL(repositoryLockModule).href)});`,
        `await withRepositoryLock(process.argv[1], async () => {`,
        `  process.stdout.write("LOCKED\\n");`,
        `  process.stdin.resume();`,
        `  await new Promise((resolve) => process.stdin.once("data", resolve));`,
        `});`,
      ].join("\n");
      const holder = spawn(
        process.execPath,
        ["--input-type=module", "-e", holderCode, canonicalRoot],
        {
          env: { ...process.env, XDG_STATE_HOME: process.env.XDG_STATE_HOME },
          stdio: ["pipe", "pipe", "pipe"],
        },
      );
      const holderExited = once(holder, "exit");

      const stages: string[] = [];
      let write: Promise<number> | undefined;
      let writeSettled:
        | Promise<{
            readonly kind: "settled";
            readonly result: PromiseSettledResult<number>;
          }>
        | undefined;
      try {
        assert.equal(await waitForLine(holder), "LOCKED");
        write = runCli(["format", "--write", target], undefined, {
          onStage: (stage) => stages.push(stage),
        });
        writeSettled = write.then(
          (value) => ({
            kind: "settled" as const,
            result: { status: "fulfilled" as const, value },
          }),
          (reason: unknown) => ({
            kind: "settled" as const,
            result: { status: "rejected" as const, reason },
          }),
        );
        const state = await Promise.race([
          writeSettled.then(() => "settled" as const),
          new Promise<"waiting">((resolve) =>
            setTimeout(() => resolve("waiting"), 80),
          ),
        ]);
        assert.equal(state, "waiting");
        assert.deepEqual(
          stages,
          [],
          "the held repository lock blocks mutation",
        );
        assert.equal(await readFile(target, "utf8"), input);
      } finally {
        if (holder.exitCode === null) holder.stdin!.end("release\n");
        await holderExited;
      }

      assert.ok(write);
      assert.ok(writeSettled);
      const writerOutcome = await writeSettled;
      assert.equal(writerOutcome.kind, "settled");
      if (writerOutcome.kind !== "settled") {
        throw new Error("Writer is still waiting after lock release.");
      }
      if (writerOutcome.result.status === "rejected")
        throw writerOutcome.result.reason;
      const writeResult = writerOutcome.result.value;
      assert.equal(writeResult, 0);
      assert.deepEqual(stages, [
        "lock-acquired",
        "snapshot-captured",
        "checked-admitted",
        "proposal-built",
        "validated",
        "transaction-applied",
        "postcondition-verified",
      ]);
      assert.equal(await readFile(target, "utf8"), expected);
    });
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
  const expected = await readFile(
    fixture("markdown-preservation", "expected", "md"),
    "utf8",
  );
  const preview = invoke("format", input);
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(
    preview.stdout,
    /RK1  retry behavior remains explicitly unresolved/,
  );
  assert.equal(preview.stdout, expected);
  assert.equal(invoke("format", "--check", input).status, 1);
  assert.equal(
    invoke(
      "format",
      "--check",
      fixture("markdown-preservation", "expected", "md"),
    ).status,
    0,
  );

  const directory = await specRepository("code-spec-cli-md-");
  const target = join(directory, "wiki", "specs", "preserve.md");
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
  const directory = await specRepository("code-spec-cli-invalid-");
  const target = join(directory, "wiki", "specs", "invalid.spec");
  const invalid =
    "spec Example\nstatus proposed\nbasis inferred\nlocation test\nrequirements\n    R1\n        source evidence\n        must behavior\ncoverage\n    @spec.Example.R1\n        enforced_by implementation code\n        proven_by [@spec.Example.T99]\n";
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
