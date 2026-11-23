import assert from "node:assert/strict";
import test from "node:test";

import { cli, json, lint, proposal, repo } from "./wiki-records-fixture.js";

// STATUS_DRIFT, QUESTION_MAYBE_ANSWERED and the seam checks: advisory `wk lint` findings that read
// across records. The fixture clock is 2026-11-22.

const p = (name: string) => `wiki/proposals/2026-11-19-${name}.md`;

const taskWith = (text: string) =>
  [
    "phase P1",
    "title One",
    "tasks",
    "    T1",
    "        title    Build it",
    "        status   open",
    "        priority high",
    "        description",
    `            ${text}`,
    "",
  ].join("\n");

const only = async (root: string, code: string) =>
  (await lint(root)).findings
    .filter((finding) => finding.code === code)
    .map(({ file, line }) => ({ file, line }));

test("SD1 a proposed record a Task says was built, merged or accepted is STATUS_DRIFT", async (t) => {
  const root = await repo(t, {
    [p("built")]: proposal("built", "proposed 2026-11-19", "Body."),
    [p("merged")]: proposal("merged", "merged 2026-11-21", "Body."),
    [p("quiet")]: proposal("quiet", "proposed 2026-11-19", "Body."),
    "wiki/tasks/Road/P1.task": taskWith(
      "Built per @proposal.built and @proposal.merged.",
    ),
    "wiki/plans/Notes.plan": [
      "plan Notes",
      "title   Notes",
      "goal",
      "    Consider @proposal.quiet.",
      "",
      "outcomes",
      "    O1  Done.",
      "",
    ].join("\n"),
  });
  // proposal(): frontmatter and title take 5 lines; `status` is line 3.
  assert.deepEqual(await only(root, "STATUS_DRIFT"), [
    { file: p("built"), line: 3 },
  ]);
});

test("SD2 a proposed record another record supersedes is STATUS_DRIFT", async (t) => {
  const root = await repo(t, {
    [p("old")]: proposal("old", "proposed 2026-11-19", "Body."),
    [p("new")]: proposal("new", "accepted 2026-11-20", "Body.", [
      "supersedes @proposal.old",
    ]),
    [p("older")]: proposal("older", "superseded 2026-11-20", "Body."),
    [p("newer")]: proposal("newer", "accepted 2026-11-20", "Body.", [
      "supersedes @proposal.older",
    ]),
  });
  assert.deepEqual(await only(root, "STATUS_DRIFT"), [
    { file: p("old"), line: 3 },
  ]);
});

test("SD3 a negated or waiting claim is not STATUS_DRIFT", async (t) => {
  const names = ["a", "b", "c", "d", "e", "f", "g"];
  const root = await repo(t, {
    ...Object.fromEntries(
      names.map((name) => [
        p(name),
        proposal(name, "proposed 2026-11-19", "Body."),
      ]),
    ),
    "wiki/tasks/Road/P1.task": [
      "phase P1",
      "title One",
      "tasks",
      "    T1",
      "        title    Build it",
      "        status   open",
      "        priority high",
      "        description",
      "            Not built: @proposal.a waits.",
      "            Never merged @proposal.b.",
      "            @proposal.c is accepted only after the review.",
      "            Accepted once the user signs @proposal.d off, which is pending.",
      "            Unless the review objects, @proposal.e is merged.",
      "            Not built yet. @proposal.f is built.",
      "            @proposal.g is owed before it is merged.",
      "",
    ].join("\n"),
  });
  const found = (await lint(root)).findings.filter(
    ({ code }) => code === "STATUS_DRIFT",
  );
  assert.deepEqual(
    found.map(({ file }) => file),
    [p("c"), p("f")],
    "only a claim with no negation or waiting word in its sentence counts",
  );
});

test("QM1 an open item a newer record links by slug is QUESTION_MAYBE_ANSWERED", async (t) => {
  const root = await repo(t, {
    [p("ask")]: proposal(
      "ask",
      "proposed 2026-11-18",
      [
        "- **Names** [open: 2026-11-18]: which?",
        "- **Colours** [open: 2026-11-18]: which?",
        "- **Done** [answered: user 2026-11-18; A]: settled. See @proposal.later#x.",
        "- **Self** [open: 2026-11-18]: see @#self.",
      ].join("\n"),
    ),
    [p("later")]: proposal(
      "later",
      "proposed 2026-11-20",
      "Answers @proposal.ask#names and @proposal.ask#done.\n\n- **X** [open: 2026-11-20]: none.",
    ),
    [p("earlier")]: proposal(
      "earlier",
      "proposed 2026-11-10",
      "Mentions @proposal.ask#colours.",
    ),
  });
  assert.deepEqual(await only(root, "QUESTION_MAYBE_ANSWERED"), [
    { file: p("ask"), line: 7 },
  ]);
});

test("QM2 a note newer than the open item counts too", async (t) => {
  const root = await repo(t, {
    [p("ask")]: proposal(
      "ask",
      "proposed 2026-11-18",
      "- **Names** [open: 2026-11-18]: which?",
    ),
    "wiki/tasks/Road/Road.log": [
      "log Road",
      "",
      "note 2026-11-21T10:00:00Z",
      "    Settled @proposal.ask#names.",
      "",
    ].join("\n"),
  });
  assert.deepEqual(await only(root, "QUESTION_MAYBE_ANSWERED"), [
    { file: p("ask"), line: 7 },
  ]);
});

test("QM3 a linking line that says the item is unsettled does not count", async (t) => {
  const root = await repo(t, {
    [p("ask")]: proposal(
      "ask",
      "proposed 2026-11-18",
      [
        "- **Names** [open: 2026-11-18]: which?",
        "- **Colours** [open: 2026-11-18]: which?",
        "- **Sizes** [open: 2026-11-18]: which?",
        "- **Fonts** [open: 2026-11-18]: which?",
      ].join("\n"),
    ),
    [p("later")]: proposal(
      "later",
      "proposed 2026-11-20",
      [
        "Waits until @proposal.ask#names is settled.",
        "@proposal.ask#colours is still open here.",
        "The build waits on @proposal.ask#sizes.",
        "Answers @proposal.ask#fonts.",
      ].join("\n"),
    ),
  });
  assert.deepEqual(await only(root, "QUESTION_MAYBE_ANSWERED"), [
    { file: p("ask"), line: 10 },
  ]);
});

const seams = (body: string[]) =>
  proposal("api", "proposed 2026-11-19", body.join("\n"));

test("SM1 a Needs with no matching Offers is SEAM_UNMATCHED; an Offers nothing needs is SEAM_UNUSED (info)", async (t) => {
  const root = await repo(t, {
    [p("api")]: seams([
      "## Seams",
      "",
      "- **Offers** `Parse`: turns text into a model.",
      "- **Offers** `Render`: prints a model.",
    ]),
    [p("ui")]: proposal(
      "ui",
      "proposed 2026-11-19",
      [
        "## Seams",
        "",
        "- **Needs** `Parse` from @proposal.api: reads input.",
        "- **Needs** `Validate` from @proposal.api: checks input.",
        "- **Needs** `Anything` from @proposal.gone: nowhere.",
        "",
        "```",
        "- **Needs** `Fenced` from @proposal.api: ignored.",
        "```",
      ].join("\n"),
    ),
  });
  const { findings } = await lint(root);
  assert.deepEqual(
    findings
      .filter(({ code }) => code === "SEAM_UNMATCHED")
      .map(({ file, line }) => ({ file, line })),
    [
      { file: p("ui"), line: 10 },
      { file: p("ui"), line: 11 },
    ],
  );
  assert.deepEqual(
    findings
      .filter(({ code }) => code === "SEAM_UNUSED")
      .map(({ file, line }) => ({ file, line })),
    [{ file: p("api"), line: 10 }],
  );
  const result = json(await cli(["lint", "--json", "--root", root]));
  const unused = (
    result["findings"] as { code: string; severity?: string }[]
  ).find(({ code }) => code === "SEAM_UNUSED");
  assert.equal(unused?.severity, "info");
  const strict = await cli(["lint", "--strict", "--root", root]);
  assert.equal(strict.status, 1, "an unmatched Needs fails --strict");
});

test("SM2 matched seams and info findings alone leave --strict passing", async (t) => {
  const root = await repo(t, {
    [p("api")]: seams(["- **Offers** `Parse`: a.", "- **Offers** `Spare`: b."]),
    [p("ui")]: proposal(
      "ui",
      "proposed 2026-11-19",
      "- **Needs** `Parse` from @proposal.api: a.",
    ),
  });
  const { findings } = await lint(root);
  assert.deepEqual(
    findings
      .map(({ code }) => code)
      .filter((code) => code !== "RECORD_DESCRIPTION_MISSING"),
    ["SEAM_UNUSED"],
  );
  const strict = await cli(["lint", "--strict", "--root", root]);
  assert.equal(strict.status, 0, "info findings do not fail --strict");
});

test("SM3 a Needs names the whole address; a Needs from a Plan, Task or Spec is its own finding", async (t) => {
  const root = await repo(t, {
    [p("api")]: seams(["- **Offers** `Parse`: a."]),
    [p("ui")]: proposal(
      "ui",
      "proposed 2026-11-19",
      [
        "- **Needs** `Parse` from @proposal.api: a.",
        "- **Needs** `Open` from @plan.Road.O1: an outcome.",
        "- **Needs** `Run` from @task.Road.T1: a Task.",
        "- **Needs** `Law` from @spec.Store: a Spec.",
      ].join("\n"),
    ),
  });
  const { findings } = await lint(root);
  const seam = findings.filter(({ code }) => code.startsWith("SEAM_"));
  assert.deepEqual(
    seam.map(({ code, line }) => ({ code, line })),
    [
      { code: "SEAM_NOT_MARKDOWN", line: 8 },
      { code: "SEAM_NOT_MARKDOWN", line: 9 },
      { code: "SEAM_NOT_MARKDOWN", line: 10 },
    ],
  );
  const messages = (
    json(await cli(["lint", "--json", "--root", root]))["findings"] as {
      code: string;
      message: string;
    }[]
  )
    .filter(({ code }) => code === "SEAM_NOT_MARKDOWN")
    .map(({ message }) => message);
  assert.match(messages[0]!, /@plan\.Road\.O1/);
  assert.match(messages[0]!, /Markdown record/);
});
