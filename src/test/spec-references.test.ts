import assert from "node:assert/strict";
import test from "node:test";

import {
  containsUnqualifiedStableId,
  parseReference,
  parseReferenceArray,
  parseReferenceArrayPrefix,
} from "../spec-references.js";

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
    parseReferenceArray("[@R1, @spec.Example.R2]", {
      artifactKind: "spec",
      artifactId: "Example",
    }),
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
    parseReferenceArray("[@D2]", {
      artifactKind: "spec",
      artifactId: "Example",
    }),
    undefined,
  );
  assert.deepEqual(
    parseReferenceArray("[@D2]", {
      artifactKind: "plan",
      artifactId: "RebuildWorkflow",
    }),
    [
      {
        target: "@D2",
        artifactKind: "plan",
        artifactId: "RebuildWorkflow",
        objectId: "D2",
      },
    ],
  );
  assert.deepEqual(parseReference("@V1", {
    artifactKind: "plan",
    artifactId: "RebuildWorkflow",
  }), {
    target: "@V1",
    artifactKind: "plan",
    artifactId: "RebuildWorkflow",
    objectId: "V1",
  });
  assert.deepEqual(parseReference("@plan.RebuildWorkflow.V1"), {
    target: "@plan.RebuildWorkflow.V1",
    artifactKind: "plan",
    artifactId: "RebuildWorkflow",
    objectId: "V1",
  });
});

test("shared-prefix reference groups expand to ordered qualified references", () => {
  assert.deepEqual(parseReferenceArray("@plan.RebuildWorkflow.{D1,C1}"), [
    {
      target: "@plan.RebuildWorkflow.D1",
      artifactKind: "plan",
      artifactId: "RebuildWorkflow",
      objectId: "D1",
    },
    {
      target: "@plan.RebuildWorkflow.C1",
      artifactKind: "plan",
      artifactId: "RebuildWorkflow",
      objectId: "C1",
    },
  ]);
});

test("shared-prefix groups work inside arrays and preserve their order among other targets", () => {
  assert.deepEqual(
    parseReferenceArray(
      "[@plan.RebuildWorkflow.{D1, C1}, @task.Other.T3]",
    )?.map(({ target }) => target),
    ["@plan.RebuildWorkflow.D1", "@plan.RebuildWorkflow.C1", "@task.Other.T3"],
  );
  assert.deepEqual(
    parseReferenceArrayPrefix("@spec.Example.{R1,R2}, additional evidence", {
      artifactKind: "spec",
      artifactId: "Example",
    }),
    {
      references: [
        {
          target: "@spec.Example.R1",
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
      suffix: "additional evidence",
    },
  );
});

test("malformed and partial shared-prefix groups are rejected", () => {
  for (const value of [
    "@plan.RebuildWorkflow.{D1,}",
    "@plan.RebuildWorkflow.{,D1}",
    "@plan.RebuildWorkflow.{D1,C1",
    "@plan.RebuildWorkflow.{D1,{C1}}",
    "[@plan.RebuildWorkflow.{D1,C1},]",
    "@RebuildWorkflow.{D1,C1}",
  ]) {
    assert.equal(parseReferenceArray(value), undefined, value);
  }
});

test("groups preserve duplicate members, authored order, and case-sensitive IDs", () => {
  assert.deepEqual(
    parseReferenceArray("@plan.RebuildWorkflow.{C1,D1,C1}")?.map(
      ({ target }) => target,
    ),
    [
      "@plan.RebuildWorkflow.C1",
      "@plan.RebuildWorkflow.D1",
      "@plan.RebuildWorkflow.C1",
    ],
  );
  assert.deepEqual(
    parseReferenceArray("@task.Example.{T1A,T1a}")?.map(({ target }) => target),
    ["@task.Example.T1A", "@task.Example.T1a"],
  );
  assert.equal(parseReferenceArray("@PLAN.RebuildWorkflow.{D1,C1}"), undefined);
  assert.equal(
    containsUnqualifiedStableId("reference @spec.Example.{R1,R2} only"),
    false,
  );
  assert.equal(
    containsUnqualifiedStableId(
      "reference @spec.Example.{R1,R2} and unqualified T3",
    ),
    true,
  );
});
