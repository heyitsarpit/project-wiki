import assert from "node:assert/strict";
import test from "node:test";

import {
  artifactCodecScenarioForCase,
  createCaseRandom,
  runFuzzCase,
  schemaDiagnosticsScenarioForCase,
  shrinkFuzzInput,
} from "../fuzz.js";

test("source-codec shrinker preserves an artifact-specific malformed array", () => {
  const scenario = {
    kind: "artifact-codec",
    artifactKind: "phase-tasks",
    variant: "arrays",
    lineEnding: "crlf",
    prose:
      "First generated paragraph.\n\nUnicode café λ 🧭 and escaped \\\\ path.",
    arrayMembers: ["alpha", "", "beta"],
    filePath: "workflow/tasks/FuzzEpic/P1.task",
    source: [
      "phase P1",
      "    title Fuzz phase",
      "    tasks",
      "        T1",
      "            title T1",
      "            status open",
      "            priority medium",
      "            labels [alpha,,beta]",
      "            description",
      ...Array.from(
        { length: 24 },
        (_, index) =>
          `                generated multiline padding line ${index}`,
      ),
      "",
    ].join("\r\n"),
  };
  const candidates = shrinkFuzzInput(
    "syntax-multiline",
    JSON.stringify(scenario, null, 2),
  );

  assert.ok(
    candidates.length > 0,
    "artifact codec inputs should be shrinkable",
  );
  const shrunk = JSON.parse(candidates[0]!) as typeof scenario;
  assert.equal(shrunk.kind, scenario.kind);
  assert.equal(shrunk.artifactKind, scenario.artifactKind);
  assert.equal(shrunk.variant, scenario.variant);
  assert.match(shrunk.source, /labels \[[^\]]+,\]/);
  assert.ok(
    Buffer.byteLength(candidates[0]!) <
      Buffer.byteLength(JSON.stringify(scenario, null, 2)),
  );
  assert.deepEqual(
    candidates,
    shrinkFuzzInput("syntax-multiline", JSON.stringify(scenario, null, 2)),
  );
});

test("syntax-multiline fuzz runs source codecs for Spec, Plan, Epic, and phase", async () => {
  for (let caseIndex = 0; caseIndex < 16; caseIndex += 1) {
    await runFuzzCase(24_301, "syntax-multiline", caseIndex);
  }
});

test("valid source-codec cases round trip CRLF for every artifact kind", async () => {
  for (let caseIndex = 16; caseIndex < 20; caseIndex += 1) {
    const scenario = artifactCodecScenarioForCase(
      createCaseRandom(24_301, "syntax-multiline", caseIndex),
      caseIndex,
    );
    assert.equal(scenario.variant, "round-trip");
    assert.equal(scenario.lineEnding, "crlf");
    assert.match(scenario.source, /\r\n/);
    await runFuzzCase(24_301, "syntax-multiline", caseIndex);
  }
});

test("schema diagnostics fuzz nested Plan, Epic, phase, task, and comment projections", async () => {
  for (let caseIndex = 0; caseIndex < 6; caseIndex += 1) {
    await runFuzzCase(24_301, "schema-diagnostics", caseIndex);
  }
});

test("schema diagnostics fuzz valid and invalid Spec model projections", async () => {
  for (let caseIndex = 6; caseIndex < 8; caseIndex += 1) {
    const scenario = schemaDiagnosticsScenarioForCase(
      createCaseRandom(24_301, "schema-diagnostics", caseIndex),
      caseIndex,
    );
    assert.equal(scenario.kind, "spec-schema");
    assert.equal(scenario.expected.admitted, caseIndex === 6);
    if (!scenario.expected.admitted) {
      const input = JSON.stringify(scenario, null, 2);
      const candidates = shrinkFuzzInput("schema-diagnostics", input);
      assert.ok(
        candidates.length > 0,
        "Spec schema cases should be shrinkable",
      );
      assert.match(candidates[0]!, /"content": 42/);
      assert.match(candidates[0]!, /model\.roots\[0\]\.children/);
      assert.ok(Buffer.byteLength(candidates[0]!) < Buffer.byteLength(input));
      assert.deepEqual(
        candidates,
        shrinkFuzzInput("schema-diagnostics", input),
      );
    }
    await runFuzzCase(24_301, "schema-diagnostics", caseIndex);
  }
});

test("repository lock fuzzes aliases, contention, operation failure, and cancellation", async () => {
  for (let caseIndex = 0; caseIndex < 4; caseIndex += 1) {
    await runFuzzCase(24_301, "repository-lock", caseIndex);
  }
});
