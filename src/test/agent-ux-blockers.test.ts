import assert from "node:assert/strict";
import test from "node:test";

import {
  allOutput,
  check,
  cli,
  json,
  proposal,
  put,
  read,
  repo,
} from "./wiki-records-fixture.js";

// A Task's `blocked_by` may name a Markdown item, `@kind.name#slug`: it blocks while the item is open
// and releases when the question is answered, decided, accepted, rejected or dropped.

const ask = "wiki/proposals/2026-11-18-ask.md";

const withTag = (tag: string) =>
  proposal("ask", "proposed 2026-11-18", `- **Names** ${tag}: which?`);

const tasks = (blockedBy: string) =>
  [
    "phase P1",
    "title One",
    "tasks",
    "    T1",
    "        title    Build it",
    "        status   open",
    "        priority high",
    `        blocked_by ${blockedBy}`,
    "    T2",
    "        title    Other",
    "        status   open",
    "        priority medium",
    "",
  ].join("\n");

const readyIds = async (root: string): Promise<string[]> => {
  const result = await cli([
    "list",
    "task",
    "--ready",
    "--json",
    "--root",
    root,
  ]);
  assert.equal(result.status, 0, allOutput(result));
  return (json(result)["tasks"] as { id: string }[]).map(({ id }) => id).sort();
};

test("QB1 an open item blocks the Task; every settling verb releases it", async (t) => {
  const blocked = await repo(t, {
    [ask]: withTag("[open: 2026-11-18]"),
    "wiki/tasks/Road/P1.task": tasks("[@proposal.ask#names]"),
  });
  assert.equal(
    (await check(blocked)).status,
    0,
    "the item address is a valid blocker",
  );
  assert.deepEqual(await readyIds(blocked), ["T2"]);

  for (const tag of [
    "[answered: user 2026-11-19; A]",
    "[decided: user 2026-11-19]",
    "[accepted: user 2026-11-19]",
    "[rejected: user 2026-11-19]",
    "[dropped: user 2026-11-19]",
  ]) {
    const released = await repo(t, {
      [ask]: withTag(tag),
      "wiki/tasks/Road/P1.task": tasks("[@proposal.ask#names]"),
    });
    assert.deepEqual(await readyIds(released), ["T1", "T2"], tag);
  }
  for (const tag of ["[proposed: 2026-11-19]", "[deferred: user 2026-11-19]"]) {
    const still = await repo(t, {
      [ask]: withTag(tag + "\n  Reopen if: later."),
      "wiki/tasks/Road/P1.task": tasks("[@proposal.ask#names]"),
    });
    assert.deepEqual(
      await readyIds(still),
      ["T2"],
      `${tag} is not a settled verb`,
    );
  }
});

test("QB2 wk next skips a Task blocked on an open item, and show --why names the item", async (t) => {
  const root = await repo(t, {
    [ask]: withTag("[open: 2026-11-18]"),
    "wiki/tasks/Road/P1.task": tasks("[@proposal.ask#names]").replace(
      "medium",
      "max",
    ),
  });
  const next = json(await cli(["next", "--json", "--root", root]));
  assert.ok(JSON.stringify(next).includes("T2"), JSON.stringify(next));
  assert.ok(!JSON.stringify(next).includes('"T1"'), JSON.stringify(next));

  const why = await cli(["show", "@task.Road.T1", "--why", "--root", root]);
  assert.equal(why.status, 0, allOutput(why));
  assert.ok(why.stdout.includes("@proposal.ask#names"), why.stdout);
});

test("QB3 a Task and an item can block together, and the item settling alone is not enough", async (t) => {
  const root = await repo(t, {
    [ask]: withTag("[answered: user 2026-11-19; A]"),
    "wiki/tasks/Road/P1.task": tasks("[@task.Road.T2, @proposal.ask#names]"),
  });
  assert.deepEqual(
    await readyIds(root),
    ["T2"],
    "T2 is still open, so T1 waits on it",
  );
});

test("QB4 a blocker item that does not exist fails check; the edit and link commands round-trip it", async (t) => {
  const root = await repo(t, {
    [ask]: withTag("[open: 2026-11-18]"),
    "wiki/tasks/Road/P1.task": tasks("[@proposal.ask#names]"),
  });
  await put(root, { "wiki/tasks/Road/P1.task": tasks("[@proposal.ask#gone]") });
  assert.deepEqual((await check(root)).codes, ["UNRESOLVED_PROSE_REFERENCE"]);

  const fixed = await repo(t, {
    [ask]: withTag("[open: 2026-11-18]"),
    "wiki/tasks/Road/P1.task": tasks("[@task.Road.T2]"),
  });
  const set = await cli([
    "edit",
    "@task.Road.T1",
    "--set",
    "blocked_by=[@task.Road.T2, @proposal.ask#names]",
    "--root",
    fixed,
  ]);
  assert.equal(set.status, 0, allOutput(set));
  assert.deepEqual(await readyIds(fixed), ["T2"]);
  const format = await cli(["format", "--write", "--root", fixed]);
  assert.equal(format.status, 0, allOutput(format));
  assert.equal((await cli(["format", "--check", "--root", fixed])).status, 0);
  assert.deepEqual(
    await readyIds(fixed),
    ["T2"],
    "formatting keeps the item blocker",
  );
});

test("QB4b link and unlink add and remove an item blocker and keep the other blockers", async (t) => {
  const root = await repo(t, {
    [ask]: withTag("[open: 2026-11-18]"),
    "wiki/tasks/Road/P1.task": tasks("[@task.Road.T2]"),
  });
  const run = (verb: "link" | "unlink", target: string) =>
    cli([
      verb,
      "@task.Road.T1",
      target,
      "--type",
      "blocked-by",
      "--root",
      root,
    ]);
  const add = await run("link", "@proposal.ask#names");
  assert.equal(add.status, 0, allOutput(add));
  assert.match(
    await read(root, "wiki/tasks/Road/P1.task"),
    /blocked_by +\[@task\.Road\.T2, @proposal\.ask#names\]/,
  );
  assert.deepEqual((await check(root)).codes, []);
  const again = await run("link", "@proposal.ask#names");
  assert.notEqual(again.status, 0);
  assert.match(allOutput(again), /already exists/);
  const missing = await run("link", "@proposal.ask#gone");
  assert.notEqual(missing.status, 0, allOutput(missing));

  const second = await run("link", "@task.Road.T2");
  assert.notEqual(second.status, 0, "T2 is already a blocker");
  const remove = await run("unlink", "@task.Road.T2");
  assert.equal(remove.status, 0, allOutput(remove));
  assert.match(
    await read(root, "wiki/tasks/Road/P1.task"),
    /blocked_by +\[@proposal\.ask#names\]/,
    "removing a Task blocker keeps the item blocker",
  );
  const drop = await run("unlink", "@proposal.ask#names");
  assert.equal(drop.status, 0, allOutput(drop));
  assert.doesNotMatch(await read(root, "wiki/tasks/Road/P1.task"), /blocked_by/);
  const other = await cli([
    "link",
    "@task.Road.T1",
    "@proposal.ask#names",
    "--type",
    "satisfies",
    "--root",
    root,
  ]);
  assert.notEqual(other.status, 0);
  assert.match(allOutput(other), /blocked-by/);
});
