import assert from "node:assert/strict";
import test from "node:test";
import { parsePhaseTasks } from "../workflow-artifacts.js";

function task(field: string, value: string) {
  return parsePhaseTasks(
    [
      "phase P1",
      "title Implementation",
      "tasks",
      "    T1",
      "        title Implement",
      "        status open",
      "        priority medium",
      `        ${field} ${value}`,
      "",
    ].join("\n"),
    "workflow/tasks/Example/P1.task",
  );
}

test("valid grouped references in satisfies explain the field restriction", () => {
  const value = "[@plan.Artifacts.{D1,C1,C2,V2},@plan.Hosts.{D1,C1,C2,V2}]";
  const diagnostics = task("satisfies", value).diagnostics;
  assert.equal(diagnostics.length, 8);
  for (const diagnostic of diagnostics) {
    assert.equal(diagnostic.code, "INVALID_PLAN_REFERENCE");
    assert.match(diagnostic.message, /satisfies accepts only Plan Outcomes/);
    assert.match(diagnostic.message, /derives_from/);
  }
  assert.match(diagnostics[0]!.message, /@plan.Artifacts.D1/);
  assert.match(diagnostics[7]!.message, /@plan.Hosts.V2/);
});

test("malformed Plan references explain accepted address syntax", () => {
  const diagnostics = task("derives_from", "[@plan.Hosts.Z1]").diagnostics;
  assert.equal(diagnostics.length, 1);
  assert.match(diagnostics[0]!.message, /@plan\.<PlanID>/);
  assert.match(diagnostics[0]!.message, /Verification/);
});

test("grouped provenance and grouped Outcomes remain valid", () => {
  assert.deepEqual(
    task(
      "derives_from",
      "[@plan.Artifacts.{D1,C1,C2,V2},@plan.Hosts.{D1,C1,C2,V2}]",
    ).diagnostics,
    [],
  );
  assert.deepEqual(
    task("satisfies", "[@plan.Artifacts.{O1,O2},@plan.Hosts.O1]").diagnostics,
    [],
  );
});
