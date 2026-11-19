import assert from "node:assert/strict";
import test from "node:test";

import { analyzeWorkflowDocumentArtifact } from "../workflow-codec-analysis.js";
import {
  proposePhaseTitleEdit,
  proposeTaskEdit,
} from "../workflow-edit-proposals.js";

const phasePath = "wiki/tasks/Build/P1.task";

function analyze(source: string) {
  return analyzeWorkflowDocumentArtifact(phasePath, source);
}

test("phase title proposal edits only the title source span", () => {
  const source =
    "phase P1\r\ntitle Original\r\n\r\ntasks\r\n" +
    "    T1\r\n        title Keep task\r\n        status open\r\n        priority low\r\n";
  const proposal = proposePhaseTitleEdit(analyze(source), "P1", "Updated");

  assert.equal(proposal.ok, true);
  if (!proposal.ok) return;
  assert.equal(
    proposal.content,
    source.replace("title Original", "title Updated"),
  );
  assert.equal(proposal.expected, source);
  assert.deepEqual(proposal.edits, [
    {
      start: source.indexOf("Original"),
      end: source.indexOf("Original") + "Original".length,
      replacement: "Updated",
    },
  ]);
});

test("task edit updates requested fields and preserves references, comments, IDs, and siblings", () => {
  const source =
    "phase P1\ntitle Delivery\n\ntasks\n" +
    "    T1\n" +
    "        title    Old title\n" +
    "        status   open\n" +
    "        priority low\n" +
    "        parent [@T2]\n" +
    "        blocked_by [@task.Other.T9]\n" +
    "        derives_from [@plan.Roadmap.D1]\n" +
    "        satisfies [@plan.Roadmap.O1]\n" +
    "        assignee old-owner\n" +
    "        labels [keep, old]\n" +
    "        defer_until 2026-09-30\n" +
    "        description\n" +
    "            Old description.\n" +
    "        acceptance\n" +
    "            Old acceptance.\n" +
    "        comment 2026-09-26T12:00:00Z\n" +
    "            Existing comment.\n" +
    "    T2\n" +
    "        title    Sibling stays byte-for-byte\n" +
    "        status   open\n" +
    "        priority medium\n";
  const sibling = source.slice(source.indexOf("    T2\n"));
  const proposal = proposeTaskEdit(analyze(source), "T1", {
    title: "New title",
    status: "tombstone",
    priority: "max",
    assignee: "new-owner",
    labels: ["keep", "urgent"],
    deferUntil: "2026-10-01",
    description: "First line.\n\nSecond line.",
    acceptance: "The new behavior works.",
    comment: {
      timestamp: "2026-09-28T08:30:00+05:30",
      text: "New dated note.\nSecond comment line.",
    },
    deletedAt: "2026-09-28T03:00:00Z",
    deletionReason: "Retired after replacement.\nKeep for references.",
    cleanupWhenUnreferenced: true,
  });

  assert.equal(proposal.ok, true);
  if (!proposal.ok) return;
  assert.equal(
    proposal.content.slice(proposal.content.indexOf("    T2\n")),
    sibling,
  );
  const updated = analyze(proposal.content);
  assert.deepEqual(updated.diagnostics, []);
  assert.equal(updated.artifactKind, "phase-tasks");
  if (!("tasks" in updated.model)) return;
  const task = updated.model.tasks[0]!;
  assert.equal(task.id, "T1");
  assert.equal(task.title, "New title");
  assert.equal(task.status, "tombstone");
  assert.equal(task.priority, "max");
  assert.equal(task.assignee, "new-owner");
  assert.deepEqual(task.labels, ["keep", "urgent"]);
  assert.equal(task.deferUntil, "2026-10-01");
  assert.equal(task.description, "First line.\n\nSecond line.");
  assert.equal(task.acceptance, "The new behavior works.");
  assert.deepEqual(
    task.comments.map(({ timestamp, text }) => ({ timestamp, text })),
    [
      { timestamp: "2026-09-26T12:00:00Z", text: "Existing comment." },
      {
        timestamp: "2026-09-28T08:30:00+05:30",
        text: "New dated note. Second comment line.",
      },
    ],
  );
  assert.equal(task.deletedAt, "2026-09-28T03:00:00Z");
  assert.equal(
    task.deletionReason,
    "Retired after replacement. Keep for references.",
  );
  assert.equal(task.cleanupWhenUnreferenced, true);
  assert.deepEqual(
    task.parent.map(({ taskId }) => taskId),
    ["T2"],
  );
  assert.deepEqual(
    task.blockedBy.map(({ taskId }) => taskId),
    ["T9"],
  );
  assert.deepEqual(
    task.derivesFrom.map(({ objectId }) => objectId),
    ["D1"],
  );
  assert.deepEqual(
    task.satisfies.map(({ objectId }) => objectId),
    ["O1"],
  );
});

test("task edit can clear optional fields without dropping sibling data", () => {
  const source =
    "phase P1\ntitle Delivery\n\ntasks\n" +
    "    T1\n" +
    "        title old\n" +
    "        status open\n" +
    "        priority low\n" +
    "        assignee owner\n" +
    "        defer_until 2026-09-30\n" +
    "        acceptance\n" +
    "            Remove this block.\n" +
    "    T2\n" +
    "        title sibling\n" +
    "        status open\n" +
    "        priority low\n";
  const sibling = source.slice(source.indexOf("    T2\n"));
  const proposal = proposeTaskEdit(analyze(source), "T1", {
    assignee: null,
    deferUntil: null,
    acceptance: null,
    labels: [],
  });

  assert.equal(proposal.ok, true);
  if (!proposal.ok) return;
  assert.equal(
    proposal.content.slice(proposal.content.indexOf("    T2\n")),
    sibling,
  );
  const updated = analyze(proposal.content);
  assert.deepEqual(updated.diagnostics, []);
  assert.equal(updated.artifactKind, "phase-tasks");
  if (!("tasks" in updated.model)) return;
  const task = updated.model.tasks[0]!;
  assert.equal(task.assignee, undefined);
  assert.equal(task.deferUntil, undefined);
  assert.equal(task.acceptance, undefined);
  assert.deepEqual(task.labels, []);
});

test("invalid source, missing target, and invalid resulting tombstone refuse without writes", () => {
  const source =
    "phase P1\ntitle Delivery\n\ntasks\n" +
    "    T1\n        title old\n        status open\n        priority low\n";
  const missing = proposeTaskEdit(analyze(source), "T9", { title: "No task" });
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.edits, []);

  const tombstone = proposeTaskEdit(analyze(source), "T1", {
    status: "tombstone",
  });
  assert.equal(tombstone.ok, false);
  assert.deepEqual(tombstone.edits, []);
  assert.equal("content" in tombstone, false);

  const invalid = proposeTaskEdit(
    analyze(source.replace("priority low", "priority P1")),
    "T1",
    { title: "Must not be applied" },
  );
  assert.equal(invalid.ok, false);
  assert.deepEqual(invalid.edits, []);
  assert.equal("content" in invalid, false);
});

for (const width of [2, 4]) {
  for (const existingAcceptance of [false, true]) {
    test(`two-file recovery preserves comments and siblings at ${width}-space indentation with acceptance ${existingAcceptance ? "present" : "absent"}`, () => {
      const indent = " ".repeat(width);
      const sibling =
        `${indent}T2\n` +
        `${indent.repeat(2)}title Sibling stays byte-for-byte\n` +
        `${indent.repeat(2)}status open\n` +
        `${indent.repeat(2)}priority low\n`;
      const source =
        "phase P1\ntitle Recovery\ntasks\n" +
        `${indent}T1\n` +
        `${indent.repeat(2)}title Recover text\n` +
        `${indent.repeat(2)}status open\n` +
        `${indent.repeat(2)}priority low\n` +
        `${indent.repeat(2)}description\n` +
        `${indent.repeat(3)}stdin description line\n` +
        `${indent.repeat(3)}stdin acceptance line\n` +
        (existingAcceptance ? `${indent.repeat(2)}acceptance\n` : "") +
        `${indent.repeat(2)}comment 2026-10-01T09:17:00+05:30\n` +
        `${indent.repeat(3)}Second comment: retry data verified.\n` +
        sibling;
      const description =
        "Recovered description via two named files.\nSecond line.";
      const acceptance = "Recovered acceptance via two named files.";
      const analysis = analyze(source);
      assert.deepEqual(analysis.diagnostics, []);
      const proposal = proposeTaskEdit(analysis, "T1", {
        description,
        acceptance,
      });
      assert.equal(proposal.ok, true);
      if (!proposal.ok) return;
      assert.equal(
        proposal.model.tasks[0]!.description,
        "Recovered description via two named files. Second line.",
      );
      assert.equal(proposal.model.tasks[0]!.acceptance, acceptance);
      assert.deepEqual(proposal.model.tasks[0]!.comments, [
        {
          timestamp: "2026-10-01T09:17:00+05:30",
          text: "Second comment: retry data verified.",
          line: proposal.model.tasks[0]!.comments[0]!.line,
        },
      ]);
      assert.equal(
        proposal.content.slice(proposal.content.indexOf(`${indent}T2\n`)),
        sibling,
      );
      assert.ok(proposal.content.includes(`${indent.repeat(2)}acceptance\n`));
    });
  }
}

test("appending a comment uses two-space field indentation after a text block", () => {
  const source =
    "phase P1\ntitle Delivery\ntasks\n" +
    "  T1\n    title Recover\n    status open\n    priority low\n" +
    "    description\n      Existing description.\n";
  const proposal = proposeTaskEdit(analyze(source), "T1", {
    comment: {
      timestamp: "2026-10-01T09:17:00+05:30",
      text: "Recovery checked.",
    },
  });
  assert.equal(proposal.ok, true);
  if (!proposal.ok) return;
  assert.equal(proposal.model.tasks[0]!.description, "Existing description.");
  assert.equal(proposal.model.tasks[0]!.comments[0]!.text, "Recovery checked.");
  assert.ok(
    proposal.content.includes("\n    comment 2026-10-01T09:17:00+05:30\n"),
  );
});

test("task edit rewrites relationship and label lists written over several lines", () => {
  const source =
    "phase P1\ntitle Delivery\n\ntasks\n" +
    "    T1\n" +
    "        title Wrapped\n" +
    "        status open\n" +
    "        priority low\n" +
    "        parent       [\n" +
    "                     @T2\n" +
    "                     ]\n" +
    "        blocked_by   [\n" +
    "                     @task.Other.T9,\n" +
    "                     @task.Other.T8\n" +
    "                     ]\n" +
    "        derives_from [\n" +
    "                     @plan.Roadmap.D1,\n" +
    "                     @plan.Roadmap.D2\n" +
    "                     ]\n" +
    "        satisfies    [\n" +
    "                     @plan.Roadmap.O1,\n" +
    "                     @plan.Roadmap.O2\n" +
    "                     ]\n" +
    "        labels       [\n" +
    "                     keep,\n" +
    "                     old\n" +
    "                     ]\n" +
    "    T2\n" +
    "        title Sibling\n" +
    "        status open\n" +
    "        priority medium\n";
  const sibling = source.slice(source.indexOf("    T2\n"));
  const proposal = proposeTaskEdit(analyze(source), "T1", {
    parent: ["@T2"],
    blockedBy: ["@task.Other.T9"],
    derivesFrom: ["@plan.Roadmap.D3"],
    satisfies: ["@plan.Roadmap.O1", "@plan.Roadmap.O3"],
    labels: ["keep", "new"],
  });

  assert.equal(proposal.ok, true, JSON.stringify(proposal));
  if (!proposal.ok) return;
  assert.equal(
    proposal.content.slice(proposal.content.indexOf("    T2\n")),
    sibling,
  );
  const updated = analyze(proposal.content);
  assert.deepEqual(updated.diagnostics, []);
  if (!("tasks" in updated.model)) return;
  const task = updated.model.tasks[0]!;
  assert.deepEqual(
    task.blockedBy.map(({ value }) => value),
    ["@task.Other.T9"],
  );
  assert.deepEqual(
    task.derivesFrom.map(({ objectId }) => objectId),
    ["D3"],
  );
  assert.deepEqual(
    task.satisfies.map(({ objectId }) => objectId),
    ["O1", "O3"],
  );
  assert.deepEqual(task.labels, ["keep", "new"]);
});
