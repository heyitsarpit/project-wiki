import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  FUZZ_BOUNDARIES,
  FuzzUsageError,
  createCaseRandom,
  parseFuzzArguments,
  sameCanonicalPathIdentity,
} from "../fuzz.js";

test("CLI path oracle identifies a regular file and its symlink alias canonically", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-cli-path-identity-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const target = join(root, "regular-file-root");
  const alias = join(root, "regular-file-root-alias");
  await writeFile(target, "not a directory\n", "utf8");
  await symlink(target, alias);

  assert.equal(await sameCanonicalPathIdentity(target, alias), true);
});

test("fuzz CLI defaults to the bounded routine profile and exposes only implemented boundaries", () => {
  assert.deepEqual(parseFuzzArguments([]), {
    mode: "profile",
    profile: "routine",
  });
  assert.deepEqual(parseFuzzArguments(["--extended"]), {
    mode: "profile",
    profile: "extended",
  });
  assert.deepEqual(
    FUZZ_BOUNDARIES.map(({ id, kind }) => ({ id, kind })),
    [
      { id: "syntax-multiline", kind: "memory" },
      { id: "schema-diagnostics", kind: "memory" },
      { id: "reference-graph", kind: "memory" },
      { id: "checked-reference-graph", kind: "temporary" },
      { id: "cli-argv-path", kind: "temporary" },
      { id: "repository-lock", kind: "temporary" },
      { id: "transaction-fault", kind: "temporary" },
      { id: "coordinator-transaction-fault", kind: "temporary" },
      { id: "incremental-parity", kind: "temporary" },
    ],
  );
});

test("fuzz CLI parses an exact replay tuple and rejects incomplete, duplicate, and future boundaries", () => {
  assert.deepEqual(
    parseFuzzArguments([
      "--seed=24301",
      "--boundary=syntax-multiline",
      "--case=17",
    ]),
    {
      mode: "case",
      seed: 24301,
      boundary: "syntax-multiline",
      caseIndex: 17,
    },
  );
  assert.deepEqual(
    parseFuzzArguments([
      "--seed=24301",
      "--boundary=schema-diagnostics",
      "--case=17",
    ]),
    {
      mode: "case",
      seed: 24301,
      boundary: "schema-diagnostics",
      caseIndex: 17,
    },
  );

  for (const args of [
    ["--seed=24301"],
    ["--boundary=syntax-multiline", "--case=0"],
    ["--seed=24301", "--boundary=syntax-multiline"],
    ["--seed=24301", "--seed=2", "--boundary=syntax-multiline", "--case=0"],
    ["--seed=0", "--boundary=syntax-multiline", "--case=0"],
    ["--seed=01", "--boundary=syntax-multiline", "--case=0"],
    ["--seed=4294967296", "--boundary=syntax-multiline", "--case=0"],
    ["--seed=+1", "--boundary=syntax-multiline", "--case=0"],
    ["--seed=24301", "--boundary=not-implemented", "--case=0"],
    ["--seed=24301", "--boundary=syntax-multiline", "--case=1000"],
    ["--seed=24301", "--boundary=cli-argv-path", "--case=128"],
    ["--seed=24301", "--boundary=transaction-fault", "--case=128"],
    ["--seed=24301", "--boundary=coordinator-transaction-fault", "--case=128"],
    ["--seed=24301", "--boundary=syntax-multiline", "--case=-1"],
    ["--seed=24301", "--boundary=syntax-multiline", "--case=9007199254740992"],
    ["--extended", "--extended"],
    ["--extended", "--seed=24301", "--boundary=syntax-multiline", "--case=0"],
    ["--seed", "24301", "--boundary=syntax-multiline", "--case=0"],
    ["--mystery"],
  ]) {
    assert.throws(
      () => parseFuzzArguments(args),
      FuzzUsageError,
      args.join(" "),
    );
  }
});

test("fuzz case random streams are stable for the full seed-boundary-index identity", () => {
  const first = createCaseRandom(24301, "syntax-multiline", 17);
  const replay = createCaseRandom(24301, "syntax-multiline", 17);
  const otherBoundary = createCaseRandom(24301, "reference-graph", 17);
  const stream = (caseIndex: number): readonly number[] => {
    const random = createCaseRandom(24301, "syntax-multiline", caseIndex);
    return Array.from({ length: 8 }, () => random.nextUint());
  };

  assert.deepEqual(
    Array.from({ length: 32 }, () => first.nextUint()),
    Array.from({ length: 32 }, () => replay.nextUint()),
  );
  assert.notDeepEqual(
    stream(17),
    stream(18),
    "case index must affect the random stream",
  );
  assert.notDeepEqual(
    stream(17),
    stream(19),
    "different case indices must stay distinct",
  );
  assert.notDeepEqual(
    Array.from({ length: 8 }, () => otherBoundary.nextUint()),
    stream(17),
    "boundary identity must affect the random stream",
  );
});
