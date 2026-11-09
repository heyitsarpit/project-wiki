import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { cli, repository } from "./helpers/cli-drive.js";

const epicFile = [
  "epic         V3",
  "title        Flow",
  "status       active",
  "",
].join("\n");

const phaseFile = [
  "phase P1",
  "title First",
  "tasks",
  "    T1",
  "        title        First task",
  "        status       open",
  "        priority     high",
  "    T2",
  "        title        Second task",
  "        status       draft",
  "        priority     low",
  "",
].join("\n");

function phaseRepository(t: test.TestContext, epic = epicFile) {
  return repository(t, {
    "workflow/tasks/V3/epic.task": epic,
    "workflow/tasks/V3/P1.task": phaseFile,
  });
}

const read = (root: string, path: string) => readFile(join(root, path), "utf8");

for (const [name, args] of [
  ["repeated", ["--set", "labels=alpha", "--set", "labels=beta"]],
  ["bracketed", ["--set", "labels=[alpha, beta]"]],
  ["comma-separated", ["--set", "labels=alpha,beta"]],
] as const) {
  test(`edit accepts a ${name} list`, async (t) => {
    const root = await phaseRepository(t);
    const result = await cli(["edit", "@task.V3.T1", ...args, "--root", root]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(
      await read(root, "workflow/tasks/V3/P1.task"),
      /labels\s+\[alpha, beta\]/,
    );
  });

  test(`create task accepts a ${name} list`, async (t) => {
    const root = await phaseRepository(t);
    const result = await cli([
      "create",
      "task",
      "--epic",
      "V3",
      "--phase",
      "P1",
      "--set",
      "title=Third",
      "--set",
      "status=open",
      "--set",
      "priority=low",
      ...args,
      "--root",
      root,
    ]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(
      await read(root, "workflow/tasks/V3/P1.task"),
      /labels\s+\[alpha, beta\]/,
    );
  });
}

test("a malformed list is one clear usage error", async (t) => {
  const root = await phaseRepository(t);
  const result = await cli([
    "edit",
    "@task.V3.T1",
    "--set",
    "labels=alpha beta",
    "--root",
    root,
  ]);
  assert.equal(result.status, 2);
  assert.match(
    result.stderr,
    /^--set labels=alpha beta: labels is a list; write --set labels=a --set labels=b, labels=\[a, b\] or labels=a,b/,
  );
});

test("create epic accepts a bracketed blocked_by list", async (t) => {
  const root = await phaseRepository(t);
  const result = await cli([
    "create",
    "epic",
    "--id",
    "Next",
    "--set",
    "title=Next",
    "--set",
    "status=draft",
    "--set",
    "blocked_by=[@task.V3.T1, @task.V3.T2]",
    "--root",
    root,
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    await read(root, "workflow/tasks/Next/epic.task"),
    /blocked_by\s+\[@task\.V3\.T1, @task\.V3\.T2\]/,
  );
});

test("edit appends an Epic note from --text stamped with --now", async (t) => {
  const root = await phaseRepository(t);
  const before = Date.now();
  const result = await cli([
    "edit",
    "@epic.V3",
    "--now",
    "--text",
    "note=Paused for @task.V3.T1.",
    "--root",
    root,
  ]);
  assert.equal(result.status, 0, result.stderr);
  const source = await read(root, "workflow/tasks/V3/epic.task");
  const stamp =
    /note (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)\n {4}Paused for @task\.V3\.T1\.\n/.exec(
      source,
    );
  assert.ok(stamp, source);
  assert.ok(Date.parse(stamp[1]!) >= Math.floor(before / 1000) * 1000);
});

test("edit appends a Task comment and sets a description from --text", async (t) => {
  const root = await phaseRepository(t);
  const result = await cli([
    "edit",
    "@task.V3.T1",
    "--set",
    "comment=2026-11-09T05:00:00Z",
    "--text",
    "comment=Started.",
    "--text",
    "description=Line one.\nLine two.",
    "--root",
    root,
  ]);
  assert.equal(result.status, 0, result.stderr);
  const source = await read(root, "workflow/tasks/V3/P1.task");
  assert.match(source, /description\n {12}Line one\.\n {12}Line two\./);
  assert.match(source, /comment\s+2026-11-09T05:00:00Z\n {12}Started\./);
});

for (const [args, message] of [
  [["--now"], /--now needs the note's text/],
  [
    ["--now", "--set", "note=2026-11-09T05:00:00Z", "--text", "note=x"],
    /--now and --set note=TIMESTAMP both give/,
  ],
  [
    ["--text", "note=x"],
    /note requires a time \(--now or --set note=TIMESTAMP\)/,
  ],
  [
    ["--text", "description=x", "--set", "description=y"],
    /description cannot be provided with both --set and --file or --text/,
  ],
] as const) {
  test(`edit refuses ${args.join(" ")}`, async (t) => {
    const root = await phaseRepository(t);
    const result = await cli(["edit", "@epic.V3", ...args, "--root", root]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, message);
  });
}

test("a refused edit names the flag at fault and no line the file lacks", async (t) => {
  const root = await phaseRepository(t);
  const note = await cli([
    "edit",
    "@epic.V3",
    "--set",
    "note=2026-11-09T05:00:00Z",
    "--text",
    "note=See @task.V3.T99.",
    "--root",
    root,
  ]);
  assert.equal(note.status, 1);
  assert.equal(
    note.stdout,
    "Workflow edit was refused.\n" +
      "workflow/tasks/V3/epic.task (--text note): UNRESOLVED_PROSE_REFERENCE: Prose reference @task.V3.T99 does not resolve.\n",
  );
  const relation = await cli([
    "edit",
    "@epic.V3",
    "--set",
    "title=Flow",
    "--set",
    "blocked_by=@epic.Nope",
    "--root",
    root,
  ]);
  assert.equal(relation.status, 1);
  assert.match(
    relation.stdout,
    /\(--set blocked_by\): EDIT_RELATIONSHIP_VALUE/,
  );
});

test("a refused link prints its diagnostic once", async (t) => {
  const root = await phaseRepository(t);
  const result = await cli([
    "link",
    "@task.V3.T1",
    "@task.V3.T99",
    "--type",
    "blocked-by",
    "--root",
    root,
  ]);
  assert.equal(result.status, 1);
  const output = result.stdout + result.stderr;
  assert.equal(output.split("does not resolve").length - 1, 1, output);
  assert.doesNotMatch(output, /^\d+: /m);
});
