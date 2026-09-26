import test from "node:test";

import { runFuzzCase } from "../fuzz.js";

test("schema diagnostics fuzz nested Plan, Epic, phase, task, and comment projections", async () => {
  for (let caseIndex = 0; caseIndex < 6; caseIndex += 1) {
    await runFuzzCase(24_301, "schema-diagnostics", caseIndex);
  }
});

test("repository lock fuzzes aliases, contention, operation failure, and cancellation", async () => {
  for (let caseIndex = 0; caseIndex < 4; caseIndex += 1) {
    await runFuzzCase(24_301, "repository-lock", caseIndex);
  }
});
