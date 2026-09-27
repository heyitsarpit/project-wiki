import assert from "node:assert/strict";
import test from "node:test";

import { parseReference, parseReferenceArray } from "../spec-references.js";

test("reference parser accepts bare stable IDs with their artifact candidates", () => {
  assert.deepEqual(parseReference("@T1"), {
    target: "@T1",
    scope: "local",
    objectId: "T1",
    candidateArtifacts: ["spec", "task"],
  });
  assert.deepEqual(parseReference("@D2"), {
    target: "@D2",
    scope: "local",
    objectId: "D2",
    candidateArtifacts: ["plan"],
  });
  assert.deepEqual(parseReference("@Q1"), {
    target: "@Q1",
    scope: "local",
    objectId: "Q1",
    candidateArtifacts: ["spec", "plan"],
  });
});

test("reference arrays bind bare IDs to their physical artifact context", () => {
  assert.deepEqual(
    parseReferenceArray("[@R1, @spec.Example.R2]", { artifactKind: "spec", artifactId: "Example" }),
    [
      {
        target: "@R1",
        artifactKind: "spec",
        artifactId: "Example",
        objectId: "R1",
        specObjectKind: "R",
      },
      {
        target: "@spec.Example.R2",
        artifactKind: "spec",
        artifactId: "Example",
        objectId: "R2",
        specObjectKind: "R",
      },
    ],
  );
  assert.equal(
    parseReferenceArray("[@D2]", { artifactKind: "spec", artifactId: "Example" }),
    undefined,
  );
  assert.deepEqual(
    parseReferenceArray("[@D2]", { artifactKind: "plan", artifactId: "RebuildWorkflow" }),
    [
      {
        target: "@D2",
        artifactKind: "plan",
        artifactId: "RebuildWorkflow",
        objectId: "D2",
      },
    ],
  );
});
