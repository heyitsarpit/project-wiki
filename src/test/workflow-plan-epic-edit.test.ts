import assert from "node:assert/strict";
import test from "node:test";

import {
  analyzeEpicArtifact,
  analyzePlanArtifact,
} from "../workflow-artifacts.js";
import {
  proposeEpicEdit,
  proposeEpicEditFromAnalysis,
  proposePlanEdit,
  proposePlanEditFromAnalysis,
} from "../workflow-plan-epic-edit.js";

const planPath = "workflow/plans/Roadmap.plan";
const epicPath = "workflow/tasks/Roadmap/epic.task";

test("Plan edit replaces scalar and multiline fields without reordering objects", () => {
  const source = [
    "plan Roadmap",
    "title   Old roadmap",
    "status  draft",
    "goal",
    "    Keep the original goal body.",
    "    Keep its interior blank line.",
    "",
    "outcomes",
    "    O1  First outcome",
    "        First outcome detail.",
    "    O2  Second outcome",
    "decisions",
    "    D1  Stable decision",
    "",
  ].join("\n");

  const result = proposePlanEdit(source, planPath, {
    title: "Updated roadmap",
    status: "active",
    goal: "First revised line.\n\nSecond revised line.",
  });

  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.changes.length, 1);
  assert.equal(result.changes[0]?.path, planPath);
  assert.equal(result.changes[0]?.expected, source);
  const updated = result.changes[0]?.content;
  assert.equal(
    updated,
    [
      "plan Roadmap",
      "title   Updated roadmap",
      "status  active",
      "goal",
      "    First revised line.",
      "",
      "    Second revised line.",
      "",
      "outcomes",
      "    O1  First outcome",
      "        First outcome detail.",
      "    O2  Second outcome",
      "decisions",
      "    D1  Stable decision",
      "",
    ].join("\n"),
  );
  assert.deepEqual(
    result.model.outcomes.map(({ id }) => id),
    ["O1", "O2"],
  );
  assert.deepEqual(
    result.model.decisions.map(({ id }) => id),
    ["D1"],
  );
});

test("Plan edit adds an absent optional status without changing object order", () => {
  const source = [
    "plan Roadmap",
    "title   Roadmap",
    "goal",
    "    Keep this goal.",
    "outcomes",
    "    O2  Later",
    "    O1  Earlier",
    "",
  ].join("\n");

  const result = proposePlanEdit(source, planPath, { status: "review" });

  assert.deepEqual(result.diagnostics, []);
  assert.equal(
    result.changes[0]?.content,
    source.replace("title   Roadmap\n", "title   Roadmap\nstatus  review\n"),
  );
  assert.deepEqual(
    result.model.outcomes.map(({ id }) => id),
    ["O2", "O1"],
  );
});

test("Plan multiline source spans preserve CRLF and surrounding records", () => {
  const source =
    "plan Roadmap\r\ntitle Roadmap\r\ngoal\r\n    Old goal.\r\noutcomes\r\n    O1  Stable outcome\r\n";

  const result = proposePlanEdit(source, planPath, {
    goal: "First line.\n\nSecond line.",
  });

  assert.equal(result.accepted, true);
  assert.equal(
    result.changes[0]?.content,
    "plan Roadmap\r\ntitle Roadmap\r\ngoal\r\n    First line.\r\n\r\n    Second line.\r\noutcomes\r\n    O1  Stable outcome\r\n",
  );
});

test("Plan and Epic scalar edits preserve trailing field whitespace", () => {
  const plan = [
    "plan Roadmap",
    "title Roadmap   ",
    "status draft  ",
    "goal",
    "    Keep this goal.",
    "outcomes",
    "    O1  Stable outcome",
    "",
  ].join("\n");
  const epic = "epic Roadmap\ntitle Old epic   \nstatus active  \n";

  const planEdit = proposePlanEdit(plan, planPath, {
    title: "Updated roadmap",
    status: "active",
  });
  const epicEdit = proposeEpicEdit(epic, epicPath, {
    title: "Updated epic",
    status: "closed",
  });

  assert.equal(
    planEdit.changes[0]?.content,
    plan
      .replace("title Roadmap   ", "title Updated roadmap   ")
      .replace("status draft  ", "status active  "),
  );
  assert.equal(
    epicEdit.changes[0]?.content,
    epic
      .replace("title Old epic   ", "title Updated epic   ")
      .replace("status active  ", "status closed  "),
  );
});

test("Plan edit refuses invalid source and proposes no writes", () => {
  const source = "plan Roadmap\ntitle Roadmap\ngoal\n    Goal\nunknown bad\n";

  const result = proposePlanEdit(source, planPath, { title: "Changed" });

  assert.ok(result.diagnostics.length > 0);
  assert.deepEqual(result.changes, []);
});

test("Plan edit refuses when source field metadata is absent", () => {
  const source = "plan Roadmap\ntitle Roadmap\ngoal\n    Goal\n";
  const { sourceFields: _sourceFields, ...analysis } = analyzePlanArtifact(
    source,
    planPath,
  );

  const result = proposePlanEditFromAnalysis(
    source,
    planPath,
    { title: "Changed" },
    analysis,
  );

  assert.equal(result.accepted, false);
  assert.deepEqual(result.changes, []);
  assert.equal(result.diagnostics[0]?.code, "EDIT_SOURCE_FIELDS_MISSING");
});

test("Epic edit replaces multiline and relationship fields while preserving order", () => {
  const source = [
    "epic Roadmap",
    "title       Old epic",
    "status      active",
    "description",
    "    Old first line.",
    "",
    "    Old second line.",
    "blocked_by  [@task.Other.T9]",
    "derives_from [@plan.Roadmap.O1]",
    "",
  ].join("\n");

  const result = proposeEpicEdit(source, epicPath, {
    title: "Updated epic",
    status: "closed",
    description: "New first line.\n\nNew second line.",
    blockedBy: ["@task.Other.T2", "@task.Roadmap.T1"],
    derivesFrom: ["@plan.Roadmap.D1", "@plan.Other.C2"],
  });

  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.changes.length, 1);
  assert.equal(result.changes[0]?.path, epicPath);
  assert.equal(result.changes[0]?.expected, source);
  assert.equal(
    result.changes[0]?.content,
    [
      "epic Roadmap",
      "title       Updated epic",
      "status      closed",
      "description",
      "    New first line.",
      "",
      "    New second line.",
      "blocked_by  [@task.Other.T2, @task.Roadmap.T1]",
      "derives_from [@plan.Roadmap.D1, @plan.Other.C2]",
      "",
    ].join("\n"),
  );
  assert.deepEqual(
    result.model.blockedBy.map(({ value }) => value),
    ["@task.Other.T2", "@task.Roadmap.T1"],
  );
  assert.deepEqual(
    result.model.derivesFrom.map(({ value }) => value),
    ["@plan.Roadmap.D1", "@plan.Other.C2"],
  );
});

test("Epic edit adds optional fields and preserves empty relationship arrays", () => {
  const source = "epic Roadmap\ntitle Epic\nstatus active\n";

  const result = proposeEpicEdit(source, epicPath, {
    description: "Line one.\nLine two.",
    blockedBy: [],
    derivesFrom: ["@plan.Roadmap.O1"],
  });

  assert.deepEqual(result.diagnostics, []);
  assert.equal(
    result.changes[0]?.content,
    [
      "epic Roadmap",
      "title Epic",
      "status active",
      "description",
      "    Line one.",
      "    Line two.",
      "blocked_by []",
      "derives_from [@plan.Roadmap.O1]",
      "",
    ].join("\n"),
  );
});

test("Epic title-only edit preserves description and relationship source", () => {
  const source = [
    "epic Roadmap",
    "title Old epic",
    "status active",
    "description",
    "    Existing description.",
    "blocked_by [@task.Other.T9]",
    "derives_from [@plan.Roadmap.O1]",
    "",
  ].join("\n");

  const result = proposeEpicEdit(source, epicPath, { title: "New epic" });

  assert.equal(result.accepted, true);
  assert.equal(
    result.changes[0]?.content,
    source.replace("title Old epic", "title New epic"),
  );
});

test("Epic edit refuses invalid relationship direction with no proposed writes", () => {
  const source = "epic Roadmap\ntitle Epic\nstatus active\n";

  const result = proposeEpicEdit(source, epicPath, {
    blockedBy: ["@plan.Roadmap.O1"],
  });

  assert.ok(result.diagnostics.length > 0);
  assert.deepEqual(result.changes, []);
});

test("Epic edit refuses when source field metadata is absent", () => {
  const source = "epic Roadmap\ntitle Epic\nstatus active\n";
  const { sourceFields: _sourceFields, ...analysis } = analyzeEpicArtifact(
    source,
    epicPath,
  );

  const result = proposeEpicEditFromAnalysis(
    source,
    epicPath,
    { title: "Changed" },
    analysis,
  );

  assert.equal(result.accepted, false);
  assert.deepEqual(result.changes, []);
  assert.equal(result.diagnostics[0]?.code, "EDIT_SOURCE_FIELDS_MISSING");
});

test("unchanged Plan and Epic fields produce no writes", () => {
  const plan = "plan Roadmap\ntitle Roadmap\ngoal\n    Goal\n";
  const epic = "epic Roadmap\ntitle Epic\nstatus active\n";

  assert.deepEqual(
    proposePlanEdit(plan, planPath, { title: "Roadmap" }).changes,
    [],
  );
  assert.deepEqual(
    proposeEpicEdit(epic, epicPath, { title: "Epic" }).changes,
    [],
  );
});
