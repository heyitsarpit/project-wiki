import assert from "node:assert/strict";
import test from "node:test";

import { allOutput, check, cli, exists, read, repo } from "./wiki-records-fixture.js";

// Section H of wiki/proposals/2026-11-20-wiki-records-tests.md: migration (`wk migrate docs`).

const oldPath = "wiki/proposals/rules-2026-11-20.md";
const newPath = "wiki/proposals/2026-11-20-rules.md";

const oldFile = [
  "# Rules on machines (proposed, 2026-11-19)",
  "",
  "- **Two rule kinds** (the user, 2026-11-20): `invariants` and `turns`.",
  "",
].join("\n");

const run = (root: string, kind: string, flags: readonly string[], paths: readonly string[]) =>
  cli(["migrate", "docs", "--kind", kind, ...flags, ...paths, "--root", root]);

const migrate = (root: string, ...paths: string[]) =>
  run(root, "proposal", [], paths.length === 0 ? ["wiki/proposals"] : paths);

async function migrated(root: string, kind: string, paths: string[]) {
  const result = await run(root, kind, [], paths);
  assert.equal(result.status, 0, allOutput(result));
  return result;
}

test("H1 --dry-run lists the file rename, the frontmatter and the tag rewrites, and writes nothing", async (t) => {
  const root = await repo(t, { [oldPath]: oldFile });

  const result = await run(root, "proposal", ["--dry-run"], ["wiki/proposals"]);
  assert.equal(result.status, 0, allOutput(result));
  assert.ok(result.stdout.includes("2026-11-20-rules"), result.stdout);
  assert.ok(result.stdout.includes("proposal rules"), result.stdout);
  assert.ok(result.stdout.includes("status proposed 2026-11-19"), result.stdout);
  assert.ok(result.stdout.includes("[decided: user 2026-11-20]"), result.stdout);
  assert.equal(await read(root, oldPath), oldFile);
  assert.equal(await exists(root, newPath), false);
});

test("H2 a dated-suffix file is renamed to a dated prefix and gets frontmatter from its title parenthetical", async (t) => {
  const root = await repo(t, {
    [oldPath]: "# Rules on machines (proposed, 2026-11-19)\n\nSome text.\n",
  });

  await migrated(root, "proposal", ["wiki/proposals"]);
  assert.equal(await exists(root, oldPath), false);
  assert.equal(
    await read(root, newPath),
    "---\nproposal rules\nstatus proposed 2026-11-19\n---\n# Rules on machines\n\nSome text.\n",
  );
});

test("H3 a parenthetical user decision marker becomes a decided tag", async (t) => {
  const root = await repo(t, { [oldPath]: oldFile });

  await migrated(root, "proposal", ["wiki/proposals"]);
  assert.equal(
    await read(root, newPath),
    [
      "---",
      "proposal rules",
      "status proposed 2026-11-19",
      "---",
      "# Rules on machines",
      "",
      "- **Two rule kinds** [decided: user 2026-11-20]: `invariants` and `turns`.",
      "",
    ].join("\n"),
  );
});

test("H4 a Decision (agent, date) lead-in in a .log note becomes a decided tag, keeping Why: and Reverse:, and check passes", async (t) => {
  const logPath = "wiki/tasks/Road/Road.log";
  const root = await repo(t, {
    [logPath]: [
      "log Road",
      "",
      "note 2026-11-09T04:02:00Z",
      "    Decision (agent, 2026-11-09): Retry GET only.",
      "    Why: a POST can charge twice.",
      "    Reverse: retry every request again.",
      "",
    ].join("\n"),
  });

  await migrated(root, "proposal", ["wiki/tasks"]);
  const after = await read(root, logPath);
  assert.ok(after.includes("[decided: agent 2026-11-09] Retry GET only."), after);
  assert.ok(after.includes("Why: a POST can charge twice."), after);
  assert.ok(after.includes("Reverse: retry every request again."), after);
  assert.ok(!after.includes("Decision (agent"), after);
  assert.deepEqual((await check(root)).codes, []);
});

test("H5 code: path links to a migrated document become @kind.name in .task, .log, .plan and .md files", async (t) => {
  const link = `code:${oldPath}`;
  const logPath = "wiki/tasks/Road/Road.log";
  const root = await repo(t, {
    [oldPath]: oldFile,
    "wiki/proposals/other-2026-11-18.md": `# Other (proposed, 2026-11-18)\n\nSee ${link}, and more.\n`,
    "wiki/plans/Road.plan": `plan Road\ntitle   Road\ngoal\n    Ship the road. See ${link}.\n\noutcomes\n    O1  The road is open.\n`,
    [logPath]: `log Road\n\nnote 2026-11-09T04:02:00Z\n    See ${link}.\n`,
    "wiki/tasks/Road/epic.task": `epic         Road\ntitle        Road\nstatus       active\ndescription\n    From ${link}.\n`,
  });

  await migrated(root, "proposal", ["wiki/proposals", "wiki/tasks", "wiki/plans"]);
  for (const file of [
    "wiki/plans/Road.plan",
    logPath,
    "wiki/tasks/Road/epic.task",
    "wiki/proposals/2026-11-18-other.md",
  ]) {
    const after = await read(root, file);
    assert.ok(after.includes("@proposal.rules"), `${file}: ${after}`);
    assert.ok(!after.includes(link), `${file}: ${after}`);
  }
  assert.deepEqual((await check(root)).codes, []);
});

test("H6 a line it cannot convert is reported with file and line, left unchanged, and check passes", async (t) => {
  const stuck = "**Status (2026-11-20):** acted on: the plan.";
  const root = await repo(t, {
    [oldPath]: ["# Rules on machines (proposed, 2026-11-19)", "", "Some text.", "", stuck, ""].join(
      "\n",
    ),
  });

  const result = await migrated(root, "proposal", ["wiki/proposals"]);
  assert.match(allOutput(result), /(rules-2026-11-20|2026-11-20-rules)\.md:\d+/);
  assert.ok((await read(root, newPath)).includes(`\n${stuck}\n`));
  assert.deepEqual((await check(root)).codes, []);
});

test("H7 title spellings give the first status; other parentheticals stay in the H1", async (t) => {
  const rows = [
    ["alpha-2026-11-10", "# Alpha (proposed, 2026-11-19)", "2026-11-10-alpha", "proposed 2026-11-19", "# Alpha"],
    ["beta-2026-11-10", "# Beta (2026-11-19, proposed)", "2026-11-10-beta", "proposed 2026-11-19", "# Beta"],
    ["gamma-2026-11-10", "# Gamma (accepted, 2026-11-19)", "2026-11-10-gamma", "accepted 2026-11-19", "# Gamma"],
    ["delta-2026-11-12", "# Delta (proposed)", "2026-11-12-delta", "proposed 2026-11-12", "# Delta"],
    ["epsilon-2026-11-13", "# Epsilon", "2026-11-13-epsilon", "proposed 2026-11-13", "# Epsilon"],
    ["zeta-2026-11-14", "# Zeta (in words)", "2026-11-14-zeta", "proposed 2026-11-14", "# Zeta (in words)"],
  ] as const;
  const root = await repo(t, {
    ...Object.fromEntries(
      rows.map(([file, title]) => [`wiki/proposals/${file}.md`, `${title}\n\nText.\n`]),
    ),
    "wiki/proposals/eta-2026-11-15.md": "# Eta (2026-11-17, proposed, ideas only)\n\nText.\n",
    "wiki/pages/T58-store.md": "# Store (T58, 2026-11-20)\n\nText.\n",
  });

  await migrated(root, "proposal", ["wiki/proposals"]);
  for (const [, , file, status, heading] of rows) {
    const name = file.slice("2026-11-10-".length);
    assert.equal(
      await read(root, `wiki/proposals/${file}.md`),
      `---\nproposal ${name}\nstatus ${status}\n---\n${heading}\n\nText.\n`,
    );
  }
  const eta = await read(root, "wiki/proposals/2026-11-15-eta.md");
  assert.ok(eta.startsWith("---\nproposal eta\nstatus proposed 2026-11-17\n---\n# Eta"), eta);
  const heading = eta.split("\n").find((line) => line.startsWith("# ")) ?? "";
  assert.ok(heading.includes("ideas only") && !heading.includes("proposed"), heading);

  await migrated(root, "page", ["wiki/pages"]);
  assert.equal(
    await read(root, "wiki/pages/T58-store.md"),
    "---\npage T58-store\n---\n# Store (T58, 2026-11-20)\n\nText.\n",
  );
});

test("H8 a Status line that reads adopted as with links becomes a merged step and is removed", async (t) => {
  const root = await repo(t, {
    [oldPath]: [
      "# Rules on machines (proposed, 2026-11-19)",
      "",
      "**Status (2026-11-20):** acted on: adopted as @task.Road.T1. The text below is prior art.",
      "",
      "Body.",
      "",
    ].join("\n"),
  });

  await migrated(root, "proposal", ["wiki/proposals"]);
  const after = await read(root, newPath);
  assert.ok(
    after.startsWith(
      "---\nproposal rules\nstatus merged 2026-11-20 [@task.Road.T1]\n    proposed 2026-11-19\n---\n# Rules on machines\n",
    ),
    after,
  );
  assert.ok(!after.includes("Status ("), after);
  assert.ok(after.includes("Body."), after);
  assert.deepEqual((await check(root)).codes, []);
});

test("H9 superseded by a named file marks the old one superseded and gives the successor supersedes", async (t) => {
  const root = await repo(t, {
    "wiki/proposals/rules-2026-11-18.md": [
      "# Rules (proposed, 2026-11-18)",
      "",
      "**Status (2026-11-20):** acted on: superseded by rules-revised.",
      "",
    ].join("\n"),
    "wiki/proposals/rules-revised-2026-11-19.md": "# Revised (proposed, 2026-11-19)\n\nText.\n",
  });

  await migrated(root, "proposal", ["wiki/proposals"]);
  const old = await read(root, "wiki/proposals/2026-11-18-rules.md");
  assert.ok(
    old.startsWith("---\nproposal rules\nstatus superseded 2026-11-20\n    proposed 2026-11-18\n---\n"),
    old,
  );
  const successor = await read(root, "wiki/proposals/2026-11-19-rules-revised.md");
  assert.ok(
    successor.startsWith(
      "---\nproposal rules-revised\nstatus proposed 2026-11-19\nsupersedes @proposal.rules\n---\n",
    ),
    successor,
  );
  assert.deepEqual((await check(root)).codes, []);
});

test("H10 a convention with a Status: body line gets no frontmatter status; the line stays", async (t) => {
  const path = "wiki/conventions/fixtures.md";
  const root = await repo(t, {
    [path]: "# Fixtures\n\nStatus: accepted by the user (2026-11-18); partly built.\n\nBody.\n",
  });

  await migrated(root, "convention", ["wiki/conventions"]);
  assert.equal(
    await read(root, path),
    "---\nconvention fixtures\n---\n# Fixtures\n\nStatus: accepted by the user (2026-11-18); partly built.\n\nBody.\n",
  );
  assert.deepEqual((await check(root)).codes, []);
});

test("H11 decision spellings: convertible ones become tags, the rest are reported and unchanged", async (t) => {
  const decisions = "wiki/proposals/decisions-2026-11-20.md";
  const logPath = "wiki/tasks/Road/Road.log";
  const root = await repo(t, {
    [decisions]: [
      "# Decisions (proposed, 2026-11-20)",
      "",
      "- **Alpha** (the user, 2026-11-20): x.",
      "- **Beta** (user, 2026-11-20): x.",
      "- **Gamma** (agent, 2026-11-20): x. Why: w. Reverse: r.",
      "- **Delta** (agent: building lead, 2026-11-15): x. Why: w. Reverse: r.",
      "- **Epsilon** (orchestrator, delegated by the user, 2026-11-20): x. Why: w. Reverse: r.",
      "- **Zeta** (the user, 2026-11-20: Q4 A): x.",
      "- **Eta** (agent, 2026-11-20): no labels.",
      "- **Theta** (the user): undated.",
      "- **Iota** (the user, someday): odd.",
      "- plain bullet (the user, 2026-11-20): no bold term.",
      "",
      "Prose that mentions Decision (agent) in the middle of a sentence.",
      "",
    ].join("\n"),
    [logPath]: [
      "log Road",
      "",
      "note 2026-11-09T04:02:00Z",
      "    Decision (agent, 2026-11-09): One. Why: a. Reverse: b.",
      "    Decision (agent, 2026-11-09): Two. Why: c. Reverse: d.",
      "",
    ].join("\n"),
  });

  const result = await migrated(root, "proposal", ["wiki/proposals", "wiki/tasks"]);
  const after = await read(root, "wiki/proposals/2026-11-20-decisions.md");
  for (const converted of [
    "- **Alpha** [decided: user 2026-11-20]: x.",
    "- **Beta** [decided: user 2026-11-20]: x.",
    "- **Gamma** [decided: agent 2026-11-20]: x. Why: w. Reverse: r.",
    "- **Delta** [decided: agent building lead 2026-11-15]: x. Why: w. Reverse: r.",
    "- **Zeta** [decided: user 2026-11-20; Q4 A]: x.",
  ]) {
    assert.ok(after.includes(`\n${converted}\n`), `${converted} in:\n${after}`);
  }
  assert.match(after, /\*\*Epsilon\*\* \[decided: agent[^\]]*2026-11-20\]/);
  for (const kept of [
    "- **Eta** (agent, 2026-11-20): no labels.",
    "- **Theta** (the user): undated.",
    "- **Iota** (the user, someday): odd.",
    "- plain bullet (the user, 2026-11-20): no bold term.",
    "Prose that mentions Decision (agent) in the middle of a sentence.",
  ]) {
    assert.ok(after.includes(`\n${kept}\n`), `${kept} in:\n${after}`);
  }
  const reports = allOutput(result).match(/(decisions-2026-11-20|2026-11-20-decisions)\.md:\d+/g) ?? [];
  assert.ok(reports.length >= 4, allOutput(result));
  assert.match(allOutput(result), /Road\.log:[45]/);
  const log = await read(root, logPath);
  assert.equal(log.split("Decision (agent, 2026-11-09)").length - 1, 2, log);
  assert.deepEqual((await check(root)).codes, []);
});

test("H12 relative Markdown links to a renamed file are rewritten; a link to a missing file is reported", async (t) => {
  const root = await repo(t, {
    [oldPath]: oldFile,
    "wiki/proposals/other-2026-11-18.md": [
      "# Other (proposed, 2026-11-18)",
      "",
      "See [rules](rules-2026-11-20.md) and [gone](missing-2026-11-01.md).",
      "",
    ].join("\n"),
  });

  const result = await migrated(root, "proposal", ["wiki/proposals"]);
  const after = await read(root, "wiki/proposals/2026-11-18-other.md");
  assert.ok(after.includes("[rules](2026-11-20-rules.md)"), after);
  assert.ok(after.includes("[gone](missing-2026-11-01.md)"), after);
  assert.ok(allOutput(result).includes("missing-2026-11-01.md"), allOutput(result));
});

test("H13 a second run changes nothing, frontmatter files are skipped, and a duplicate name is reported, not written", async (t) => {
  const done = "---\nproposal done\nstatus proposed 2026-11-19\n---\n# Done\n";
  const root = await repo(t, {
    [oldPath]: oldFile,
    "wiki/proposals/2026-11-19-done.md": done,
    "wiki/a/README.md": "# A\n",
    "wiki/b/README.md": "# B\n",
  });

  await migrated(root, "proposal", ["wiki/proposals"]);
  const once = await read(root, newPath);
  const second = await migrated(root, "proposal", ["wiki/proposals"]);
  assert.equal(await read(root, newPath), once);
  assert.equal(await read(root, "wiki/proposals/2026-11-19-done.md"), done);
  assert.equal(await exists(root, oldPath), false);
  assert.equal(second.status, 0);

  const duplicate = await migrated(root, "page", ["wiki/a", "wiki/b"]);
  assert.equal(await read(root, "wiki/a/README.md"), "# A\n");
  assert.equal(await read(root, "wiki/b/README.md"), "# B\n");
  assert.ok(allOutput(duplicate).includes("wiki/a/README.md"), allOutput(duplicate));
  assert.ok(allOutput(duplicate).includes("wiki/b/README.md"), allOutput(duplicate));
});

test("H14 a file with its date in the middle of the name is reported, not renamed", async (t) => {
  const path = "wiki/proposals/test-strategy-2026-11-18-r2.md";
  const root = await repo(t, { [path]: "# Strategy\n\nText.\n" });

  const result = await migrated(root, "proposal", ["wiki/proposals"]);
  assert.equal(await read(root, path), "# Strategy\n\nText.\n");
  assert.ok(allOutput(result).includes("test-strategy-2026-11-18-r2.md"), allOutput(result));
  assert.deepEqual((await check(root)).codes, []);
});

test("H15 after migrating small copies of real shapes, check passes", async (t) => {
  const proposals = "wiki/plans/flow/references/proposals";
  const root = await repo(t, {
    [`${proposals}/test-system-2026-11-15.md`]: "# Test system (2026-11-15)\n\nBody.\n",
    [`${proposals}/test-tooling-reuse-2026-11-15.md`]: [
      "# One set of tools: Story, Fake, inspection and the CLI (2026-11-15)",
      "",
      '**Status: accepted (the user, 2026-11-15: "all agreed").** Every question in section 6 is decided as its',
      "recommendation: Q1 A, Q2 A.",
      "",
      `**Supersedes** in code:${proposals}/test-system-2026-11-15.md: section 2's "Three tools".`,
      "",
      "1. **Names:** `ring` or `entry`? (the user, 2026-11-15)",
      "",
    ].join("\n"),
    [`${proposals}/replan-2026-11-18.md`]: [
      "# Re-plan of the Road Epic after T20 (2026-11-18, proposed)",
      "",
      "**Status (2026-11-20):** acted on: adopted as the Road Epic's phases and order (code:wiki/tasks/Road/epic.task). The text",
      "below is prior art.",
      "",
      "**Bottom line:** rebuild the trust work in this order (all **proposed**):",
      "",
    ].join("\n"),
    [`${proposals}/alchemy-adoption-2026-11-19.md`]: [
      "# Alchemy adoption (2026-11-19)",
      "",
      "**Status (2026-11-20):** acted on: ideas 1 and 2 adopted as @task.Road.T1 (the user, 2026-11-19); the rest not adopted.",
      "",
    ].join("\n"),
    [`${proposals}/housekeeping-decisions-2026-11-16.md`]: [
      "# Housekeeping decisions (2026-11-16)",
      "",
      "**Status (2026-11-20, decided by the orchestrator, delegated by the user):** Q1 to Q9 settled: D1, D5.",
      "",
    ].join("\n"),
    "wiki/plans/flow/references/pages/T58-store.md": "# Store in real browsers (T58, 2026-11-20)\n\n**Bottom line:** storage.\n",
    "wiki/conventions/README.md": "# Conventions\n\nRead these first.\n",
    "wiki/conventions/boundaries.md":
      "# Boundaries\n\nStatus: accepted by the user (2026-11-18); partly built. Built (@task.Road.T1): `entry`.\n",
  });

  await migrated(root, "proposal", [proposals]);
  await migrated(root, "page", ["wiki/plans/flow/references/pages"]);
  await migrated(root, "convention", ["wiki/conventions"]);
  const result = await check(root);
  assert.deepEqual([result.status, result.codes], [0, []]);
});

// Trial round (real-wiki run): items 8, 10, 11 and 15 of wiki/proposals/2026-11-20-wiki-records-tests.md.

const acted = (title: string, sentence: string, ...more: string[]): string =>
  [`# ${title} (2026-11-10)`, "", `**Status (2026-11-20):** acted on: ${sentence}`, ...more, "", "Body.", ""].join("\n");

const header = (name: string, ...steps: string[]): string =>
  ["---", `proposal ${name}`, ...steps, "---", ""].join("\n");

test("T8 acted-on sentences: decided in, merged as, built by, applied for, adopted as with two links, accepted as with a user date, superseded by an old stem", async (t) => {
  const root = await repo(t, {
    "wiki/proposals/a-2026-11-10.md": acted("A", "decided in @task.Road.T1."),
    "wiki/proposals/b-2026-11-10.md": acted("B", "merged as @plan.Road.O1. The text below is prior art."),
    "wiki/proposals/c-2026-11-10.md": acted("C", "built by @task.Road.T1."),
    "wiki/proposals/d-2026-11-10.md": acted("D", "applied for the decisions in @task.Road.T1."),
    "wiki/proposals/e-2026-11-10.md": acted(
      "E",
      "adopted as the Road phases and order (code:wiki/tasks/Road/epic.task or @task.Road.T1).",
    ),
    "wiki/proposals/f-2026-11-10.md": acted(
      "F",
      "accepted as Owners (the user, 2026-11-19); built by @task.Road.T1,",
      "merged as @plan.Road.O1. The text below is prior art.",
    ),
    "wiki/proposals/g-2026-11-10.md": acted("G", "applied for the decisions in a-2026-11-10.md."),
    "wiki/proposals/h-2026-11-10.md": acted("H", "the plan nobody reads."),
  });

  const result = await migrated(root, "proposal", ["wiki/proposals"]);
  const expected: [string, string[]][] = [
    ["a", ["status merged 2026-11-20 [@task.Road.T1]"]],
    ["b", ["status merged 2026-11-20 [@plan.Road.O1]"]],
    ["c", ["status merged 2026-11-20 [@task.Road.T1]"]],
    ["d", ["status merged 2026-11-20 [@task.Road.T1]"]],
    ["e", ["status merged 2026-11-20 [code:wiki/tasks/Road/epic.task, @task.Road.T1]"]],
    [
      "f",
      [
        "status merged 2026-11-20 [@task.Road.T1, @plan.Road.O1]",
        "    accepted user 2026-11-19",
      ],
    ],
    ["g", ["status merged 2026-11-20 [@proposal.a]"]],
  ];
  for (const [name, steps] of expected) {
    const after = await read(root, `wiki/proposals/2026-11-10-${name}.md`);
    assert.ok(
      after.startsWith(header(name, ...steps, "    proposed 2026-11-10")),
      `${name}:\n${after}`,
    );
    assert.ok(!after.includes("Status ("), `${name}: the Status line is removed`);
  }
  const unread = await read(root, "wiki/proposals/2026-11-10-h.md");
  assert.ok(unread.includes("**Status (2026-11-20):** acted on: the plan nobody reads."), unread);
  assert.ok(allOutput(result).includes("the plan nobody reads"), "the report quotes the sentence");
  assert.deepEqual((await check(root)).codes, []);

  const stem = await repo(t, {
    "wiki/proposals/rules-2026-11-18.md": acted("Rules", "superseded by rules-revised-2026-11-19.").replace(
      "(2026-11-10)",
      "(2026-11-18)",
    ),
    "wiki/proposals/2026-11-19-rules-revised.md": "---\nproposal rules-revised\nstatus proposed 2026-11-19\n---\n# Revised\n",
  });
  await migrated(stem, "proposal", ["wiki/proposals"]);
  const old = await read(stem, "wiki/proposals/2026-11-18-rules.md");
  assert.ok(old.startsWith(header("rules", "status superseded 2026-11-20", "    proposed 2026-11-18")), old);
  assert.ok(
    (await read(stem, "wiki/proposals/2026-11-19-rules-revised.md")).includes("supersedes @proposal.rules\n"),
    "the successor supersedes the old record",
  );
  assert.deepEqual((await check(stem)).codes, []);
});

test("T10 a marker with detail converts, a bold block marker and a bad date are reported with what could not be read", async (t) => {
  const decisions = "wiki/proposals/decisions-2026-11-20.md";
  const root = await repo(t, {
    [decisions]: [
      "# Decisions (proposed, 2026-11-20)",
      "",
      "- **Alpha** (the user, 2026-11-19, Q16 B; built by @task.Road.T1): x.",
      "- **Iota** (the user, someday): odd.",
      "",
      "**Decided (the user, 2026-11-17):**",
      "- sixteen fixtures.",
      "",
    ].join("\n"),
  });

  const result = await migrated(root, "proposal", ["wiki/proposals"]);
  const after = await read(root, "wiki/proposals/2026-11-20-decisions.md");
  assert.ok(
    after.includes("\n- **Alpha** [decided: user 2026-11-19; Q16 B; built by @task.Road.T1]: x.\n"),
    after,
  );
  assert.ok(after.includes("\n**Decided (the user, 2026-11-17):**\n"), "the block marker stays");
  const out = allOutput(result);
  assert.ok(out.includes('"someday"'), out);
  const block = after.split("\n").findIndex((line) => line.startsWith("**Decided (")) + 1;
  assert.match(out, new RegExp(`2026-11-20-decisions\\.md:${block}\\b.*block`), out);
  assert.deepEqual((await check(root)).codes, []);
});

test("T11 migration formats the files it changed, and only those", async (t) => {
  const table = ["", "|a|b|", "|-|-|", "|1|2|", ""].join("\n");
  const long = "    See code:" + oldPath + " and the text that fills this line up to nearly the whole wideeee";
  assert.equal(long.length, 112, "the next word does not fit on the line before the link is shortened");
  const root = await repo(t, {
    [oldPath]: `# Rules on machines (proposed, 2026-11-19)\n${table}`,
    "wiki/notes/messy.md": `# Messy\n${table}`,
    "wiki/plans/Road.plan": `plan Road\ntitle   Road\ngoal\n${long}\n    continues here.\n\noutcomes\n    O1  The road is open.\n`,
  });

  await migrated(root, "proposal", ["wiki/proposals", "wiki/plans"]);
  const formatted = await cli(["format", "--check", "--json", "--root", root]);
  const files = JSON.parse(formatted.stdout).files as string[];
  assert.deepEqual(files, ["wiki/notes/messy.md"]);
  assert.ok((await read(root, "wiki/plans/Road.plan")).includes("@proposal.rules and the text"));
});

test("T15h migration reports plain-text mentions of a renamed file's old path", async (t) => {
  const root = await repo(t, {
    [oldPath]: oldFile,
    "wiki/proposals/other-2026-11-18.md": `# Other (proposed, 2026-11-18)\n\nSee ${oldPath} for more.\n`,
    "wiki/notes/plain.md": `# Plain\n\nRead ${oldPath}.\n\nA code link: code:${oldPath}\n`,
  });

  const result = await migrated(root, "proposal", ["wiki/proposals", "wiki/notes"]);
  const out = allOutput(result);
  assert.match(out, /2026-11-18-other\.md:\d+.*old path/);
  assert.match(out, /wiki\/notes\/plain\.md:3.*old path/);
  assert.ok(!/plain\.md:5/.test(out), "the code: link is rewritten, not reported");
  assert.deepEqual((await check(root)).codes, []);
});

test("T21 a file named only by a date is reported as having no name", async (t) => {
  const path = "wiki/proposals/-2026-11-20.md";
  const root = await repo(t, { [path]: "# Strategy\n\nText.\n" });

  const result = await migrate(root);
  assert.equal(await read(root, path), "# Strategy\n\nText.\n");
  assert.ok(allOutput(result).includes("has no name"), allOutput(result));
  assert.ok(!allOutput(result).includes("in the middle"), allOutput(result));
});
