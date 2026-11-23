import assert from "node:assert/strict";
import test from "node:test";

import {
  allOutput,
  check,
  cli,
  json,
  put,
  repo,
} from "./wiki-records-fixture.js";

// Parity across record kinds: a Task can be superseded and counts as closed; inline tags in the prose
// fields of .plan, .task and .spec files are items like those of Markdown records and notes.

const phase = (secondStatus: string, extra: readonly string[] = []) =>
  [
    "phase P1",
    "title One",
    "tasks",
    "    T1",
    "        title    Build it",
    "        status   open",
    "        priority high",
    "        blocked_by [@T2]",
    "    T2",
    "        title    Old way",
    `        status   ${secondStatus}`,
    "        priority medium",
    ...extra,
    "",
  ].join("\n");

const readyIds = async (root: string) =>
  (
    json(await cli(["list", "task", "--ready", "--json", "--root", root]))[
      "tasks"
    ] as { id: string }[]
  ).map(({ id }) => id);

test("PA1 a superseded Task is valid and closed: it releases what it blocks", async (t) => {
  const open = await repo(t, { "wiki/tasks/Road/P1.task": phase("open") });
  assert.deepEqual(await readyIds(open), ["T2"]);

  const root = await repo(t, {
    "wiki/tasks/Road/P1.task": phase("superseded"),
  });
  assert.equal((await check(root)).status, 0);
  assert.deepEqual(await readyIds(root), ["T1"]);

  const set = await cli([
    "edit",
    "@task.Road.T2",
    "--set",
    "status=superseded",
    "--root",
    open,
  ]);
  assert.equal(set.status, 0, allOutput(set));
  assert.deepEqual(await readyIds(open), ["T1"]);
});

test("PA2 a Plan takes status superseded", async (t) => {
  const root = await repo(t, {});
  const set = await cli([
    "edit",
    "@plan.Road",
    "--set",
    "status=superseded",
    "--root",
    root,
  ]);
  assert.equal(set.status, 0, allOutput(set));
  assert.equal((await check(root)).status, 0);
});

const tagged = (...lines: string[]) => lines;

test("PA3 tags in a Task description, a Plan goal and a Spec are items found by agenda, status and list", async (t) => {
  const root = await repo(t, {
    "wiki/plans/Road.plan": [
      "plan Road",
      "title   Road",
      "goal",
      "    Ship the road.",
      "    - **Surface** [open: 2026-11-20; recommend tarmac]: which surface?",
      "",
      "outcomes",
      "    O1  The road is open.",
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
      "        description",
      ...tagged(
        "            - **Retry** [decided: agent coder 2026-11-21]: retry GET only.",
        "              Why: a POST can charge twice.",
        "              Reverse: retry all.",
      ),
      "",
    ].join("\n"),
  });
  assert.deepEqual((await check(root)).codes, []);

  const agenda = json(
    await cli(["agenda", "--open", "--decisions", "--since", "2026-11-01", "--json", "--root", root]),
  );
  const records = agenda["records"] as {
    address: string;
    open: { address: string; recommendation?: string }[];
    decisions: { address: string }[];
  }[];
  assert.deepEqual(
    records.map(({ address, open, decisions }) => [
      address,
      open.map((item) => item.address),
      decisions.map((item) => item.address),
    ]),
    [
      ["@plan.Road", ["@plan.Road#surface"], []],
      ["@task.Road.T1", [], ["@task.Road.T1#retry"]],
    ],
  );
  assert.equal(records[0]!.open[0]!.recommendation, "tarmac");

  const questions = json(
    await cli(["list", "question", "--json", "--root", root]),
  );
  assert.deepEqual(
    (questions["items"] as { address: string }[]).map(({ address }) => address),
    ["@plan.Road#surface"],
  );
  const decisions = json(
    await cli(["status", "--decisions", "--json", "--root", root]),
  );
  assert.deepEqual(
    (decisions["decisions"] as { address: string }[]).map(
      ({ address }) => address,
    ),
    ["@task.Road.T1#retry"],
  );
});

test("PA4 an agent decision in a prose field needs Why: and Reverse:, as in a Markdown record", async (t) => {
  const root = await repo(t, {
    "wiki/tasks/Road/P1.task": [
      "phase P1",
      "title One",
      "tasks",
      "    T1",
      "        title    Build it",
      "        status   open",
      "        priority high",
      "        description",
      "            - **Retry** [decided: agent coder 2026-11-21]: retry GET only.",
      "",
    ].join("\n"),
  });
  const result = await check(root);
  assert.deepEqual(result.codes, ["TAG_LABEL_MISSING"]);
  assert.equal(result.diagnostics[0]!.filePath, "wiki/tasks/Road/P1.task");
  assert.equal(result.diagnostics[0]!.line, 9);
  await put(root, {});
});

const spec = (basis: string[]) =>
  [
    "spec Notes",
    "status        proposed",
    "basis         A guide.",
    ...basis.map((line) => `              ${line}`),
    "location      src",
    "provides      nothing",
    "",
  ].join("\n");

test("PA5 a tag in a Spec's basis is an item; a tag outside any item is a lint finding, not a check error", async (t) => {
  const root = await repo(t, {
    "wiki/specs/Notes.spec": spec([
      "",
      "- **Names** [open: 2026-11-20; recommend ring]: ring or entry?",
    ]),
  });
  assert.deepEqual((await check(root)).codes, []);
  const questions = json(
    await cli(["list", "question", "--json", "--root", root]),
  );
  assert.deepEqual(
    (questions["items"] as { address: string; line: number }[]).map(
      ({ address, line }) => [address, line],
    ),
    [["@spec.Notes#names", 5]],
  );

  const loose = await repo(t, {
    "wiki/specs/Notes.spec": spec([
      "Chosen. [decided: user 2026-11-12] The rest follows.",
    ]),
  });
  assert.deepEqual((await check(loose)).codes, []);
  const findings = json(await cli(["lint", "--json", "--root", loose]))[
    "findings"
  ] as {
    code: string;
    file: string;
    line: number;
  }[];
  assert.deepEqual(
    findings
      .filter(({ code }) => code === "TAG_NO_ITEM")
      .map(({ file, line }) => [file, line]),
    [["wiki/specs/Notes.spec", 4]],
  );
});
