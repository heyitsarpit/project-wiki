import assert from "node:assert/strict";
import test from "node:test";

import { cli, errorCode, json, repo, type Json } from "./wiki-records-fixture.js";

// T26: `wk show <filePath>@<timestamp>`, the address `status --decisions` prints for a note or comment.

const files = {
  "wiki/tasks/Road/Road.log": [
    "log Road",
    "",
    "note 2026-11-09T04:02:00Z",
    "    [decided: agent builder 2026-11-09] Beta log.",
    "    Why: w2.",
    "    Reverse: r2.",
    "",
  ].join("\n"),
  "wiki/tasks/Road/P1.task": [
    "phase P1",
    "title One",
    "tasks",
    "    T1",
    "        title    Build it",
    "        status   open",
    "        priority high",
    "        comment 2026-11-09T05:00:00Z",
    "            [decided: agent builder 2026-11-09] Gamma task.",
    "            Why: w3.",
    "            Reverse: r3.",
    "",
  ].join("\n"),
  "wiki/tasks/Road/epic.task": [
    "epic         Road",
    "title        Road",
    "status       active",
    "note 2026-11-09T03:15:00Z",
    "    Decision (agent, 2026-11-09): Delta lead-in.",
    "    Why: w4.",
    "    Reverse: r4.",
    "",
  ].join("\n"),
};

test("T26 show FILE@TIMESTAMP prints the tag, text and file:line of a decision's note or comment", async (t) => {
  const root = await repo(t, files);
  const listed = json(await cli(["status", "--decisions", "--by", "all", "--json", "--root", root]));
  const addresses = (listed["decisions"] as Json[]).map((entry) => entry["address"] as string);
  assert.ok(addresses.includes("wiki/tasks/Road/Road.log@2026-11-09T04:02:00Z"), addresses.join("\n"));

  const log = await cli(["show", "wiki/tasks/Road/Road.log@2026-11-09T04:02:00Z", "--root", root]);
  assert.equal(log.status, 0, log.stdout + log.stderr);
  assert.ok(log.stdout.includes("wiki/tasks/Road/Road.log:4"), log.stdout);
  assert.ok(log.stdout.includes("[decided: agent builder 2026-11-09]"), log.stdout);
  assert.ok(log.stdout.includes("Beta log."), log.stdout);

  const comment = await cli(["show", "wiki/tasks/Road/P1.task@2026-11-09T05:00:00Z", "--root", root]);
  assert.equal(comment.status, 0, comment.stdout + comment.stderr);
  assert.ok(comment.stdout.includes("wiki/tasks/Road/P1.task:9"), comment.stdout);
  assert.ok(comment.stdout.includes("[decided: agent builder 2026-11-09]"), comment.stdout);
  assert.ok(comment.stdout.includes("Gamma task."), comment.stdout);

  const leadIn = await cli(["show", "wiki/tasks/Road/epic.task@2026-11-09T03:15:00Z", "--root", root]);
  assert.equal(leadIn.status, 0, leadIn.stdout + leadIn.stderr);
  assert.ok(leadIn.stdout.includes("wiki/tasks/Road/epic.task:5"), leadIn.stdout);
  assert.ok(leadIn.stdout.includes("Delta lead-in."), leadIn.stdout);

  const asJson = json(
    await cli(["show", "wiki/tasks/Road/Road.log@2026-11-09T04:02:00Z", "--json", "--root", root]),
  );
  const found = asJson["item"] as Json;
  assert.equal(found["address"], "wiki/tasks/Road/Road.log@2026-11-09T04:02:00Z");
  assert.equal(found["verb"], "decided");
  assert.equal(found["filePath"], "wiki/tasks/Road/Road.log");
  assert.equal(found["line"], 4);
});

test("T26 an address that names no note or comment exits 1 with QUERY_NOT_FOUND", async (t) => {
  const root = await repo(t, files);
  for (const address of [
    "wiki/tasks/Road/Road.log@2030-01-01T00:00:00Z",
    "wiki/tasks/Road/Missing.log@2026-11-09T04:02:00Z",
  ]) {
    const result = await cli(["show", address, "--json", "--root", root]);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.equal(errorCode(result), "QUERY_NOT_FOUND", result.stdout);
  }
});
