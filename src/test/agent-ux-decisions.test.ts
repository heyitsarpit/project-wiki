import assert from "node:assert/strict";
import test from "node:test";

import {
  allOutput,
  check,
  cli,
  lint,
  proposal,
  read,
  repo,
} from "./wiki-records-fixture.js";

// One home per decision: `wk log add --decision` writes a pointer, and a note that restates a decision
// whose home is a tagged Markdown item is DUPLICATE_DECISION.

const rules = "wiki/proposals/2026-11-19-rules.md";
const logPath = "wiki/tasks/Road/Road.log";

const home = proposal(
  "rules",
  "proposed 2026-11-19",
  [
    "- **Retry GET only** [decided: agent coder 2026-11-20]: a rule.",
    "  Why: a POST can charge twice.",
    "  Reverse: retry all.",
    "",
    "- **Accepted rule** [accepted: user 2026-11-21]: kept.",
    "",
    "- **Still open** [open: 2026-11-21]: unsettled.",
  ].join("\n"),
  ["description Rules for retrying and what stays open."],
);

const log = (...note: string[]) =>
  [
    "log Road",
    "",
    "note 2026-11-21T10:00:00Z",
    ...note.map((line) => `    ${line}`),
    "",
  ].join("\n");

test("DD1 a decided note that links a decided item is DUPLICATE_DECISION; other shapes are not", async (t) => {
  const restating = await repo(t, {
    [rules]: home,
    [logPath]: log(
      "Retry rule. [decided: user 2026-11-21]",
      "See @proposal.rules#retry-get-only.",
    ),
  });
  const result = await check(restating);
  assert.deepEqual(result.codes, ["DUPLICATE_DECISION"]);
  assert.equal(result.status, 1);
  assert.equal(result.diagnostics[0]!.filePath, logPath);

  for (const note of [
    ["Pointer only. See @proposal.rules#retry-get-only."],
    [
      "Retry rule. [decided: user 2026-11-21]",
      "See @proposal.rules#still-open.",
    ],
    ["Retry rule. [decided: user 2026-11-21]", "See @proposal.rules."],
    ["Fresh call. [decided: user 2026-11-21]"],
  ]) {
    const fine = await repo(t, { [rules]: home, [logPath]: log(...note) });
    assert.deepEqual((await check(fine)).codes, [], note.join(" "));
  }
});

test("DD2 a .task comment is checked the same way, and wk edit refuses to add one", async (t) => {
  const root = await repo(t, { [rules]: home });
  const task = "wiki/tasks/Road/P1.task";
  const before = await read(root, task);
  const result = await cli([
    "edit",
    "@task.Road.T1",
    "--set",
    "comment=2026-11-20T10:00:00Z",
    "--text",
    "comment=Picked it. [accepted: user 2026-11-21] Per @proposal.rules#accepted-rule.",
    "--root",
    root,
  ]);
  assert.equal(result.status, 1, allOutput(result));
  assert.ok(
    allOutput(result).includes("DUPLICATE_DECISION"),
    allOutput(result),
  );
  assert.equal(await read(root, task), before);
});

test("DD3 log add --decision writes a pointer note from the item's tag", async (t) => {
  const root = await repo(t, { [rules]: home, [logPath]: log("Started.") });

  const agent = await cli([
    "log",
    "add",
    "Road",
    "--decision",
    "@proposal.rules#retry-get-only",
    "--root",
    root,
  ]);
  assert.equal(agent.status, 0, allOutput(agent));
  const user = await cli([
    "log",
    "add",
    "Road",
    "--decision",
    "@proposal.rules#accepted-rule",
    "--root",
    root,
  ]);
  assert.equal(user.status, 0, allOutput(user));

  const text = await read(root, logPath);
  assert.ok(
    text.includes(
      "Decided (agent coder, 2026-11-20): @proposal.rules#retry-get-only, Retry GET only",
    ),
    text,
  );
  assert.ok(
    text.includes(
      "Accepted (user, 2026-11-21): @proposal.rules#accepted-rule, Accepted rule",
    ),
    text,
  );
  assert.deepEqual(
    (await check(root)).codes,
    [],
    "a pointer is not a restatement",
  );
  assert.deepEqual((await lint(root)).findings, []);
});

test("DD4 log add --decision refuses an item without a decided or accepted tag, a missing item and --text", async (t) => {
  const root = await repo(t, { [rules]: home, [logPath]: log("Started.") });
  const before = await read(root, logPath);
  for (const args of [
    ["--decision", "@proposal.rules#still-open"],
    ["--decision", "@proposal.rules#nope"],
    ["--decision", "@proposal.nope#x"],
    ["--decision", "not-a-link"],
  ]) {
    const result = await cli(["log", "add", "Road", ...args, "--root", root]);
    assert.equal(result.status, 1, `${args.join(" ")}: ${allOutput(result)}`);
  }
  const both = await cli([
    "log",
    "add",
    "Road",
    "--decision",
    "@proposal.rules#retry-get-only",
    "--text",
    "x",
    "--root",
    root,
  ]);
  assert.equal(both.status, 2, allOutput(both));
  assert.equal(await read(root, logPath), before);
  const open = await cli([
    "log",
    "add",
    "Road",
    "--decision",
    "@proposal.rules#still-open",
    "--root",
    root,
  ]);
  assert.match(allOutput(open), /decided or accepted/);
});

test("DD5 log add --text refuses a note that restates a decision", async (t) => {
  const root = await repo(t, { [rules]: home, [logPath]: log("Started.") });
  const before = await read(root, logPath);
  const result = await cli([
    "log",
    "add",
    "Road",
    "--text",
    "Retry rule. [decided: user 2026-11-21] Per @proposal.rules#retry-get-only.",
    "--root",
    root,
  ]);
  assert.equal(result.status, 1, allOutput(result));
  assert.ok(
    allOutput(result).includes("DUPLICATE_DECISION"),
    allOutput(result),
  );
  assert.equal(await read(root, logPath), before);
});
