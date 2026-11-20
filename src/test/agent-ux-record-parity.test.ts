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

// `superseded` with a link to its replacement, and inline tags in .plan, .task and .spec prose that
// `wk edit --tag` changes and `wk show --items` lists.

const spec = (
  name: string,
  extra: readonly string[] = [],
  status = "proposed",
) =>
  [
    `spec ${name}`,
    `status    ${status}`,
    "basis     A guide.",
    "location  src",
    ...extra,
    "",
  ].join("\n");

const task = (extra: readonly string[] = []) =>
  [
    "phase P1",
    "title One",
    "tasks",
    "    T1",
    "        title    Build it",
    "        status   open",
    "        priority high",
    ...extra,
    "    T2",
    "        title    New way",
    "        status   open",
    "        priority high",
    "",
  ].join("\n");

const formatClean = async (root: string) => {
  const result = await cli(["format", "--check", "--root", root]);
  assert.equal(result.status, 0, allOutput(result));
};

const show = async (root: string, ref: string) =>
  json(await cli(["show", ref, "--json", "--root", root]));

const refs = async (root: string, ref: string) =>
  (json(await cli(["refs", ref, "--json", "--root", root]))["links"] ?? []) as {
    filePath: string;
    via: string;
    target: string;
  }[];

test("SU1 wk edit --status superseded --into writes the status and the link on a Spec", async (t) => {
  const root = await repo(t, {
    "wiki/specs/Old.spec": spec("Old"),
    "wiki/specs/New.spec": spec("New"),
  });
  const edit = await cli([
    "edit",
    "@spec.Old",
    "--status",
    "superseded",
    "--into",
    "@spec.New",
    "--root",
    root,
  ]);
  assert.equal(edit.status, 0, allOutput(edit));
  assert.equal(
    await read(root, "wiki/specs/Old.spec"),
    [
      "spec Old",
      "status         superseded",
      "superseded_by  @spec.New",
      "basis          A guide.",
      "location       src",
      "",
    ].join("\n"),
  );
  assert.deepEqual((await check(root)).codes, []);
  await formatClean(root);

  const old = (await show(root, "@spec.Old"))["spec"] as Record<
    string,
    unknown
  >;
  assert.equal(old["supersededBy"], "@spec.New");
  const replacement = (await show(root, "@spec.New"))["spec"] as Record<
    string,
    unknown
  >;
  assert.deepEqual(replacement["supersedes"], ["@spec.Old"]);
  const human = await cli(["show", "@spec.Old", "--root", root]);
  assert.match(human.stdout, /Superseded by: @spec\.New/);
  assert.match(
    (await cli(["show", "@spec.New", "--root", root])).stdout,
    /Supersedes: @spec\.Old/,
  );

  const specRefs = async (ref: string) =>
    json(await cli(["refs", ref, "--json", "--root", root]))["data"] ??
    json(await cli(["refs", ref, "--json", "--root", root]));
  const incoming = (await specRefs("@spec.New")) as {
    incoming: { sourcePath: string; kind: string }[];
  };
  assert.deepEqual(
    incoming.incoming.map(({ sourcePath, kind }) => [sourcePath, kind]),
    [["wiki/specs/Old.spec", "supersededBy"]],
  );
  const outgoing = (await specRefs("@spec.Old")) as {
    outgoing: { target: string; kind: string }[];
  };
  assert.deepEqual(
    outgoing.outgoing.map(({ target, kind }) => [target, kind]),
    [["@spec.New", "supersededBy"]],
  );
});

test("SU2 a Task and a Plan take the same edit; a superseded Task is closed", async (t) => {
  const root = await repo(t, {
    "wiki/tasks/Road/P1.task": task(),
    "wiki/plans/Next.plan": [
      "plan Next",
      "title   Next",
      "goal",
      "    Replace the road.",
      "",
      "outcomes",
      "    O1  The new road is open.",
      "",
    ].join("\n"),
  });
  const planEdit = await cli([
    "edit",
    "@plan.Road",
    "--status",
    "superseded",
    "--into",
    "@plan.Next",
    "--root",
    root,
  ]);
  assert.equal(planEdit.status, 0, allOutput(planEdit));
  assert.match(
    await read(root, "wiki/plans/Road.plan"),
    /^status {2}superseded\nsuperseded_by {2}@plan\.Next\n/m,
  );

  const taskEdit = await cli([
    "edit",
    "@task.Road.T1",
    "--status",
    "superseded",
    "--into",
    "@task.Road.T2",
    "--root",
    root,
  ]);
  assert.equal(taskEdit.status, 0, allOutput(taskEdit));
  assert.match(
    await read(root, "wiki/tasks/Road/P1.task"),
    /^ {8}status\s+superseded\n {8}superseded_by\s+@task\.Road\.T2\n/m,
  );
  assert.deepEqual((await check(root)).codes, []);
  await formatClean(root);
  const ready = (
    json(await cli(["list", "task", "--ready", "--json", "--root", root]))[
      "tasks"
    ] as { id: string }[]
  ).map(({ id }) => id);
  assert.deepEqual(ready, ["T2"]);
  const shown = (await show(root, "@task.Road.T1"))["task"] as Record<
    string,
    unknown
  >;
  assert.equal(shown["supersededBy"], "@task.Road.T2");
  assert.deepEqual(
    (await refs(root, "@plan.Next")).map(({ via }) => via),
    ["superseded_by"],
  );
});

test("SU3 a Markdown record or one of its items can be the replacement; one record replaces many", async (t) => {
  const root = await repo(t, {
    "wiki/specs/A.spec": spec("A"),
    "wiki/specs/B.spec": spec("B"),
    "wiki/proposals/2026-11-19-handover.md": proposal(
      "handover",
      "accepted user 2026-11-19",
      "- **Code over old specs** [decided: user 2026-11-20]: the code wins.",
    ),
  });
  for (const [name, target] of [
    ["A", "@proposal.handover"],
    ["B", "@proposal.handover#code-over-old-specs"],
  ] as const) {
    const edit = await cli([
      "edit",
      `@spec.${name}`,
      "--status",
      "superseded",
      "--into",
      target,
      "--root",
      root,
    ]);
    assert.equal(edit.status, 0, allOutput(edit));
  }
  assert.deepEqual((await check(root)).codes, []);
  assert.deepEqual(
    (await refs(root, "@proposal.handover")).map(({ filePath, via }) => [
      filePath,
      via,
    ]),
    [
      ["wiki/specs/A.spec", "superseded_by"],
      ["wiki/specs/B.spec", "superseded_by"],
    ],
  );
  const handover = await cli(["show", "@proposal.handover", "--root", root]);
  assert.equal(handover.status, 0, allOutput(handover));
});

test("SU4 the edit and the check refuse a link that does not hold together", async (t) => {
  const root = await repo(t, {
    "wiki/specs/Old.spec": spec("Old"),
    "wiki/specs/New.spec": spec("New"),
  });
  const run = (...args: string[]) =>
    cli(["edit", "@spec.Old", ...args, "--root", root]);

  const withoutStatus = await run("--into", "@spec.New");
  assert.notEqual(withoutStatus.status, 0);
  assert.match(
    allOutput(withoutStatus),
    /--into belongs with --status superseded/,
  );

  const wrongStatus = await run("--status", "accepted", "--into", "@spec.New");
  assert.notEqual(wrongStatus.status, 0);
  assert.match(
    allOutput(wrongStatus),
    /--into belongs with --status superseded/,
  );

  const missing = await run("--status", "superseded", "--into", "@spec.Nope");
  assert.notEqual(missing.status, 0, allOutput(missing));
  const self = await run("--status", "superseded", "--into", "@spec.Old");
  assert.notEqual(self.status, 0, allOutput(self));
  const none = await run("--status", "superseded");
  assert.equal(none.status, 0, allOutput(none));
  assert.equal(
    await read(root, "wiki/specs/Old.spec"),
    spec("Old", [], "superseded"),
  );

  await put(root, {
    "wiki/specs/Old.spec": [
      "spec Old",
      "status         proposed",
      "superseded_by  @spec.New",
      "basis          A guide.",
      "location       src",
      "",
    ].join("\n"),
  });
  assert.deepEqual((await check(root)).codes, ["SUPERSEDED_BY_STATUS"]);

  await put(root, {
    "wiki/specs/Old.spec": [
      "spec Old",
      "status         superseded",
      "superseded_by  @spec.Nope",
      "basis          A guide.",
      "location       src",
      "",
    ].join("\n"),
  });
  const dangling = await check(root);
  assert.equal(dangling.status, 1);
  assert.ok(dangling.codes.includes("SUPERSEDED_BY_UNRESOLVED"));
});

test("SU5 moving a record off superseded removes its link", async (t) => {
  const root = await repo(t, {
    "wiki/specs/Old.spec": spec("Old"),
    "wiki/specs/New.spec": spec("New"),
  });
  await cli([
    "edit",
    "@spec.Old",
    "--status",
    "superseded",
    "--into",
    "@spec.New",
    "--root",
    root,
  ]);
  const back = await cli([
    "edit",
    "@spec.Old",
    "--status",
    "proposed",
    "--root",
    root,
  ]);
  assert.equal(back.status, 0, allOutput(back));
  assert.doesNotMatch(await read(root, "wiki/specs/Old.spec"), /superseded_by/);
  assert.deepEqual((await check(root)).codes, []);
});

test("SU7 a Spec whose header values wrap onto continuation lines stays valid when its columns widen", async (t) => {
  const root = await repo(t, {
    "wiki/specs/Wide.spec": [
      "spec Wide",
      "status        proposed",
      "basis         A guide that",
      "              spans two lines.",
      "location      src",
      "derives_from  [",
      "              @plan.Road.O1",
      "              ]",
      "",
    ].join("\n"),
    "wiki/specs/New.spec": spec("New"),
  });
  assert.deepEqual((await check(root)).codes, []);
  const edit = await cli([
    "edit",
    "@spec.Wide",
    "--status",
    "superseded",
    "--into",
    "@spec.New",
    "--root",
    root,
  ]);
  assert.equal(edit.status, 0, allOutput(edit));
  assert.equal(
    await read(root, "wiki/specs/Wide.spec"),
    [
      "spec Wide",
      "status         superseded",
      "superseded_by  @spec.New",
      "basis          A guide that",
      "               spans two lines.",
      "location       src",
      "derives_from   [",
      "               @plan.Road.O1",
      "               ]",
      "",
    ].join("\n"),
  );
  assert.deepEqual((await check(root)).codes, []);
  await formatClean(root);
});

test("SU8 a Task written in a wider column than the formatter's keeps its link aligned and the file formatted", async (t) => {
  const root = await repo(t, {
    "wiki/tasks/Road/P1.task": [
      "phase P1",
      "title One",
      "tasks",
      "    T1",
      "        title        Build it",
      "        status       open",
      "        priority     high",
      "        description",
      "            Do it.",
      "",
    ].join("\n"),
    "wiki/specs/New.spec": spec("New"),
  });
  const edit = await cli([
    "edit",
    "@task.Road.T1",
    "--status",
    "superseded",
    "--into",
    "@spec.New",
    "--root",
    root,
  ]);
  assert.equal(edit.status, 0, allOutput(edit));
  assert.equal(
    await read(root, "wiki/tasks/Road/P1.task"),
    [
      "phase P1",
      "title One",
      "tasks",
      "    T1",
      "        title         Build it",
      "        status        superseded",
      "        superseded_by @spec.New",
      "        priority      high",
      "        description",
      "            Do it.",
      "",
    ].join("\n"),
  );
  await formatClean(root);
});

test("SU6 a superseded Spec keeps its open coverage evidence", async (t) => {
  const root = await repo(t, {
    "wiki/specs/Old.spec": [
      "spec Old",
      "status         superseded",
      "superseded_by  @spec.New",
      "basis          A guide.",
      "location       src",
      "",
      "requirements",
      "    R1",
      "        source  A need.",
      "        must    A rule.",
      "",
      "open",
      "    Q1  still open",
      "",
      "owner Store",
      "    lifetime  one",
      "    state     s",
      "",
      "    invariants",
      "        I1  one [@R1]",
      "",
      "coverage",
      "    @R1   enforced_by [@I1]   open_by [@Q1]",
      "",
      "attacks",
      "    A1  a stale write is rejected",
      "        blocked_by  concurrent snapshot",
      "",
      "tests",
      "    T1  reads keep keys",
      "",
    ].join("\n"),
    "wiki/specs/New.spec": spec("New"),
  });
  assert.deepEqual((await check(root)).codes, []);
});

// Inline tags: an item's address is its owner's address and the slug of its bold lead or heading.

const tagged = [
  "- **Surface** [open: 2026-11-20; recommend tarmac]: which surface?",
];

const ownerFiles = {
  "wiki/plans/Road.plan": [
    "plan Road",
    "title   Road",
    "goal",
    "    Ship the road.",
    `    ${tagged[0]}`,
    "",
    "outcomes",
    "    O1  The road is open.",
    "        - **Width** [open: 2026-11-20; recommend two lanes]: how wide?",
    "",
  ].join("\n"),
  "wiki/tasks/Road/P1.task": task([
    "        description",
    "            Build it.",
    "            - **Retry** [open: 2026-11-20; recommend GET only]: which calls retry?",
  ]),
  "wiki/specs/Notes.spec": spec("Notes", [
    "provides  nothing",
    "              - **Names** [open: 2026-11-20; recommend ring]: ring or entry?",
  ]),
};

const itemsOf = async (root: string, ref: string) =>
  (json(await cli(["show", ref, "--items", "--json", "--root", root]))[
    "items"
  ] ?? []) as { address: string; slug: string; verb: string; line: number }[];

test("TG1 wk show --items lists the tagged items of a Plan, a Plan object, a Task and a Spec", async (t) => {
  const root = await repo(t, ownerFiles);
  assert.deepEqual(
    (await itemsOf(root, "@plan.Road")).map(({ address, verb, line }) => [
      address,
      verb,
      line,
    ]),
    [["@plan.Road#surface", "open", 5]],
  );
  assert.deepEqual(
    (await itemsOf(root, "@plan.Road.O1")).map(({ address }) => address),
    ["@plan.Road.O1#width"],
  );
  assert.deepEqual(
    (await itemsOf(root, "@task.Road.T1")).map(({ address }) => address),
    ["@task.Road.T1#retry"],
  );
  assert.deepEqual(
    (await itemsOf(root, "@spec.Notes")).map(({ address }) => address),
    ["@spec.Notes#names"],
  );
  const human = await cli(["show", "@plan.Road", "--items", "--root", root]);
  assert.match(human.stdout, /@plan\.Road#surface/);
  const none = await cli(["show", "@task.Road.T2", "--items", "--root", root]);
  assert.equal(none.status, 0, allOutput(none));
  assert.match(none.stdout, /no tagged items/);
});

test("TG2 wk edit --tag changes one item in each kind of file and touches only its lines", async (t) => {
  const root = await repo(t, ownerFiles);
  const decide = (ref: string) =>
    cli(["edit", ref, "--tag", "decided", "--by", "user", "--root", root]);
  for (const [ref, path, from, to] of [
    [
      "@plan.Road#surface",
      "wiki/plans/Road.plan",
      "[open: 2026-11-20; recommend tarmac]",
      "[decided: user 2026-11-22]",
    ],
    [
      "@plan.Road.O1#width",
      "wiki/plans/Road.plan",
      "[open: 2026-11-20; recommend two lanes]",
      "[decided: user 2026-11-22]",
    ],
    [
      "@task.Road.T1#retry",
      "wiki/tasks/Road/P1.task",
      "[open: 2026-11-20; recommend GET only]",
      "[decided: user 2026-11-22]",
    ],
    [
      "@spec.Notes#names",
      "wiki/specs/Notes.spec",
      "[open: 2026-11-20; recommend ring]",
      "[decided: user 2026-11-22]",
    ],
  ] as const) {
    const before = await read(root, path);
    assert.ok(before.includes(from), `${path} has ${from}`);
    const result = await decide(ref);
    assert.equal(result.status, 0, allOutput(result));
    const after = await read(root, path);
    assert.equal(after, before.replace(from, to), ref);
  }
  assert.deepEqual((await check(root)).codes, []);
  assert.deepEqual(
    (await itemsOf(root, "@spec.Notes")).map(({ verb }) => verb),
    ["decided"],
  );
});

test("TG3 an agent decision gets its Why: and Reverse: lines at the item's own indentation", async (t) => {
  const root = await repo(t, ownerFiles);
  const result = await cli([
    "edit",
    "@task.Road.T1#retry",
    "--tag",
    "decided",
    "--by",
    "agent coder",
    "--why",
    "a POST can charge twice",
    "--reverse",
    "retry all",
    "--root",
    root,
  ]);
  assert.equal(result.status, 0, allOutput(result));
  assert.match(
    await read(root, "wiki/tasks/Road/P1.task"),
    /^ {12}- \*\*Retry\*\* \[decided: agent coder 2026-11-22\]: which calls retry\?\n {14}Why: a POST can charge twice\. Reverse: retry all\.\n/m,
  );
  assert.deepEqual((await check(root)).codes, []);
});

test("TG4 the same slug under two owners is two items; an unknown slug or owner is refused", async (t) => {
  const root = await repo(t, {
    ...ownerFiles,
    "wiki/plans/Road.plan": [
      "plan Road",
      "title   Road",
      "goal",
      "    Ship the road.",
      `    ${tagged[0]}`,
      "",
      "outcomes",
      "    O1  The road is open.",
      `        ${tagged[0]}`,
      "",
    ].join("\n"),
  });
  assert.deepEqual(
    [
      ...(await itemsOf(root, "@plan.Road")),
      ...(await itemsOf(root, "@plan.Road.O1")),
    ].map(({ address }) => address),
    ["@plan.Road#surface", "@plan.Road.O1#surface"],
  );
  const one = await cli([
    "edit",
    "@plan.Road.O1#surface",
    "--tag",
    "decided",
    "--by",
    "user",
    "--root",
    root,
  ]);
  assert.equal(one.status, 0, allOutput(one));
  const text = await read(root, "wiki/plans/Road.plan");
  assert.equal(text.match(/\[decided: user 2026-11-22\]/g)?.length, 1);
  assert.equal(
    text.match(/\[open: 2026-11-20; recommend tarmac\]/g)?.length,
    1,
  );

  const unknown = await cli([
    "edit",
    "@plan.Road#nothing",
    "--tag",
    "decided",
    "--by",
    "user",
    "--root",
    root,
  ]);
  assert.notEqual(unknown.status, 0);
  assert.match(
    allOutput(unknown),
    /EDIT_TARGET_NOT_FOUND|No heading or bold lead/,
  );
  const owner = await cli([
    "edit",
    "@task.Road.T9#retry",
    "--tag",
    "decided",
    "--by",
    "user",
    "--root",
    root,
  ]);
  assert.notEqual(owner.status, 0);
});

test("TG5 a user decision is changed only by the user, as in a Markdown record", async (t) => {
  const root = await repo(t, {
    "wiki/specs/Notes.spec": spec("Notes", [
      "provides  nothing",
      "              - **Names** [decided: user 2026-11-20]: ring.",
    ]),
  });
  const agent = await cli([
    "edit",
    "@spec.Notes#names",
    "--tag",
    "open",
    "--by",
    "agent coder",
    "--root",
    root,
  ]);
  assert.notEqual(agent.status, 0);
  assert.match(allOutput(agent), /EDIT_USER_DECISION|only the user/);
});
