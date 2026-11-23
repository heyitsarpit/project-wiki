import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";

import {
  allOutput,
  check,
  cli,
  commitAll,
  git,
  lint,
  proposal,
  put,
  record,
  repo,
  short,
} from "./wiki-records-fixture.js";

// Section G of wiki/proposals/2026-11-20-wiki-records-tests.md: git.

const path = "wiki/proposals/2026-11-19-rules.md";

const lineWith = (text: string, needle: string): string => {
  const line = text.split("\n").find((candidate) => candidate.includes(needle));
  assert.ok(line !== undefined, `no line with ${needle} in:\n${text}`);
  return line;
};

test("G1 show lists commits whose Refs: trailer names the record, interleaved with the status steps by date", async (t) => {
  const file = (body: string) =>
    proposal("rules", "accepted user 2026-11-20", body, ["    proposed 2026-11-19"]);
  const root = await repo(t, { [path]: file("Body.") }, { git: true });
  const first = commitAll(root, "2026-11-19", "Proposal: rules draft\n\nRefs: @proposal.rules");
  await put(root, { "wiki/notes/x.md": "# X\n" });
  const other = commitAll(root, "2026-11-19", "Wiki: other work\n\nRefs: @plan.Road");
  await put(root, { [path]: file("Body, revised.") });
  const third = commitAll(
    root,
    "2026-11-21",
    "V3: merge rules\n\nWhy.\n\nRefs: @proposal.rules @plan.Road",
  );

  assert.deepEqual((await record(root, "@proposal.rules"))["commits"], [
    { hash: short(first), date: "2026-11-19", subject: "Proposal: rules draft" },
    { hash: short(third), date: "2026-11-21", subject: "V3: merge rules" },
  ]);
  const result = await cli(["show", "@proposal.rules", "--root", root]);
  assert.equal(result.status, 0, allOutput(result));
  const lines = result.stdout.split("\n");
  const at = (predicate: (line: string) => boolean) => lines.findIndex(predicate);
  const firstAt = at((line) => line.includes(short(first)));
  const stepAt = at((line) => line.includes("accepted") && line.includes("2026-11-20"));
  const thirdAt = at((line) => line.includes(short(third)));
  assert.ok(firstAt >= 0 && stepAt >= 0 && thirdAt >= 0, result.stdout);
  assert.ok(firstAt < stepAt && stepAt < thirdAt, result.stdout);
  assert.ok(!result.stdout.includes(short(other)), result.stdout);
  assert.ok(!result.stdout.includes("Wiki: other work"), result.stdout);
});

test("G2 show of an item prints its history across commits, oldest first, with the tag at each commit", async (t) => {
  const version = (tag: string, text: string, other: string) =>
    proposal(
      "rules",
      "proposed 2026-11-19",
      [`- **Two rule kinds** ${tag}: ${text}`, `- **Other** ${other}: x.`].join("\n"),
    );
  const root = await repo(
    t,
    { [path]: version("[proposed: 2026-11-19]", "invariants, turns and pairs.", "[open: 2026-11-19]") },
    { git: true },
  );
  const first = commitAll(root, "2026-11-19", "Proposal: draft");
  await put(root, {
    [path]: version("[decided: user 2026-11-20]", "invariants and turns.", "[open: 2026-11-19]"),
  });
  const second = commitAll(root, "2026-11-20", "Proposal: decided");
  await put(root, {
    [path]: version("[decided: user 2026-11-20]", "invariants and turns.", "[open: 2026-11-21]"),
  });
  const third = commitAll(root, "2026-11-21", "Proposal: other item only");

  const result = await cli(["show", "@proposal.rules#two-rule-kinds", "--root", root]);
  assert.equal(result.status, 0, allOutput(result));
  const text = result.stdout;
  const firstLine = lineWith(text, short(first));
  assert.ok(firstLine.includes("2026-11-19"), firstLine);
  assert.ok(firstLine.includes("[proposed: 2026-11-19]"), firstLine);
  const secondLine = lineWith(text, short(second));
  assert.ok(secondLine.includes("2026-11-20"), secondLine);
  assert.ok(secondLine.includes("[decided: user 2026-11-20]"), secondLine);
  assert.ok(text.indexOf(short(first)) < text.indexOf(short(second)), text);
  assert.ok(!text.includes(short(third)), "a commit that left the item's line alone is not history");
});

const decided = (text: string, date = "2026-11-20") =>
  proposal(
    "rules",
    "proposed 2026-11-19",
    `- **Two rule kinds** [decided: user ${date}]: ${text}`,
  );

test("G3 lint reports USER_DECISION_REWORDED for a reworded user decision, in the working tree or the last commit, unless its date changed", async (t) => {
  const reworded = async (root: string) =>
    (await lint(root)).findings.filter(({ code }) => code === "USER_DECISION_REWORDED");

  const working = await repo(t, { [path]: decided("invariants and turns.") }, { git: true });
  commitAll(working, "2026-11-20", "Proposal: decided");
  assert.deepEqual(await reworded(working), [], "unchanged");
  await put(working, { [path]: decided("only invariants.") });
  assert.deepEqual(
    (await reworded(working)).map(({ file }) => file),
    [path],
    "reworded in the working tree",
  );

  const committed = await repo(t, { [path]: decided("invariants and turns.") }, { git: true });
  commitAll(committed, "2026-11-20", "Proposal: decided");
  await put(committed, { [path]: decided("only invariants.") });
  commitAll(committed, "2026-11-21", "Proposal: narrowed");
  assert.deepEqual(
    (await reworded(committed)).map(({ file }) => file),
    [path],
    "reworded in the last commit",
  );

  const redecided = await repo(t, { [path]: decided("invariants and turns.") }, { git: true });
  commitAll(redecided, "2026-11-20", "Proposal: decided");
  await put(redecided, { [path]: decided("only invariants.", "2026-11-21") });
  assert.deepEqual(await reworded(redecided), [], "a new tag date is a new decision");
});

test("G4 check --commit validates the area and the Refs: links of a commit message", async (t) => {
  const root = await repo(t, { "wiki/config.json": '{"areas": ["V3", "Wiki"]}\n' });
  await put(root, {
    "msgs/ok.txt": "V3: x\n\nWhy.\n\nRefs: @task.Road.T1\n",
    "msgs/area.txt": "Nope: x\n\nRefs: @task.Road.T1\n",
    "msgs/dangling.txt": "V3: x\n\nRefs: @task.Road.T9\n",
    "msgs/no-refs.txt": "V3: x\n",
  });
  const commit = (name: string) => check(root, ["--commit", join(root, "msgs", name)]);

  assert.equal((await commit("ok.txt")).status, 0);
  const area = await commit("area.txt");
  assert.equal(area.status, 1);
  assert.deepEqual(area.codes, ["COMMIT_AREA"]);
  const dangling = await commit("dangling.txt");
  assert.equal(dangling.status, 1);
  assert.deepEqual(dangling.codes, ["UNRESOLVED_PROSE_REFERENCE"]);
  assert.equal((await commit("no-refs.txt")).status, 0);

  const open = await repo(t, {});
  await put(open, { "msgs/any.txt": "Whatever: x\n\nRefs: @task.Road.T1\n" });
  assert.equal(
    (await check(open, ["--commit", join(open, "msgs", "any.txt")])).status,
    0,
    "without an areas list any area passes",
  );
});

test("G5 outside a git repository show prints no commits and no history, with a warning, exit 0", async (t) => {
  const root = await repo(t, {
    [path]: proposal(
      "rules",
      "proposed 2026-11-19",
      "- **Two rule kinds** [decided: user 2026-11-20]: text.",
    ),
  });

  const document = await cli(["show", "@proposal.rules", "--root", root]);
  assert.equal(document.status, 0, allOutput(document));
  assert.ok(!/commit [0-9a-f]{7}/.test(document.stdout), document.stdout);
  assert.match(allOutput(document), /warn|not a git/i);

  const item = await cli(["show", "@proposal.rules#two-rule-kinds", "--root", root]);
  assert.equal(item.status, 0, allOutput(item));
  assert.ok(!/^history/m.test(item.stdout), item.stdout);
});

test("G6 item history follows a file rename and covers every line of a multi-line item", async (t) => {
  const version = (second: string) =>
    proposal(
      "rules",
      "proposed 2026-11-19",
      `- **Two rule kinds** [decided: user 2026-11-20]: first line\n  ${second}`,
    );
  const root = await repo(t, { [path]: version("second line.") }, { git: true });
  const first = commitAll(root, "2026-11-19", "Proposal: draft");
  git(root, "2026-11-20", "mv", path, "wiki/proposals/2026-11-20-rules.md");
  commitAll(root, "2026-11-20", "Proposal: renamed");
  await put(root, {
    "wiki/proposals/2026-11-20-rules.md": version("second line, changed."),
  });
  const third = commitAll(root, "2026-11-21", "Proposal: second line only");

  const result = await cli(["show", "@proposal.rules#two-rule-kinds", "--root", root]);
  assert.equal(result.status, 0, allOutput(result));
  assert.ok(result.stdout.includes(short(first)), "history before the rename");
  assert.ok(result.stdout.includes(short(third)), "a change to the item's second line");
  assert.ok(result.stdout.indexOf(short(first)) < result.stdout.indexOf(short(third)));
});

test("G7 rewrapping a user decision is not rewording; changing a word in its second line is", async (t) => {
  const version = (text: string) =>
    proposal(
      "rules",
      "proposed 2026-11-19",
      `- **Two rule kinds** [decided: user 2026-11-20]: ${text}`,
    );
  const root = await repo(t, { [path]: version("first words\n  and second words.") }, { git: true });
  commitAll(root, "2026-11-20", "Proposal: decided");
  const reworded = async () =>
    (await lint(root)).findings.filter(({ code }) => code === "USER_DECISION_REWORDED");

  await put(root, { [path]: version("first words and\n  second words.") });
  assert.deepEqual(await reworded(), [], "whitespace only");
  await put(root, { [path]: version("first words\n  and other words.") });
  assert.deepEqual(
    (await reworded()).map(({ file }) => file),
    [path],
    "a word in the second line",
  );
});

test("G8 the commit check ignores # comments, skips the area on Merge, Revert and fixup!, and reads Refs: only in the trailer block", async (t) => {
  const root = await repo(
    t,
    {
      "wiki/config.json": '{"areas": ["V3", "Wiki"]}\n',
      [path]: proposal(
        "rules",
        "proposed 2026-11-19",
        "- **Two rule kinds** [decided: user 2026-11-20]: text.",
      ),
    },
  );
  const messages: Record<string, string> = {
    "comments.txt": "V3: x\n\n# Please enter a message\n# Refs: @task.Road.T9\n",
    "merge.txt": "Merge branch 'x' into main\n",
    "revert.txt": 'Revert "V3: x"\n',
    "fixup.txt": "fixup! V3: x\n",
    "no-area.txt": "just a summary\n\nRefs: @task.Road.T1\n",
    "body-refs.txt": "V3: x\n\nRefs: @task.Road.T9\n\nMore text in the body.\n",
    "item-ref.txt": "V3: x\n\nRefs: @proposal.rules#two-rule-kinds\n",
    "item-missing.txt": "V3: x\n\nRefs: @proposal.rules#missing\n",
  };
  await put(
    root,
    Object.fromEntries(Object.entries(messages).map(([name, text]) => [`msgs/${name}`, text])),
  );
  const commit = (name: string) => check(root, ["--commit", join(root, "msgs", name)]);

  for (const name of ["comments.txt", "merge.txt", "revert.txt", "fixup.txt", "body-refs.txt", "item-ref.txt"]) {
    const result = await commit(name);
    assert.deepEqual([name, result.status, result.codes], [name, 0, []]);
  }
  const noArea = await commit("no-area.txt");
  assert.deepEqual([noArea.status, noArea.codes], [1, ["COMMIT_AREA"]]);
  const missing = await commit("item-missing.txt");
  assert.deepEqual([missing.status, missing.codes], [1, ["UNRESOLVED_PROSE_REFERENCE"]]);
});

test("G9 --root may be a subdirectory of the git top level", async (t) => {
  const sub = await repo(
    t,
    {
      [path]: proposal(
        "rules",
        "proposed 2026-11-19",
        "- **Two rule kinds** [proposed: 2026-11-19]: text.",
      ),
    },
    { git: true, subdir: "app" },
  );
  const first = commitAll(sub, "2026-11-19", "Proposal: draft\n\nRefs: @proposal.rules");

  assert.deepEqual((await record(sub, "@proposal.rules"))["commits"], [
    { hash: short(first), date: "2026-11-19", subject: "Proposal: draft" },
  ]);
  const result = await cli(["show", "@proposal.rules#two-rule-kinds", "--root", sub]);
  assert.equal(result.status, 0, allOutput(result));
  assert.ok(result.stdout.includes(short(first)), result.stdout);
});

// Trial round (real-wiki run): items 7 and 15 of wiki/proposals/2026-11-20-wiki-records-tests.md.

test("T7 a reworded user decision stays flagged after later unrelated commits, and is measured from the commit that set its tag", async (t) => {
  const version = (text: string, date = "2026-11-20", extra = "") =>
    proposal(
      "rules",
      "proposed 2026-11-19",
      `- **Two rule kinds** [decided: user ${date}]: ${text}${extra}`,
    );
  const reworded = async (root: string) =>
    (await lint(root)).findings.filter(({ code }) => code === "USER_DECISION_REWORDED");

  const root = await repo(t, { [path]: version("invariants and turns.") }, { git: true });
  commitAll(root, "2026-11-20", "Proposal: decided");
  await put(root, { [path]: version("only invariants.") });
  commitAll(root, "2026-11-21", "Proposal: narrowed");
  await put(root, { [path]: version("only invariants.", "2026-11-20", "\n- **Other** [open: 2026-11-21]: x.") });
  commitAll(root, "2026-11-22", "Proposal: another point");
  await put(root, { [path]: version("only invariants.", "2026-11-20", "\n- **Other** [open: 2026-11-21]: y.") });
  commitAll(root, "2026-11-23", "Proposal: edit the other point");
  assert.deepEqual((await reworded(root)).map(({ file }) => file), [path], "still flagged");

  await put(root, { [path]: version("invariants and turns.", "2026-11-20", "\n- **Other** [open: 2026-11-21]: y.") });
  assert.deepEqual(await reworded(root), [], "restored to the text of the commit that set the tag");

  const redecided = await repo(t, { [path]: version("invariants and turns.") }, { git: true });
  commitAll(redecided, "2026-11-20", "Proposal: decided");
  await put(redecided, { [path]: version("only invariants.", "2026-11-21") });
  commitAll(redecided, "2026-11-21", "Proposal: decided again");
  await put(redecided, { [path]: version("only invariants.", "2026-11-21", "\n- **Other** [open: 2026-11-21]: x.") });
  commitAll(redecided, "2026-11-22", "Proposal: more");
  assert.deepEqual(await reworded(redecided), [], "a new tag date is a new decision");
});

test("T15d check --commit on a missing file is exit 1 with a one-line message", async (t) => {
  const root = await repo(t, {});

  const result = await cli(["check", "--commit", join(root, "msgs", "nope.txt"), "--root", root]);
  assert.equal(result.status, 1, allOutput(result));
  assert.equal(result.stderr.trim().split("\n").length, 1, result.stderr);
  assert.ok(result.stderr.includes("nope.txt"), result.stderr);
  assert.ok(!result.stderr.includes("ENOENT"), "a plain sentence, not the system error");
});

test("T15f an empty commit message is COMMIT_EMPTY", async (t) => {
  const root = await repo(t, {});
  await put(root, { "msgs/blank.txt": "\n\n", "msgs/comments.txt": "# Please enter a message\n# more\n" });

  for (const name of ["blank.txt", "comments.txt"]) {
    const result = await check(root, ["--commit", join(root, "msgs", name)]);
    assert.equal(result.status, 1, name);
    assert.deepEqual(result.codes, ["COMMIT_EMPTY"], name);
  }
});

test("G8 adding a description or a status step above a user decision shifts its line and is not rewording", async (t) => {
  const root = await repo(t, { [path]: decided("same words.") }, { git: true });
  commitAll(root, "2026-11-20", "Proposal: decided");
  const reworded = async () =>
    (await lint(root)).findings.filter(({ code }) => code === "USER_DECISION_REWORDED");

  await put(root, {
    [path]: proposal(
      "rules",
      "proposed 2026-11-19",
      "- **Two rule kinds** [decided: user 2026-11-20]: same words.",
      ["description What the rules decide."],
    ),
  });
  assert.deepEqual(await reworded(), [], "a description line");
  commitAll(root, "2026-11-21", "Proposal: description");

  await put(root, {
    [path]: proposal(
      "rules",
      "accepted 2026-11-21",
      "Intro line.\n\n- **Two rule kinds** [decided: user 2026-11-20]: same words.",
      ["    proposed 2026-11-19", "description What the rules decide."],
    ),
  });
  assert.deepEqual(await reworded(), [], "a new status line and a paragraph above");

  await put(root, {
    [path]: proposal(
      "rules",
      "accepted 2026-11-21",
      "Intro line.\n\n- **Two rule kinds** [decided: user 2026-11-20]: other words.",
      ["    proposed 2026-11-19", "description What the rules decide."],
    ),
  });
  assert.equal((await reworded()).length, 1, "the same layout with a changed word is still reported");
});
