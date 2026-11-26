import assert from "node:assert/strict";
import test from "node:test";

import {
  allOutput,
  check,
  cli,
  json,
  lint,
  proposal,
  read,
  repo,
} from "./wiki-records-fixture.js";

// Section F of wiki/proposals/2026-11-20-wiki-records-tests.md: lint and format.

const path = "wiki/proposals/2026-11-19-rules.md";

test("F1 lint reports TAG_NEAR_MISS for a malformed tag and nothing for a valid one", async (t) => {
  // proposal(): lines 1-6 are frontmatter, title and a blank; the body starts on line 7.
  const root = await repo(t, {
    [path]: proposal(
      "rules",
      "proposed 2026-11-19",
      [
        "- **Valid** [decided: user 2026-11-20]: fine.",
        "- **Colon missing** [decided user 2026-11-20]: near miss.",
        "- **Bad date shape** [decided: user 20-11-2026]: near miss.",
      ].join("\n"),
    ),
  });

  const { findings } = await lint(root);
  assert.deepEqual(
    findings
      .filter(({ code }) => code === "TAG_NEAR_MISS")
      .map(({ file, line }) => ({ file, line })),
    [
      { file: path, line: 8 },
      { file: path, line: 9 },
    ],
  );
});

test("F2 lint reports DECISION_LEAD_IN for the old Decision (agent, date): paragraph", async (t) => {
  const root = await repo(t, {
    [path]: proposal(
      "rules",
      "proposed 2026-11-19",
      "Decision (agent, 2026-11-09): retry GET only.\nWhy: a POST can charge twice.\nReverse: retry all.",
    ),
  });

  const { findings } = await lint(root);
  assert.deepEqual(
    findings
      .filter(({ code }) => code === "DECISION_LEAD_IN")
      .map(({ file, line }) => ({ file, line })),
    [{ file: path, line: 7 }],
  );
});

test("F3 lint reports STATUS_ITEMS_MISMATCH when every item is accepted or decided and the document is proposed", async (t) => {
  const root = await repo(t, {
    "wiki/proposals/2026-11-19-rules.md": proposal(
      "rules",
      "proposed 2026-11-19",
      [
        "- **One** [accepted: user 2026-11-20]: a.",
        "- **Two** [decided: user 2026-11-20]: b.",
      ].join("\n"),
    ),
    "wiki/proposals/2026-11-19-mixed.md": proposal(
      "mixed",
      "proposed 2026-11-19",
      [
        "- **One** [accepted: user 2026-11-20]: a.",
        "- **Two** [open: 2026-11-20]: b.",
      ].join("\n"),
    ),
  });

  const { findings } = await lint(root);
  assert.deepEqual(
    findings
      .filter(({ code }) => code === "STATUS_ITEMS_MISMATCH")
      .map(({ file }) => file),
    ["wiki/proposals/2026-11-19-rules.md"],
  );
});

test("F4 format --write normalises frontmatter spacing and tag spelling; --check reports the diff first", async (t) => {
  const messy = [
    "---",
    "proposal   rules",
    "status accepted user 2026-11-20",
    "  proposed 2026-11-19",
    "---",
    "# Rules on machines",
    "",
    "- **Two rule kinds** [ decided:user  2026-11-20 ]: text.",
    "",
  ].join("\n");
  const canonical = [
    "---",
    "proposal rules",
    "status accepted user 2026-11-20",
    "    proposed 2026-11-19",
    "---",
    "# Rules on machines",
    "",
    "- **Two rule kinds** [decided: user 2026-11-20]: text.",
    "",
  ].join("\n");
  const root = await repo(t, { [path]: messy });

  const reported = await cli(["format", "--check", "--json", "--root", root]);
  assert.equal(reported.status, 1, allOutput(reported));
  assert.ok(
    ((json(reported)["files"] ?? []) as string[]).includes(path),
    reported.stdout,
  );
  assert.equal(await read(root, path), messy, "--check writes nothing");

  const written = await cli(["format", "--write", "--root", root]);
  assert.equal(written.status, 0, allOutput(written));
  assert.equal(await read(root, path), canonical);

  const again = await cli(["format", "--write", "--root", root]);
  assert.equal(again.status, 0, allOutput(again));
  assert.equal(await read(root, path), canonical);
  const clean = await cli(["format", "--check", "--json", "--root", root]);
  assert.equal(clean.status, 0, allOutput(clean));
  assert.ok(!((json(clean)["files"] ?? []) as string[]).includes(path), clean.stdout);
});

test("F5 format --write leaves tag-like text in spans, fences and tables, and files without frontmatter, byte-identical", async (t) => {
  const keep = [
    "# Keep",
    "",
    "Span `[ decided:user  2026-11-20 ]` stays.",
    "",
    "```text",
    "[ decided:user  2026-11-20 ]",
    "```",
    "",
    "| a   | b   |",
    "| --- | --- |",
    "| 1   | 2   |",
    "",
  ];
  const messy = ["---", "proposal   rules", "status proposed 2026-11-19", "---", ...keep].join("\n");
  const plain = keep.join("\n");
  const root = await repo(t, { [path]: messy, "wiki/notes/plain.md": plain });

  const written = await cli(["format", "--write", "--root", root]);
  assert.equal(written.status, 0, allOutput(written));
  assert.equal(
    await read(root, path),
    ["---", "proposal rules", "status proposed 2026-11-19", "---", ...keep].join("\n"),
  );
  assert.equal(await read(root, "wiki/notes/plain.md"), plain);
});

// Trial round (real-wiki run): item 9 of wiki/proposals/2026-11-20-wiki-records-tests.md.

test("T9 lint reports STATUS_IN_BODY for a Status (date) line left in a record body", async (t) => {
  const root = await repo(t, {
    [path]: proposal(
      "rules",
      "proposed 2026-11-19",
      [
        "**Status (2026-11-20):** acted on: the plan.",
        "",
        "```text",
        "**Status (2026-11-20):** in a fence.",
        "```",
        "",
        "Plain text mentioning **Status** is fine.",
      ].join("\n"),
    ),
  });

  const { findings } = await lint(root);
  assert.deepEqual(
    findings
      .filter(({ code }) => code === "STATUS_IN_BODY")
      .map(({ file, line }) => ({ file, line })),
    [{ file: path, line: 7 }],
  );
});

test("format keeps bracketed tags and Reopen if: unbroken across .task, .plan, .spec and .md and passes check and lint", async (t) => {
  const padding = "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november";
  const decidedTag = "[decided: user 2026-11-26]";
  const deferredTag = "[deferred: user 2026-11-26]";
  const reopen = "Reopen if:";
  const specPath = "wiki/specs/Tags.spec";
  const taskPath = "wiki/tasks/Road/P1.task";
  const planPath = "wiki/plans/Road.plan";
  const mdPath = "wiki/proposals/2026-11-26-tags.md";
  const root = await repo(t, {
    [specPath]: [
      "spec Tags",
      "status    proposed",
      "basis     tag wrapping",
      "location  wiki/specs/Tags.spec",
      "",
      "requirements",
      "    R1  Keep decided tag unbroken",
      "        source  prose tags",
      `        must    - **Spec rule** ${decidedTag}: ${padding} kept on one line.`,
      "",
      "    R2  Keep deferred tag and reopen label unbroken",
      "        source  prose tags",
      `        must    - **Spec defer** ${deferredTag}: later. ${padding} ${reopen} a real app selects many rows at once.`,
      "",
      "open",
      "    Q1  verify tag wrapping",
      "",
      "owner TagFormatter",
      "    lifetime  one format pass",
      "    state     current lines",
      "",
      "    invariants",
      "        I1  tags stay on one line [@R1]",
      "",
      "coverage",
      "    @R1   enforced_by [@I1]   open_by [@Q1]",
      "    @R2   enforced_by [@I1]   open_by [@Q1]",
      "",
      "attacks",
      "    A1  broken tag",
      "        blocked_by  formatter wrap",
      "",
    ].join("\n"),
    [taskPath]: [
      "phase P1",
      "title One",
      "tasks",
      "    T1",
      "        title    Build it",
      "        status   open",
      "        priority high",
      "        description",
      `            - **Task decision** ${padding} ${decidedTag}: kept together on one line.`,
      `            - **Task deferral** ${padding} ${deferredTag}: later. ${padding} ${reopen} a real app selects many rows.`,
      "",
    ].join("\n"),
    [planPath]: [
      "plan Road",
      "title   Road",
      "goal",
      `    - **Plan goal** ${padding} ${decidedTag}: kept together on one line.`,
      "",
      "outcomes",
      "    O1  The road is open.",
      `        - **Plan deferral** ${padding} ${deferredTag}: later. ${padding} ${reopen} a real app selects many rows.`,
      "",
    ].join("\n"),
    [mdPath]: proposal(
      "tags",
      "proposed 2026-11-26",
      [
        `- **Markdown decision** ${padding} [ decided:  user  2026-11-26 ]: kept intact and canonicalised.`,
        `- **Markdown deferral** ${padding} [ deferred: user  2026-11-26 ]: later. ${reopen} a real app selects many rows.`,
        "- **Nested bracket** [outer [decided: user 2026-11-26]]: keep outer text.",
      ].join("\n"),
      ["description Keep tags intact."],
    ),
  });

  const written = await cli(["format", "--write", "--root", root]);
  assert.equal(written.status, 0, allOutput(written));

  for (const filePath of [specPath, taskPath, planPath]) {
    const content = await read(root, filePath);
    const lines = content.split("\n");
    assert.ok(lines.every((line) => line.length <= 120), `${filePath}:\n${content}`);
    assert.ok(content.includes(decidedTag), `${filePath} missing ${decidedTag}:\n${content}`);
    assert.ok(content.includes(deferredTag), `${filePath} missing ${deferredTag}:\n${content}`);
    assert.ok(content.includes(reopen), `${filePath} missing ${reopen}:\n${content}`);
  }

  const mdContent = await read(root, mdPath);
  assert.ok(mdContent.includes(decidedTag), mdContent);
  assert.ok(mdContent.includes(deferredTag), mdContent);
  assert.ok(mdContent.includes("[outer [decided: user 2026-11-26]]"), mdContent);

  assert.equal((await cli(["format", "--check", "--root", root])).status, 0);
  const checked = await check(root);
  assert.deepEqual(checked.codes, [], JSON.stringify(checked.diagnostics));
  const linted = await lint(root);
  assert.deepEqual(
    linted.findings.filter(({ code }) =>
      ["LINE_TOO_LONG", "TAG_NEAR_MISS", "TAG_NO_ITEM"].includes(code),
    ),
    [],
  );
});
