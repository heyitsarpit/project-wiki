import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { captureFuzzFailure, shrinkFuzzInput } from "../fuzz.js";

test("forced fuzz failures keep replay identity and input and capture fixtures without overwriting", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-fuzz-counterexample-"));
  t.after(async () => rm(root, { recursive: true, force: true }));

  const identity = {
    seed: 24301,
    boundary: "cli-argv-path" as const,
    caseIndex: 17,
  };
  const input = JSON.stringify(
    {
      args: ["check", "--root", "$ROOT/a long path Ω", "--json"],
      expectedExitCode: 0,
    },
    null,
    2,
  );
  const cause = new Error("forced property failure");
  const firstShrinks = shrinkFuzzInput(identity.boundary, input);
  assert.ok(firstShrinks.length > 0);
  assert.deepEqual(shrinkFuzzInput(identity.boundary, input), firstShrinks);
  assert.ok(
    firstShrinks.every(
      (candidate) => Buffer.byteLength(candidate) < Buffer.byteLength(input),
    ),
  );

  const verificationAttempts: string[] = [];
  const first = await captureFuzzFailure({
    identity,
    input,
    cause,
    fixtureDirectory: root,
    stillFails(candidate) {
      verificationAttempts.push(candidate);
      const parsed = JSON.parse(candidate) as { args?: readonly string[] };
      return parsed.args?.[0] === "check" && parsed.args[1] === "--root";
    },
  });
  assert.equal(first.created, true);
  assert.ok(verificationAttempts.length > 0);
  assert.ok(Buffer.byteLength(first.minimizedInput) < Buffer.byteLength(input));
  assert.deepEqual(
    (JSON.parse(first.minimizedInput) as { args: readonly string[] }).args,
    ["check", "--root"],
  );
  assert.ok(first.verifiedShrinkCandidates.includes(first.minimizedInput));
  assert.equal(first.error.cause, cause);
  assert.match(
    first.error.message,
    /seed=24301, boundary=cli-argv-path, case=17/,
  );
  assert.match(
    first.error.message,
    /nub run fuzz --seed=24301 --boundary=cli-argv-path --case=17/,
  );
  assert.match(first.error.message, /Full generated input:/);
  assert.ok(first.error.message.includes(input));
  assert.match(first.error.message, /Verified minimized failing input:/);
  assert.match(first.error.message, /Cause: forced property failure/);

  const originalFixture = await readFile(first.fixturePath, "utf8");
  const fixture = JSON.parse(originalFixture) as {
    identity: typeof identity;
    input: string;
    replay: string;
    minimizedInput: string;
    verifiedShrinkCandidates: readonly string[];
    cause: { name: string; message: string };
  };
  assert.deepEqual(fixture.identity, identity);
  assert.equal(fixture.input, input);
  assert.equal(
    fixture.replay,
    "nub run fuzz --seed=24301 --boundary=cli-argv-path --case=17",
  );
  assert.equal(fixture.minimizedInput, first.minimizedInput);
  assert.deepEqual(
    fixture.verifiedShrinkCandidates,
    first.verifiedShrinkCandidates,
  );
  assert.deepEqual(fixture.cause, {
    name: "Error",
    message: "forced property failure",
  });

  const second = await captureFuzzFailure({
    identity,
    input: "replacement must not overwrite the original counterexample",
    cause: new Error("second forced failure"),
    fixtureDirectory: root,
  });
  assert.equal(second.created, false);
  assert.equal(await readFile(first.fixturePath, "utf8"), originalFixture);
});
