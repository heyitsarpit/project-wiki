import assert from "node:assert/strict";
import test from "node:test";

import { parseDocument } from "../document.js";
import { analyzeSpecArtifact, analyzeSpecDocument } from "../formatter.js";
import { proposeSpecMetadataEdit } from "../spec-edit.js";
import { analyzeWorkflowDocumentArtifact } from "../workflow-codec-analysis.js";

const markdown =
  "# Intro\r\n" +
  "Keep this path: docs/specs/EditSpec.md\r\n" +
  "```spec\r\n" +
  "spec EditSpec\r\n" +
  "status proposed\r\n" +
  "basis inferred from existing behavior\r\n" +
  "location packages/@task.Roadmap.T1A/src/actor.ts\r\n" +
  "derives_from [@plan.Roadmap.D1, @task.Roadmap.T1A]\r\n" +
  "requirements\r\n" +
  "    R1  Stable authored requirement\r\n" +
  "        source packages/runtime/src/actor.ts\r\n" +
  "        must preserve this declaration and its authored text\r\n" +
  "coverage\r\n" +
  "    @R1\r\n" +
  "        enforced_by inspectMetadata\r\n" +
  "        proven_by [@T1]\r\n" +
  "tests\r\n" +
  "    T1  Stable authored test\r\n" +
  "```\r\n" +
  "Keep this trailing path: docs/specs/EditSpec.md\r\n";

test("Spec metadata edits preserve Markdown envelope, declarations, and path values", () => {
  const analysis = analyzeSpecDocument(parseDocument(markdown, "markdown"));
  assert.deepEqual(analysis.diagnostics, []);

  const proposal = proposeSpecMetadataEdit(analysis, {
    status: "accepted",
    basis: "confirmed by integration review",
    location: "packages/runtime/src/actor-owner.ts",
    realizedBy: "packages/runtime/src/actor-owner.ts",
    provides: "packages/runtime/src/actor-owner.ts#makeLease",
  });

  assert.equal(proposal.kind, "proposed");
  if (proposal.kind !== "proposed") return;
  assert.equal(proposal.sourceEdits.length, 4);
  assert.equal(
    proposal.content,
    markdown
      .replace("status proposed\r\n", "status accepted\r\n")
      .replace(
        "basis inferred from existing behavior\r\n",
        "basis confirmed by integration review\r\n",
      )
      .replace(
        "location packages/@task.Roadmap.T1A/src/actor.ts\r\n",
        "location packages/runtime/src/actor-owner.ts\r\n",
      )
      .replace(
        "derives_from [@plan.Roadmap.D1, @task.Roadmap.T1A]\r\n",
        "derives_from [@plan.Roadmap.D1, @task.Roadmap.T1A]\r\n" +
          "realized_by packages/runtime/src/actor-owner.ts\r\n" +
          "provides packages/runtime/src/actor-owner.ts#makeLease\r\n",
      ),
  );
  assert.match(
    proposal.content,
    /Keep this path: docs\/specs\/EditSpec\.md\r\n/,
  );
  assert.match(
    proposal.content,
    /must preserve this declaration and its authored text\r\n/,
  );
  assert.match(
    proposal.content,
    /    T1  Stable authored test\r\n```\r\nKeep this trailing path/,
  );
  assert.match(
    proposal.content,
    /derives_from \[@plan\.Roadmap\.D1, @task\.Roadmap\.T1A\]/,
  );
  assert.match(
    proposal.content,
    /location packages\/runtime\/src\/actor-owner\.ts\r\n/,
  );
});

test("Spec edit serializes one ordered mixed plan/task derives_from array", () => {
  const source = parseDocument(markdown, "markdown").body.replace(
    "derives_from [@plan.Roadmap.D1, @task.Roadmap.T1A]",
    "derives_from [@task.Roadmap.T1A, @plan.Roadmap.D1]",
  );
  const analysis = analyzeWorkflowDocumentArtifact(
    "wiki/specs/EditSpec.spec",
    source,
  );
  assert.deepEqual(analysis.diagnostics, []);

  const proposal = proposeSpecMetadataEdit(analysis, {
    derivesFrom: [
      "@plan.Roadmap.C2",
      "@task.OtherEpic.T3B",
      "@plan.Roadmap.D1",
    ],
  });

  assert.equal(proposal.kind, "proposed");
  if (proposal.kind !== "proposed") return;
  assert.match(
    proposal.content,
    /derives_from \[@plan\.Roadmap\.C2, @task\.OtherEpic\.T3B, @plan\.Roadmap\.D1\]\r\n/,
  );
  assert.match(
    proposal.content,
    /location packages\/@task\.Roadmap\.T1A\/src\/actor\.ts\r\n/,
  );
  assert.match(
    proposal.content,
    /must preserve this declaration and its authored text\r\n/,
  );
  assert.equal(proposal.content.split("derives_from ").length - 1, 1);
});

test("invalid Spec edits are refused with no proposed source edits", () => {
  const source = markdown.replace("status proposed", "status pending");
  const analysis = analyzeSpecArtifact(source);
  assert.notDeepEqual(analysis.diagnostics, []);

  const proposal = proposeSpecMetadataEdit(analysis, {
    location: "packages/runtime/src/new-location.ts",
    derivesFrom: ["@spec.OtherSpec.R1"],
  });

  assert.equal(proposal.kind, "refused");
  assert.deepEqual(proposal.sourceEdits, []);
  assert.ok(proposal.diagnostics.length > 0);
});

test("malformed metadata values are refused with no proposed source edits", () => {
  const analysis = analyzeSpecDocument(parseDocument(markdown, "markdown"));
  assert.deepEqual(analysis.diagnostics, []);

  const proposal = proposeSpecMetadataEdit(analysis, {
    location: "src/one.ts\nspec Injected",
    derivesFrom: ["@spec.OtherSpec.R1"],
  });

  assert.equal(proposal.kind, "refused");
  assert.deepEqual(proposal.sourceEdits, []);
  assert.ok(
    proposal.diagnostics.some(({ code }) => code === "SPEC_EDIT_VALUE"),
  );
  assert.ok(
    proposal.diagnostics.some(({ code }) => code === "SPEC_EDIT_REFERENCE"),
  );
});
