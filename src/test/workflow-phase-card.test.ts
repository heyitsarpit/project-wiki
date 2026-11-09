import assert from "node:assert/strict";
import test from "node:test";

import { formatPhaseTasks, parsePhaseTasks } from "../workflow-artifacts.js";
import { analyzeWorkflowDocumentArtifact } from "../workflow-codec-analysis.js";
import { proposePhaseEdit } from "../workflow-edit-proposals.js";

const path = "workflow/tasks/V3/P1.task";

const phase = [
  "phase P1",
  "title Core model",
  "description",
  "    Class: build. Gates: suite and lock.",
  "    Budget: 2 builder rounds.",
  "comment 2026-11-09T03:15:00Z",
  "    Opened after the harness pass.",
  "comment 2026-11-09T04:00:00Z",
  "    Second comment.",
  "tasks",
  "    T1",
  "        title    Define the model",
  "        status   open",
  "        priority high",
  "",
].join("\n");

const codes = (source: string) =>
  parsePhaseTasks(source, path).diagnostics.map(({ code }) => code);

test("a phase carries its description and comments", () => {
  const result = parsePhaseTasks(phase, path);

  assert.deepEqual(result.diagnostics, []);
  assert.equal(
    result.model.description,
    "Class: build. Gates: suite and lock.\nBudget: 2 builder rounds.",
  );
  assert.deepEqual(result.model.comments, [
    {
      timestamp: "2026-11-09T03:15:00Z",
      text: "Opened after the harness pass.",
      line: 6,
    },
    { timestamp: "2026-11-09T04:00:00Z", text: "Second comment.", line: 8 },
  ]);
  assert.equal(result.model.tasks.length, 1);
});

test("a phase without a card keeps its existing model shape", () => {
  const result = parsePhaseTasks(
    "phase P1\ntitle Core\ntasks\n    T1\n        title A\n        status open\n        priority high\n",
    path,
  );

  assert.deepEqual(result.diagnostics, []);
  assert.equal("description" in result.model, false);
  assert.equal("comments" in result.model, false);
});

test("a phase card formats in place and idempotently", () => {
  const long = `${"The phase card wraps like any other prose block. ".repeat(3).trimEnd()}`;
  const source = phase.replace("    Budget: 2 builder rounds.", `    ${long}`);

  const formatted = formatPhaseTasks(source, path);

  assert.ok(formatted.split("\n").every((line) => line.length <= 100));
  assert.equal(formatPhaseTasks(formatted, path), formatted);
  assert.equal(
    parsePhaseTasks(formatted, path).model.description,
    parsePhaseTasks(source, path).model.description,
  );
});

test("check rejects phase fields out of order and bad comment timestamps", () => {
  assert.deepEqual(
    codes(
      phase
        .replace(
          "description\n    Class: build. Gates: suite and lock.\n    Budget: 2 builder rounds.\n",
          "",
        )
        .replace("tasks\n", "description\n    Late.\ntasks\n"),
    ),
    ["PHASE_FIELD_ORDER"],
  );
  assert.deepEqual(
    codes(phase.replace("comment 2026-11-09T04:00:00Z", "comment yesterday")),
    ["PHASE_COMMENT_TIMESTAMP"],
  );
  assert.deepEqual(
    codes(
      phase.replace(
        "comment 2026-11-09T03:15:00Z",
        "description\n    Again.\ncomment 2026-11-09T03:15:00Z",
      ),
    ),
    ["DUPLICATE_PHASE_FIELD"],
  );
});

test("phase comments are append-only, need a body, and need a real timestamp", () => {
  assert.deepEqual(
    codes(
      phase.replace(
        "comment 2026-11-09T04:00:00Z",
        "comment 2026-11-08T04:00:00Z",
      ),
    ),
    ["PHASE_COMMENT_ORDER"],
  );
  assert.deepEqual(codes(phase.replace("    Second comment.\n", "")), [
    "PHASE_COMMENT_EMPTY",
  ]);
  for (const impossible of ["2026-02-30T00:00:00Z", "2026-11-09T24:00:00Z"])
    assert.deepEqual(
      codes(phase.replace("2026-11-09T04:00:00Z", impossible)),
      ["PHASE_COMMENT_TIMESTAMP"],
      impossible,
    );
});

test("a phase edit adds a card after the title and appends a comment before tasks", () => {
  const source =
    "phase P1\ntitle Core\ntasks\n    T1\n        title    A\n        status   open\n        priority high\n";

  const proposal = proposePhaseEdit(
    analyzeWorkflowDocumentArtifact(path, source),
    "P1",
    {
      description: "Class: build.",
      comment: { timestamp: "2026-11-09T05:00:00Z", text: "Opened." },
    },
  );

  assert.equal(proposal.ok, true);
  assert.equal(
    proposal.ok ? proposal.content : undefined,
    "phase P1\ntitle Core\ndescription\n    Class: build.\ncomment 2026-11-09T05:00:00Z\n    Opened.\ntasks\n    T1\n        title    A\n        status   open\n        priority high\n",
  );
});
