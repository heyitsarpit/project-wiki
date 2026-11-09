import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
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
    note.stderr,
    "Workflow edit was refused.\n" +
      "workflow/tasks/V3/epic.task (--set note, --text note): UNRESOLVED_PROSE_REFERENCE: Prose reference @task.V3.T99 does not resolve.\n",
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
    relation.stderr,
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

const decisionEpic = [
  "epic         V3",
  "title        Flow",
  "status       active",
  "note 2026-11-09T01:00:00Z",
  "    Decision (agent, 2026-11-09): keep the lane. Why: it is simpler.",
  "    Reverse: split it.",
  "    User's read: pending.",
  "note 2026-11-09T02:00:00Z",
  "    Decision (agent, 2026-11-09): one queue. Why: order.",
  "    User's read: pending.",
  "",
  "    Decision (user, 2026-11-09): two lanes. Why: speed.",
  "    User's read: pending.",
  "",
].join("\n");

test("read marks a decision read by line or by its note, and status stops listing it", async (t) => {
  const root = await phaseRepository(t, decisionEpic);
  const before = await cli(["status", "--root", root]);
  assert.match(
    before.stdout,
    /Waiting for the user's read: 3\n {2}workflow\/tasks\/V3\/epic\.task:5 /,
  );

  const byLine = await cli([
    "read",
    "workflow/tasks/V3/epic.task:5",
    "--root",
    root,
  ]);
  assert.equal(byLine.status, 0, byLine.stderr);
  assert.equal(
    byLine.stdout,
    "Read: workflow/tasks/V3/epic.task:5 keep the lane. Why: it is simpler.\n",
  );
  const source = await read(root, "workflow/tasks/V3/epic.task");
  assert.equal(
    source,
    decisionEpic.replace(
      "Reverse: split it.\n    User's read: pending.",
      "Reverse: split it.\n    User's read: done.",
    ),
  );
  const after = await cli(["status", "--root", root]);
  assert.match(after.stdout, /Waiting for the user's read: 2\n/);
  assert.doesNotMatch(after.stdout, /epic\.task:5 /);

  const again = await cli([
    "read",
    "workflow/tasks/V3/epic.task:5",
    "--root",
    root,
  ]);
  assert.equal(again.status, 1);
  assert.match(again.stderr, /already read/);

  const notDecision = await cli([
    "read",
    "workflow/tasks/V3/epic.task:6",
    "--root",
    root,
  ]);
  assert.equal(notDecision.status, 1);
  assert.match(
    notDecision.stderr,
    /No decision starts at workflow\/tasks\/V3\/epic\.task:6/,
  );

  const ambiguous = await cli(["read", "2026-11-09T02:00:00Z", "--root", root]);
  assert.equal(ambiguous.status, 1);
  assert.match(
    ambiguous.stderr,
    /holds 2 pending decisions; name one by its line: workflow\/tasks\/V3\/epic\.task:9, workflow\/tasks\/V3\/epic\.task:12/,
  );

  const byNote = await cli(["read", "2026-11-09T01:00:00Z", "--root", root]);
  assert.equal(byNote.status, 1);
  assert.match(byNote.stderr, /holds no decision pending/);

  const bad = await cli(["read", "nonsense", "--root", root]);
  assert.equal(bad.status, 2);
});

test("open turns a phase's draft Tasks open only when the Epic is active", async (t) => {
  const draft = await phaseRepository(t, epicFile.replace("active", "draft"));
  const refused = await cli(["open", "@phase.V3.P1", "--root", draft]);
  assert.equal(refused.status, 1);
  assert.match(
    refused.stderr,
    /Epic V3 is draft; its Tasks open once it is active/,
  );

  const root = await phaseRepository(t);
  const opened = await cli(["open", "@phase.V3.P1", "--root", root]);
  assert.equal(opened.status, 0, opened.stderr);
  assert.equal(opened.stdout, "Opened 1 draft Task in @phase.V3.P1: T2.\n");
  assert.equal(
    await read(root, "workflow/tasks/V3/P1.task"),
    phaseFile.replace("status       draft", "status       open"),
  );
  const none = await cli(["open", "@phase.V3.P1", "--root", root]);
  assert.equal(none.stdout, "No draft Tasks in @phase.V3.P1.\n");
  const missing = await cli(["open", "@phase.V3.P9", "--root", root]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Phase V3\.P9 does not exist/);
});

test("status shows each Epic's in-progress Task first", async (t) => {
  const root = await repository(t, {
    "workflow/tasks/V3/epic.task": epicFile,
    "workflow/tasks/V3/P1.task": phaseFile.replace(
      "status       open",
      "status       in_progress",
    ),
  });
  const result = await cli(["status", "--root", root]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.stdout,
    /@epic\.V3 \[active\] Flow\n {2}in progress: @task\.V3\.T1 First task\n/,
  );
  const json = await cli(["status", "--json", "--root", root]);
  assert.deepEqual(JSON.parse(json.stdout).epics[0].inProgress, [
    { id: "@task.V3.T1", title: "First task" },
  ]);
});

test("an Epic pin to a library outside git is a warning, not silence", async (t) => {
  const library = await mkdtemp(join(tmpdir(), "workflow-pin-lib-"));
  t.after(async () => rm(library, { recursive: true, force: true }));
  const suite = join(library, "suite");
  await mkdir(suite, { recursive: true });
  const root = await repository(t, {
    "workflow/config.json": JSON.stringify({ skills: [suite] }),
    "workflow/tasks/V3/epic.task": `${epicFile}skill        suite@abcdef1\n`,
  });
  const human = await cli(["check", "--root", root]);
  assert.equal(human.status, 0);
  assert.equal(human.stdout, "Repository is valid.\n");
  assert.match(
    human.stderr,
    /^Warning: workflow\/tasks\/V3\/epic\.task:4: EPIC_SKILL_PIN_UNVERIFIED: Epic skill suite@abcdef1: .* is not in a git repository/,
  );
  const json = JSON.parse(
    (await cli(["check", "--json", "--root", root])).stdout,
  );
  assert.equal(json.warnings[0].code, "EPIC_SKILL_PIN_UNVERIFIED");
  const status = await cli(["status", "--root", root]);
  assert.match(status.stdout, /Warning: .*EPIC_SKILL_PIN_UNVERIFIED/);
  const malformed = await cli([
    "edit",
    "@epic.V3",
    "--set",
    "skill=suite",
    "--root",
    root,
  ]);
  assert.match(
    malformed.stderr,
    /must look like LIBRARY@REVISION: the folder name of a skills root/,
  );
});

test("a diagnostic the repository already had warns but does not block an edit", async (t) => {
  const root = await repository(t, {
    "workflow/tasks/V3/epic.task": `${epicFile}description  See @task.V3.T77.\n`,
    "workflow/tasks/V3/P1.task": phaseFile,
  });
  const edit = await cli([
    "edit",
    "@task.V3.T1",
    "--set",
    "priority=low",
    "--root",
    root,
  ]);
  assert.equal(edit.status, 0, edit.stderr);
  assert.match(
    edit.stderr,
    /^Warning: the repository already had 1 check diagnostic this edit did not cause:\n {2}workflow\/tasks\/V3\/epic\.task:4: UNRESOLVED_PROSE_REFERENCE: Prose reference @task\.V3\.T77/,
  );
  assert.match(await read(root, "workflow/tasks/V3/P1.task"), /priority\s+low/);

  const introduced = await cli([
    "edit",
    "@task.V3.T1",
    "--set",
    "title=Renamed",
    "--text",
    "description=See @task.V3.T88.",
    "--root",
    root,
  ]);
  assert.equal(introduced.status, 1);
  assert.equal(
    introduced.stderr,
    "Workflow edit was refused.\n" +
      "workflow/tasks/V3/P1.task (--text description): UNRESOLVED_PROSE_REFERENCE: Prose reference @task.V3.T88 does not resolve.\n",
  );
  const json = await cli([
    "edit",
    "@task.V3.T1",
    "--text",
    "description=See @task.V3.T88.",
    "--json",
    "--root",
    root,
  ]);
  assert.equal(json.stderr, "");
  assert.equal(
    JSON.parse(json.stdout).error.diagnostics[0].field,
    "--text description",
  );
});

test("--now stamps the injected clock's time exactly", async (t) => {
  const root = await phaseRepository(t);
  const result = await cli(
    ["edit", "@epic.V3", "--now", "--text", "note=Stamped.", "--root", root],
    () => new Date("2020-01-02T03:04:05.678Z"),
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    await read(root, "workflow/tasks/V3/epic.task"),
    /note 2020-01-02T03:04:05Z\n {4}Stamped\.\n$/,
  );
});

test("a note or comment more than 5 minutes ahead is refused", async (t) => {
  const root = await phaseRepository(t);
  const result = await cli([
    "edit",
    "@epic.V3",
    "--set",
    "note=2999-01-01T00:00:00Z",
    "--text",
    "note=Later.",
    "--root",
    root,
  ]);
  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    /The note time 2999-01-01T00:00:00Z is more than 5 minutes in the future\./,
  );
});

test("Task comments are append-only like notes", async (t) => {
  const root = await repository(t, {
    "workflow/tasks/V3/epic.task": epicFile,
    "workflow/tasks/V3/P1.task": phaseFile.replace(
      "        priority     high\n",
      "        priority     high\n        comment      2026-11-09T05:00:00Z\n            Later.\n        comment      2026-11-09T04:00:00Z\n            Earlier.\n",
    ),
  });
  const check = await cli(["check", "--root", root]);
  assert.equal(check.status, 1);
  assert.match(
    check.stdout,
    /TASK_COMMENT_ORDER: Task comments are append-only/,
  );
});

test("edit sets a Task's blockers with the list syntax and --clear removes them", async (t) => {
  const root = await phaseRepository(t);
  const set = await cli([
    "edit",
    "@task.V3.T2",
    "--set",
    "blocked_by=[@task.V3.T1]",
    "--root",
    root,
  ]);
  assert.equal(set.status, 0, set.stderr);
  assert.match(
    await read(root, "workflow/tasks/V3/P1.task"),
    /blocked_by\s+\[@task\.V3\.T1\]/,
  );
  const cleared = await cli([
    "edit",
    "@task.V3.T2",
    "--clear",
    "blocked_by",
    "--root",
    root,
  ]);
  assert.equal(cleared.status, 0, cleared.stderr);
  assert.doesNotMatch(
    await read(root, "workflow/tasks/V3/P1.task"),
    /blocked_by/,
  );
});

test("emptying a field needs --clear", async (t) => {
  const root = await phaseRepository(t);
  const empty = await cli([
    "edit",
    "@task.V3.T1",
    "--text",
    "description=",
    "--root",
    root,
  ]);
  assert.equal(empty.status, 2);
  assert.match(
    empty.stderr,
    /^--text description is empty; use --clear description to remove it\./,
  );
  const emptyNote = await cli([
    "edit",
    "@epic.V3",
    "--now",
    "--text",
    "note=",
    "--root",
    root,
  ]);
  assert.match(emptyNote.stderr, /^--text note is empty; a note needs text\./);
});

test("usage errors honour --json and refusals go to stderr", async (t) => {
  const root = await phaseRepository(t);
  const json = await cli([
    "edit",
    "@task.V3.T1",
    "--set",
    "priority=urgent",
    "--json",
    "--root",
    root,
  ]);
  assert.equal(json.status, 2);
  assert.equal(json.stderr, "");
  assert.deepEqual(
    JSON.parse(json.stdout).error.message,
    "priority must be one of low, medium, high, max.",
  );
  const badRef = await cli(["read", "nope", "--json", "--root", root]);
  assert.equal(badRef.status, 2);
  assert.equal(JSON.parse(badRef.stdout).error.code, "USAGE");
  const refused = await cli(["open", "@phase.V3.P9", "--root", root]);
  assert.equal(refused.stdout, "");
  assert.match(refused.stderr, /does not exist/);
});

test("read accepts any codec-valid note timestamp, offsets included", async (t) => {
  const root = await phaseRepository(t, decisionEpic);
  const result = await cli([
    "read",
    "2026-11-09T01:00:00+00:00",
    "--root",
    root,
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.stdout,
    /^Read: workflow\/tasks\/V3\/epic\.task:5 keep the lane/,
  );
  const offset = await cli([
    "read",
    "2026-11-09T03:00:00+01:00",
    "--root",
    root,
  ]);
  assert.match(offset.stderr, /holds 2 pending decisions/);
});

test("every skill heading anchor is checked, in check and in edit", async (t) => {
  const library = await mkdtemp(join(tmpdir(), "workflow-anchor-lib-"));
  t.after(async () => rm(library, { recursive: true, force: true }));
  await mkdir(join(library, "foo"), { recursive: true });
  const { writeFile } = await import("./helpers/index-file.js");
  await writeFile(
    join(library, "foo", "SKILL.md"),
    "---\nname: foo\n---\n# Foo\n## Real heading\n",
    "utf8",
  );
  const root = await repository(t, {
    "workflow/config.json": JSON.stringify({ skills: [library] }),
    "workflow/tasks/V3/epic.task": `${epicFile}description  See skill:foo#real-heading, skill:foo#Real and skill:foo#x.\n`,
  });
  const check = await cli(["check", "--root", root]);
  assert.equal(check.status, 1);
  assert.match(check.stdout, /skill:foo#Real: foo has no heading "Real"/);
  assert.match(check.stdout, /skill:foo#x: foo has no heading "x"/);
  assert.doesNotMatch(check.stdout, /real-heading/);
  const edit = await cli([
    "edit",
    "@epic.V3",
    "--text",
    "description=See skill:foo#Nope_1.",
    "--root",
    root,
  ]);
  assert.match(
    edit.stderr,
    /\(--text description\): UNRESOLVED_SKILL_LINK: Skill link skill:foo#Nope_1/,
  );
});

test("a pin check git cannot run is a git failure, not a missing commit", async (t) => {
  const library = await mkdtemp(join(tmpdir(), "workflow-pin-git-"));
  t.after(async () => rm(library, { recursive: true, force: true }));
  await mkdir(join(library, "suite"), { recursive: true });
  const root = await repository(t, {
    "workflow/config.json": JSON.stringify({
      skills: [join(library, "suite")],
    }),
    "workflow/tasks/V3/epic.task": `${epicFile}skill        suite@abcdef1\n`,
  });
  const path = process.env.PATH;
  process.env.PATH = join(library, "no-git-here");
  try {
    const check = await cli(["check", "--json", "--root", root]);
    const result = JSON.parse(check.stdout);
    assert.equal(result.ok, true);
    assert.equal(result.warnings[0].code, "EPIC_SKILL_PIN_GIT_FAILED");
  } finally {
    process.env.PATH = path;
  }
});

test("status --decisions prints each pending decision in full", async (t) => {
  const root = await phaseRepository(t, decisionEpic);
  const result = await cli(["status", "--decisions", "--root", root]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.stdout,
    [
      "Waiting for the user's read: 3",
      "",
      "workflow/tasks/V3/epic.task:5",
      "  Decision (agent, 2026-11-09): keep the lane. Why: it is simpler.",
      "  Reverse: split it.",
      "  User's read: pending.",
      "",
      "workflow/tasks/V3/epic.task:9",
      "  Decision (agent, 2026-11-09): one queue. Why: order.",
      "  User's read: pending.",
      "",
      "workflow/tasks/V3/epic.task:12",
      "  Decision (user, 2026-11-09): two lanes. Why: speed.",
      "  User's read: pending.",
      "",
    ].join("\n"),
  );
});

test("show --notes prints all notes or the latest N", async (t) => {
  const root = await phaseRepository(t, decisionEpic);
  const all = await cli(["show", "@epic.V3", "--notes", "all", "--root", root]);
  assert.match(all.stdout, /Notes:\n {4}2026-11-09T01:00:00Z/);
  const one = await cli(["show", "@epic.V3", "--notes", "1", "--root", root]);
  assert.match(one.stdout, /Notes \(last 1 of 2\):\n {4}2026-11-09T02:00:00Z/);
  const bad = await cli(["show", "@epic.V3", "--notes", "0", "--root", root]);
  assert.equal(bad.status, 2);
});

test("status lists each Epic's in-progress Tasks before its notes", async (t) => {
  const root = await repository(t, {
    "workflow/tasks/V3/epic.task": `${epicFile}note 2026-11-09T01:00:00Z\n    Started.\n`,
    "workflow/tasks/V3/P1.task": phaseFile
      .replace("status       open", "status       in_progress")
      .replace("status       draft", "status       in_progress"),
  });
  const result = await cli(["status", "--root", root]);
  assert.match(
    result.stdout,
    /@epic\.V3 \[active\] Flow\n {2}in progress: @task\.V3\.T1 First task\n {2}in progress: @task\.V3\.T2 Second task\n {2}note 2026-11-09T01:00:00Z: Started\.\n/,
  );
});

test("next and list --ready say why nothing is ready", async (t) => {
  const root = await phaseRepository(t, epicFile.replace("active", "draft"));
  const next = await cli(["next", "--epic", "V3", "--root", root]);
  assert.equal(
    next.stdout,
    "No ready tasks. 2 tasks: 1 draft, 1 open.\nEpics not active: @epic.V3.\n",
  );
  const list = await cli(["list", "task", "--ready", "--root", root]);
  assert.equal(list.stdout, next.stdout);
  const blocked = await repository(t, {
    "workflow/tasks/V3/epic.task": epicFile,
    "workflow/tasks/V3/P1.task": phaseFile.replace(
      "status       draft",
      "status       open\n        blocked_by   [@T1]",
    ),
  });
  const reasons = await cli(["next", "--root", blocked]);
  assert.match(reasons.stdout, /^@task\.V3\.T1/);
  const unknownPhase = await cli([
    "list",
    "task",
    "--phase",
    "P9",
    "--root",
    root,
  ]);
  assert.equal(unknownPhase.status, 1);
  assert.match(
    unknownPhase.stderr + unknownPhase.stdout,
    /No Epic has a phase P9\./,
  );
});

test("an Epic with phases is not an orphan; a code link past the file's end is dangling", async (t) => {
  const root = await repository(t, {
    "workflow/tasks/V3/epic.task": `${epicFile}description  See code:workflow/a.md:2 and code:workflow/a.md:9.\n`,
    "workflow/tasks/V3/P1.task": phaseFile,
    "workflow/a.md": "one\ntwo\n",
  });
  const orphans = await cli(["refs", "--orphans", "--root", root]);
  assert.doesNotMatch(orphans.stdout, /@epic\.V3\b/);
  const check = await cli(["check", "--root", root]);
  assert.match(
    check.stdout,
    /code:workflow\/a\.md:9: workflow\/a\.md has 2 lines, not line 9\./,
  );
  assert.doesNotMatch(check.stdout, /a\.md:2:/);
  const refs = await cli(["refs", "code:workflow/a.md", "--root", root]);
  assert.match(refs.stdout, /a\.md:2/);
});
