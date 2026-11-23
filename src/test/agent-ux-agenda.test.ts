import assert from "node:assert/strict";
import test from "node:test";

import {
  allOutput,
  cli,
  json,
  proposal,
  repo,
} from "./wiki-records-fixture.js";

// `wk agenda`: what needs a judge, grouped by record. The fixture clock is 2026-11-22.

const rules = "wiki/proposals/2026-11-19-rules.md";
const retry = "wiki/proposals/2026-11-18-retry.md";

const files = {
  [rules]: proposal(
    "rules",
    "proposed 2026-11-19",
    [
      "- **Ring or entry** [open: 2026-11-20; recommend A]: which name?",
      "- **Naming** [open: 2026-11-21]: no recommendation here.",
      "- **Settled** [answered: user 2026-11-21; A]: done.",
    ].join("\n"),
  ),
  [retry]: proposal(
    "retry",
    "accepted 2026-11-19",
    [
      "- **Recent call** [decided: agent coder 2026-11-20]: retry GET only.",
      "  Why: a POST can charge twice.",
      "  Reverse: retry all.",
      "",
      "- **Old call** [decided: agent coder 2026-11-01]: backoff.",
      "  Why: load.",
      "  Reverse: none.",
      "",
      "- **User call** [decided: user 2026-11-21]: keep.",
    ].join("\n"),
  ),
};

test("AG1 agenda lists open items with recommendations, proposed records and recent agent decisions by record", async (t) => {
  const root = await repo(t, files);

  const result = await cli([
    "agenda",
    "--decisions",
    "--open",
    "--proposed",
    "--json",
    "--root",
    root,
  ]);
  assert.equal(result.status, 0, allOutput(result));
  const data = json(result);
  assert.equal(
    data["since"],
    "2026-11-15",
    "default is 7 days before the clock",
  );
  const records = data["records"] as {
    address: string;
    proposed?: { value: string; date: string };
    open: { address: string; recommendation?: string }[];
    decisions: { address: string; judge: string }[];
  }[];
  assert.deepEqual(
    records.map(({ address }) => address),
    ["@proposal.retry", "@proposal.rules"],
  );
  const [retryRecord, rulesRecord] = records as [
    (typeof records)[number],
    (typeof records)[number],
  ];
  assert.deepEqual(
    retryRecord.decisions.map(({ address, judge }) => [address, judge]),
    [["@proposal.retry#recent-call", "agent coder"]],
  );
  assert.equal(retryRecord.proposed, undefined);
  assert.deepEqual(rulesRecord.proposed, {
    value: "proposed",
    date: "2026-11-19",
  });
  assert.deepEqual(
    rulesRecord.open.map(({ address, recommendation }) => [
      address,
      recommendation,
    ]),
    [
      ["@proposal.rules#ring-or-entry", "A"],
      ["@proposal.rules#naming", undefined],
    ],
  );
});

test("AG2 --since widens the agent decisions; human output names each group", async (t) => {
  const root = await repo(t, files);

  const wide = json(
    await cli([
      "agenda",
      "--decisions",
      "--since",
      "2026-11-01",
      "--json",
      "--root",
      root,
    ]),
  );
  const retryRecord = (
    wide["records"] as { address: string; decisions: unknown[] }[]
  ).find(({ address }) => address === "@proposal.retry")!;
  assert.equal(retryRecord.decisions.length, 2);

  const human = await cli([
    "agenda",
    "--full",
    "--decisions",
    "--open",
    "--proposed",
    "--root",
    root,
  ]);
  assert.equal(human.status, 0, allOutput(human));
  assert.match(human.stdout, /@proposal\.rules/);
  assert.match(
    human.stdout,
    /open {2}Ring or entry {2}recommend A {2}@proposal\.rules#ring-or-entry/,
  );
  assert.match(human.stdout, /proposed 2026-11-19/);
  assert.match(human.stdout, /decided agent coder 2026-11-20/);
  assert.doesNotMatch(human.stdout, /Old call|old-call/);
});

test("AG3 an empty repository has an empty agenda, and a bad --since is a usage error", async (t) => {
  const root = await repo(t, {});
  const empty = await cli(["agenda", "--root", root]);
  assert.equal(empty.status, 0, allOutput(empty));
  assert.match(empty.stdout, /Nothing needs a judge/);
  const bad = await cli(["agenda", "--since", "yesterday", "--root", root]);
  assert.equal(bad.status, 2, allOutput(bad));
});

test("AG4 a tagged note is grouped under its record id", async (t) => {
  const root = await repo(t, {
    "wiki/tasks/Road/Road.log": [
      "log Road",
      "",
      "note 2026-11-21T10:00:00Z",
      "    Chose the retry rule. [decided: agent coder 2026-11-21]",
      "    Why: safe. Reverse: retry all.",
      "",
    ].join("\n"),
  });
  const data = json(
    await cli(["agenda", "--decisions", "--json", "--root", root]),
  );
  const records = data["records"] as {
    address: string;
    decisions: { address: string }[];
  }[];
  assert.deepEqual(
    records.map(({ address }) => address),
    ["@epic.Road"],
  );
  assert.equal(records[0]!.decisions.length, 1);
});

const lineOf = (stdout: string, address: string): string | undefined =>
  stdout.split("\n").find((line) => line.startsWith(`${address}  `));

test("AG5 the default text is one line per record with its counts, and a footer names how to see the items", async (t) => {
  const root = await repo(t, files);
  const result = await cli(["agenda", "--root", root]);
  assert.equal(result.status, 0, allOutput(result));
  assert.equal(
    lineOf(result.stdout, "@proposal.rules"),
    "@proposal.rules  rules title  2 open, proposed",
  );
  assert.equal(lineOf(result.stdout, "@proposal.retry"), undefined);
  assert.match(
    result.stdout,
    /^Needs a judge: 2 open, 1 proposed\. 1 agent decisions since 2026-11-15: wk agenda --decisions$/m,
  );
  assert.doesNotMatch(
    result.stdout,
    /recommend A|Ring or entry|decided agent coder/,
  );
  assert.match(
    result.stdout,
    /^Items: wk agenda @ID for one record, or --full for every record\.$/m,
  );
});

test("AG6 --full and a narrowed record show the per-item detail", async (t) => {
  const root = await repo(t, files);
  const full = await cli([
    "agenda",
    "--full",
    "--decisions",
    "--open",
    "--root",
    root,
  ]);
  assert.match(
    full.stdout,
    /open {2}Ring or entry {2}recommend A {2}@proposal\.rules#ring-or-entry/,
  );
  assert.match(full.stdout, /decided agent coder 2026-11-20/);
  assert.doesNotMatch(full.stdout, /^Items: /m);
  assert.match(full.stdout, /^ {2}open {2}Ring or entry/m);
  assert.match(full.stdout, /^ {2}decided agent coder 2026-11-20/m);
  assert.ok(!full.stdout.includes("\\n"), "line breaks stay line breaks");

  const one = await cli(["agenda", "@proposal.rules", "--root", root]);
  assert.equal(one.status, 0, allOutput(one));
  assert.match(
    one.stdout,
    /open {2}Ring or entry {2}recommend A {2}@proposal\.rules#ring-or-entry/,
  );
  assert.doesNotMatch(one.stdout, /proposal\.retry/);
  assert.doesNotMatch(one.stdout, /^Items: /m);
});

test("AG7 --open, --proposed and --decisions keep one kind each and combine as a union", async (t) => {
  const root = await repo(t, files);
  const ids = async (...flags: string[]) =>
    (
      json(await cli(["agenda", ...flags, "--json", "--root", root]))[
        "records"
      ] as {
        address: string;
        proposed?: unknown;
        open: unknown[];
        decisions: unknown[];
      }[]
    ).map(({ address, proposed, open, decisions }) => [
      address,
      proposed !== undefined,
      open.length,
      decisions.length,
    ]);
  assert.deepEqual(await ids("--open"), [["@proposal.rules", false, 2, 0]]);
  assert.deepEqual(await ids("--proposed"), [["@proposal.rules", true, 0, 0]]);
  assert.deepEqual(await ids("--decisions"), [
    ["@proposal.retry", false, 0, 1],
  ]);
  assert.deepEqual(await ids("--proposed", "--decisions"), [
    ["@proposal.retry", false, 0, 1],
    ["@proposal.rules", true, 0, 0],
  ]);
  assert.deepEqual(await ids("--open", "--decisions"), [
    ["@proposal.retry", false, 0, 1],
    ["@proposal.rules", false, 2, 0],
  ]);
  assert.deepEqual(await ids(), [["@proposal.rules", true, 2, 0]]);
  assert.deepEqual(await ids("--open", "--proposed", "--decisions"), [
    ["@proposal.retry", false, 0, 1],
    ["@proposal.rules", true, 2, 0],
  ]);
  const text = await cli(["agenda", "--open", "--root", root]);
  assert.match(
    text.stdout,
    /^Needs a judge \(--open\): 2 open, 0 proposed\. 1 agent decisions since 2026-11-15: wk agenda --decisions$/m,
  );
  assert.doesNotMatch(text.stdout, /proposal\.retry/);
});

test("AG8 a record filter takes an @id or a path prefix; no match says so and exits 0", async (t) => {
  const root = await repo(t, {
    ...files,
    "wiki/tasks/Road/Road.log": [
      "log Road",
      "",
      "note 2026-11-21T10:00:00Z",
      "    Chose it. [decided: agent coder 2026-11-21]",
      "    Why: safe. Reverse: none.",
      "",
    ].join("\n"),
  });
  const addresses = async (ref: string) =>
    (
      json(
        await cli([
          "agenda",
          ref,
          "--open",
          "--proposed",
          "--decisions",
          "--json",
          "--root",
          root,
        ]),
      )["records"] as {
        address: string;
      }[]
    ).map(({ address }) => address);
  assert.deepEqual(await addresses("@proposal.retry"), ["@proposal.retry"]);
  assert.deepEqual(await addresses("@proposal"), [
    "@proposal.retry",
    "@proposal.rules",
  ]);
  assert.deepEqual(await addresses("wiki/tasks"), ["@epic.Road"]);
  assert.deepEqual(await addresses("@proposal.nope"), []);
  const none = await cli(["agenda", "@proposal.nope", "--root", root]);
  assert.equal(none.status, 0, allOutput(none));
  assert.match(none.stdout, /Nothing needs a judge \(under @proposal\.nope\)/);
  assert.deepEqual(await addresses("@proposal.ret"), []);
  assert.deepEqual(await addresses("wiki/tasks/"), ["@epic.Road"]);
  assert.deepEqual(await addresses("@proposal.retry#recent-call"), []);
});

test("AG9 --limit and --all cut the records with a footer; JSON is complete unless limited", async (t) => {
  const many = Object.fromEntries(
    Array.from({ length: 60 }, (_, index) => {
      const name = `item${String(index).padStart(2, "0")}`;
      return [
        `wiki/proposals/2026-11-19-${name}.md`,
        proposal(
          name,
          "proposed 2026-11-19",
          "- **Q** [open: 2026-11-20]: which?",
        ),
      ];
    }),
  );
  const root = await repo(t, many);
  const rows = (stdout: string) =>
    stdout.split("\n").filter((line) => line.startsWith("@proposal.")).length;

  const standard = await cli(["agenda", "--root", root]);
  assert.equal(standard.status, 0, allOutput(standard));
  assert.equal(rows(standard.stdout), 50);
  assert.match(standard.stdout, /^… and 10 more \(--limit N or --all\)$/m);

  const limited = await cli(["agenda", "--limit", "3", "--root", root]);
  assert.equal(rows(limited.stdout), 3);
  assert.match(limited.stdout, /^… and 57 more \(--limit N or --all\)$/m);

  const everything = await cli(["agenda", "--all", "--root", root]);
  assert.equal(rows(everything.stdout), 60);
  assert.doesNotMatch(everything.stdout, /more \(--limit N or --all\)/);

  const whole = json(await cli(["agenda", "--json", "--root", root]));
  assert.equal((whole["records"] as unknown[]).length, 60);
  assert.equal("total" in whole, false);
  const cut = json(
    await cli(["agenda", "--limit", "3", "--json", "--root", root]),
  );
  assert.equal((cut["records"] as unknown[]).length, 3);
  assert.equal(cut["total"], 60);

  for (const bad of [
    ["--limit", "0"],
    ["--limit", "3", "--all"],
  ]) {
    const refused = await cli(["agenda", ...bad, "--root", root]);
    assert.equal(refused.status, 2, allOutput(refused));
  }
});

test("AG10 filters name themselves in the totals line and the empty message; --full takes --limit and --since", async (t) => {
  const root = await repo(t, files);
  const proposedOnly = await cli(["agenda", "--proposed", "--root", root]);
  assert.match(
    proposedOnly.stdout,
    /^Needs a judge \(--proposed\): 0 open, 1 proposed/m,
  );

  const empty = await cli([
    "agenda",
    "--decisions",
    "@proposal.rules",
    "--root",
    root,
  ]);
  assert.equal(empty.status, 0, allOutput(empty));
  assert.match(
    empty.stdout,
    /^Nothing needs a judge \(--decisions, under @proposal\.rules\) \(agent decisions since 2026-11-15\)\.$/m,
  );

  const wide = await cli([
    "agenda",
    "--full",
    "--decisions",
    "--open",
    "--since",
    "2026-11-01",
    "--limit",
    "1",
    "--root",
    root,
  ]);
  assert.equal(wide.status, 0, allOutput(wide));
  assert.match(wide.stdout, /^ {2}decided agent coder 2026-11-01/m);
  assert.doesNotMatch(wide.stdout, /@proposal\.rules/);
  assert.match(wide.stdout, /^… and 1 more \(--limit N or --all\)$/m);
});

test("AG11 a description is cut at 120 characters on a character boundary, never inside an emoji", async (t) => {
  const root = await repo(t, {
    "wiki/tasks/Road/Road.log": [
      "log Road",
      "",
      "note 2026-11-21T10:00:00Z",
      `    ${"x".repeat(117)}😀😀 end. [decided: agent coder 2026-11-21]`,
      "    Why: safe. Reverse: none.",
      "",
    ].join("\n"),
  });
  const result = await cli([
    "agenda",
    "@epic.Road",
    "--decisions",
    "--root",
    root,
  ]);
  assert.ok(
    !/[\ud800-\udbff](?![\udc00-\udfff])/.test(result.stdout),
    "no lone surrogate",
  );
  assert.match(
    result.stdout,
    /^ {2}decided agent coder 2026-11-21 {2}x+😀+… {2}@epic\.Road$/mu,
  );
  assert.match(result.stdout, /^Each item is its lead sentence .*--full/m);
});

const withComments = {
  "wiki/tasks/Road/P1.task": [
    "phase P1",
    "title One",
    "comment 2026-11-21T09:00:00Z",
    "    Phase call. [decided: agent coder 2026-11-21]",
    "    Why: w. Reverse: r.",
    "tasks",
    "    T1",
    "        title    Build it",
    "        status   open",
    "        priority high",
    "        comment 2026-11-21T10:00:00Z",
    "            Chose GET only. [decided: agent coder 2026-11-21]",
    "            Why: safe. Reverse: retry all.",
    "",
  ].join("\n"),
};

test("AG12 a Task comment, a phase comment and an Epic note are agenda records under their ids, and print that id", async (t) => {
  const root = await repo(t, {
    ...withComments,
    "wiki/tasks/Road/Road.log": [
      "log Road",
      "",
      "note 2026-11-21T11:00:00Z",
      "    Epic call. [decided: agent coder 2026-11-21]",
      "    Why: w. Reverse: r.",
      "",
    ].join("\n"),
  });
  const addresses = async (ref: string) =>
    (
      json(await cli(["agenda", ref, "--decisions", "--json", "--root", root]))[
        "records"
      ] as { address: string; filePath: string }[]
    ).map(({ address }) => address);
  assert.deepEqual(await addresses("@task.Road.T1"), ["@task.Road.T1"]);
  assert.deepEqual(await addresses("@phase.Road.P1"), ["@phase.Road.P1"]);
  assert.deepEqual(await addresses("@epic.Road"), ["@epic.Road"]);
  assert.deepEqual(await addresses("wiki/tasks/Road/P1.task"), [
    "@phase.Road.P1",
    "@task.Road.T1",
  ]);

  const text = await cli([
    "agenda",
    "@task.Road.T1",
    "--decisions",
    "--root",
    root,
  ]);
  assert.equal(text.status, 0, allOutput(text));
  assert.match(text.stdout, /^@task\.Road\.T1$/m);
  assert.match(
    text.stdout,
    /^ {2}decided agent coder 2026-11-21 {2}Chose GET only\. {2}@task\.Road\.T1$/m,
  );
  assert.doesNotMatch(text.stdout, /P1\.task@/);
});

test("AG13 plain agenda leaves out agent decisions and points at them; --decisions lists them as one-line descriptions", async (t) => {
  const root = await repo(t, files);
  const plain = await cli(["agenda", "--root", root]);
  assert.equal(plain.status, 0, allOutput(plain));
  assert.match(
    plain.stdout,
    /^Needs a judge: 2 open, 1 proposed\. 1 agent decisions since 2026-11-15: wk agenda --decisions$/m,
  );
  assert.doesNotMatch(plain.stdout, /@proposal\.retry/);
  const data = json(await cli(["agenda", "--json", "--root", root]));
  assert.deepEqual(
    (data["records"] as { address: string }[]).map(({ address }) => address),
    ["@proposal.rules"],
  );
  assert.equal(data["hiddenDecisions"], 1);

  const withThem = await cli(["agenda", "--decisions", "--root", root]);
  assert.match(
    withThem.stdout,
    /^Needs a judge \(--decisions\): 0 open, 0 proposed, 1 agent decisions since 2026-11-15$/m,
  );
  assert.match(
    withThem.stdout,
    /^ {2}decided agent coder 2026-11-20 {2}Recent call {2}@proposal\.retry#recent-call$/m,
  );
  assert.doesNotMatch(
    withThem.stdout,
    /decision(s)? since.*wk agenda --decisions/,
  );
  assert.equal(
    "hiddenDecisions" in
      json(await cli(["agenda", "--decisions", "--json", "--root", root])),
    false,
  );
});

test("AG14 an item's description is its bold lead sentence, else the first sentence of its whole text; JSON keeps the text and adds description", async (t) => {
  const wrapped = [
    '1. **A publication is a slice that leaves no mail owed.** [open: 2026-11-21; recommend A] Departs from UH S1 ("a',
    '   slice" is the unit). B: keep it.',
  ].join("\n");
  const root = await repo(t, {
    "wiki/proposals/2026-11-19-host.md": proposal(
      "host",
      "proposed 2026-11-19",
      wrapped,
    ),
    "wiki/tasks/Road/Road.log": [
      "log Road",
      "",
      "note 2026-11-21T10:00:00Z",
      "    Chose the retry rule for reads that",
      "    wrap over two lines. More words follow. [decided: agent coder 2026-11-21]",
      "    Why: safe. Reverse: none.",
      "",
    ].join("\n"),
  });
  const text = await cli(["agenda", "@proposal.host", "--root", root]);
  assert.match(
    text.stdout,
    /^ {2}open {2}A publication is a slice that leaves no mail owed\. {2}recommend A {2}@proposal\.host#\S+$/m,
  );
  assert.doesNotMatch(text.stdout, /Departs from/);

  const note = await cli([
    "agenda",
    "@epic.Road",
    "--decisions",
    "--root",
    root,
  ]);
  assert.match(
    note.stdout,
    /^ {2}decided agent coder 2026-11-21 {2}Chose the retry rule for reads that wrap over two lines\. {2}@epic\.Road$/m,
  );

  const data = json(
    await cli(["agenda", "@proposal.host", "--json", "--root", root]),
  );
  const [item] = (
    data["records"] as { open: { text: string; description: string }[] }[]
  )[0]!.open;
  assert.equal(
    item!.description,
    "A publication is a slice that leaves no mail owed.",
  );
  assert.match(item!.text, /Departs from UH S1.*\n?.*slice.*B: keep it\./s);

  const full = await cli([
    "agenda",
    "@proposal.host",
    "--full",
    "--root",
    root,
  ]);
  assert.match(
    full.stdout,
    /^ {4}Departs from UH S1 \(\"a slice\" is the unit\)\. B: keep it\.$/m,
  );
  const long = await repo(t, {
    "wiki/tasks/Road/Road.log": [
      "log Road",
      "",
      "note 2026-11-21T10:00:00Z",
      `    ${"word ".repeat(40).trim()} [decided: agent coder 2026-11-21]`,
      "    Why: safe. Reverse: none.",
      "",
    ].join("\n"),
  });
  const cut = await cli([
    "agenda",
    "@epic.Road",
    "--decisions",
    "--root",
    long,
  ]);
  assert.match(
    cut.stdout,
    /^ {2}decided agent coder 2026-11-21 {2}word [a-z ]+… {2}@epic\.Road$/m,
  );
});

test("AG15 two comments of one task with one timestamp stay under the task; the decisions pointer repeats --since and the record", async (t) => {
  const comment = (text: string) => [
    "        comment 2026-11-21T10:00:00Z",
    `            ${text} [decided: agent coder 2026-11-21]`,
    "            Why: w. Reverse: r.",
  ];
  const root = await repo(t, {
    "wiki/tasks/Road/P1.task": [
      "phase P1",
      "title One",
      "tasks",
      "    T1",
      "        title    Build it",
      "        status   open",
      "        priority high",
      ...comment("First call."),
      ...comment("Second call."),
      "",
    ].join("\n"),
  });
  const data = json(
    await cli([
      "agenda",
      "@task.Road.T1",
      "--decisions",
      "--json",
      "--root",
      root,
    ]),
  );
  const records = data["records"] as { address: string }[];
  assert.ok(records.every(({ address }) => address === "@task.Road.T1"));

  const plain = await cli([
    "agenda",
    "@task.Road.T1",
    "--since",
    "2026-11-01",
    "--root",
    root,
  ]);
  assert.match(
    plain.stdout,
    /: wk agenda --decisions --since 2026-11-01 @task\.Road\.T1$/m,
  );
});
