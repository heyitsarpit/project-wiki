import assert from "node:assert/strict";
import test from "node:test";

import { formatEpicTask, parseEpicTask } from "../workflow-artifacts.js";
import { proposeEpicEdit } from "../workflow-plan-epic-edit.js";

const path = "workflow/tasks/V3/epic.task";

const loopEpic = [
  "epic         V3",
  "title        Flow State v3 production",
  "status       active",
  "description",
  "    Goal, stages and authority.",
  "skill        to-loop@9b1dd09",
  "run",
  "    1. Read this file, then `workflow show @epic.V3 --tree`.",
  "    2. Re-create the review cron if it is missing.",
  "instructions",
  "    Leads own 4 sidecars at effort high (the user, 2026-11-08).",
  "cadence",
  "    Review every 60 minutes: cron `7 * * * *`, silent when idle.",
  "stops",
  "    Weekly usage 95%. A large public API change.",
  "note 2026-11-09T03:15:00Z",
  "    The user: keep going. Phase 2 runs without a stop.",
  "",
  "note 2026-11-09T04:02:00Z",
  "    Call for the user's read: the reset narrows Q1.",
  "",
].join("\n");

const codes = (source: string) =>
  parseEpicTask(source, path).diagnostics.map(({ code }) => code);

test("an Epic carries its loop fields and notes in the model", () => {
  const result = parseEpicTask(loopEpic, path);

  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.model.skill, "to-loop@9b1dd09");
  assert.equal(
    result.model.run,
    "1. Read this file, then `workflow show @epic.V3 --tree`.\n2. Re-create the review cron if it is missing.",
  );
  assert.equal(
    result.model.instructions,
    "Leads own 4 sidecars at effort high (the user, 2026-11-08).",
  );
  assert.equal(
    result.model.cadence,
    "Review every 60 minutes: cron `7 * * * *`, silent when idle.",
  );
  assert.equal(
    result.model.stops,
    "Weekly usage 95%. A large public API change.",
  );
  assert.deepEqual(result.model.notes, [
    {
      timestamp: "2026-11-09T03:15:00Z",
      text: "The user: keep going. Phase 2 runs without a stop.",
      line: 16,
    },
    {
      timestamp: "2026-11-09T04:02:00Z",
      text: "Call for the user's read: the reset narrows Q1.",
      line: 19,
    },
  ]);
});

test("an Epic without loop fields keeps its existing model shape", () => {
  const result = parseEpicTask("epic V3\ntitle Flow\nstatus active\n", path);

  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(Object.keys(result.model).sort(), [
    "blockedBy",
    "derivesFrom",
    "filePath",
    "id",
    "kind",
    "line",
    "status",
    "title",
  ]);
});

test("the formatter keeps the loop order and is idempotent", () => {
  const unaligned = loopEpic
    .replace("skill        to-loop", "skill to-loop")
    .replace(
      "    Weekly usage 95%. A large public API change.",
      `    ${"Weekly usage 95%. A large public API change. ".repeat(3).trimEnd()}`,
    );

  const formatted = formatEpicTask(unaligned, path);

  assert.match(formatted, /^skill {8}to-loop@9b1dd09$/m);
  assert.deepEqual(
    formatted
      .split("\n")
      .filter((line) => /^[a-z]/.test(line))
      .map((line) => line.split(/\s+/)[0]),
    [
      "epic",
      "title",
      "status",
      "description",
      "skill",
      "run",
      "instructions",
      "cadence",
      "stops",
      "note",
      "note",
    ],
  );
  assert.ok(formatted.split("\n").every((line) => line.length <= 100));
  assert.equal(formatEpicTask(formatted, path), formatted);
  assert.equal(
    parseEpicTask(formatted, path).model.stops,
    parseEpicTask(unaligned, path).model.stops,
  );
});

test("check rejects loop fields out of order", () => {
  assert.deepEqual(
    codes(
      loopEpic.replace("skill        to-loop@9b1dd09\n", "") +
        "skill to-loop@9b1dd09\n",
    ),
    ["EPIC_FIELD_ORDER"],
  );
  assert.deepEqual(
    codes(
      loopEpic
        .replace(
          "instructions\n    Leads own 4 sidecars at effort high (the user, 2026-11-08).\n",
          "",
        )
        .replace("run\n", "instructions\n    Before run.\nrun\n"),
    ),
    ["EPIC_FIELD_ORDER"],
  );
  assert.deepEqual(codes(`${loopEpic}derives_from [@plan.Road]\n`), [
    "EPIC_FIELD_ORDER",
  ]);
});

test("check rejects bad note timestamps, out-of-order notes and empty notes", () => {
  assert.deepEqual(
    codes(
      loopEpic.replace("note 2026-11-09T04:02:00Z", "note 2026-11-09 04:02"),
    ),
    ["EPIC_NOTE_TIMESTAMP"],
  );
  assert.deepEqual(
    codes(
      loopEpic.replace(
        "note 2026-11-09T04:02:00Z",
        "note 2026-11-08T04:02:00Z",
      ),
    ),
    ["EPIC_NOTE_ORDER"],
  );
  assert.deepEqual(codes(`${loopEpic}note 2026-11-10T00:00:00Z\n`), [
    "EPIC_NOTE_EMPTY",
  ]);
});

test("check rejects impossible note timestamps", () => {
  for (const impossible of [
    "2026-02-30T00:00:00Z",
    "2026-11-09T24:00:00Z",
    "2026-11-09T04:60:00Z",
    "2026-11-09T04:02:00+25:00",
  ])
    assert.deepEqual(
      codes(loopEpic.replace("2026-11-09T04:02:00Z", impossible)),
      ["EPIC_NOTE_TIMESTAMP"],
      impossible,
    );
});

test("check rejects a duplicate loop section and a malformed skill", () => {
  assert.deepEqual(
    codes(loopEpic.replace("cadence\n", "cadence\n    One.\ncadence\n")),
    ["DUPLICATE_EPIC_FIELD"],
  );
  assert.deepEqual(codes(loopEpic.replace("to-loop@9b1dd09", "to-loop")), [
    "EPIC_SKILL",
  ]);
});

test("an edit adds loop fields in their place and appends notes last", () => {
  const source = [
    "epic         V3",
    "title        Flow",
    "status       active",
    "note 2026-11-09T03:15:00Z",
    "    First note.",
    "",
  ].join("\n");

  const proposal = proposeEpicEdit(source, path, {
    description: "Goal.",
    skill: "to-loop@9b1dd09",
    stops: "Weekly usage 95%.",
    run: "1. Read this file.",
    note: { timestamp: "2026-11-09T04:00:00Z", text: "Second note." },
  });

  assert.deepEqual(proposal.diagnostics, []);
  assert.equal(
    proposal.changes[0]?.content,
    [
      "epic         V3",
      "title        Flow",
      "status       active",
      "description",
      "    Goal.",
      "skill to-loop@9b1dd09",
      "run",
      "    1. Read this file.",
      "stops",
      "    Weekly usage 95%.",
      "note 2026-11-09T03:15:00Z",
      "    First note.",
      "note 2026-11-09T04:00:00Z",
      "    Second note.",
      "",
    ].join("\n"),
  );
});
