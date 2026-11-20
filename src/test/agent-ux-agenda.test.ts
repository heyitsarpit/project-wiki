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

  const result = await cli(["agenda", "--json", "--root", root]);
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
    await cli(["agenda", "--since", "2026-11-01", "--json", "--root", root]),
  );
  const retryRecord = (
    wide["records"] as { address: string; decisions: unknown[] }[]
  ).find(({ address }) => address === "@proposal.retry")!;
  assert.equal(retryRecord.decisions.length, 2);

  const human = await cli(["agenda", "--root", root]);
  assert.equal(human.status, 0, allOutput(human));
  assert.match(human.stdout, /@proposal\.rules/);
  assert.match(
    human.stdout,
    /open @proposal\.rules#ring-or-entry.*recommend A/,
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

test("AG4 a tagged note or comment is grouped under its file", async (t) => {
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
  const data = json(await cli(["agenda", "--json", "--root", root]));
  const records = data["records"] as {
    address: string;
    decisions: { address: string }[];
  }[];
  assert.deepEqual(
    records.map(({ address }) => address),
    ["wiki/tasks/Road/Road.log"],
  );
  assert.equal(records[0]!.decisions.length, 1);
});
