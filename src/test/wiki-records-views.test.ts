import assert from "node:assert/strict";
import test from "node:test";

import {
  allOutput,
  bare,
  cli,
  errorCode,
  item,
  json,
  lint,
  listItems,
  proposal,
  record,
  records,
  repo,
  type Json,
} from "./wiki-records-fixture.js";

// Section D of wiki/proposals/2026-11-20-wiki-records-tests.md: views.

const ok = (result: { status: number; stdout: string; stderr: string }) => {
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result.stdout;
};

const lineWith = (text: string, needle: string): string => {
  const line = text.split("\n").find((candidate) => candidate.includes(needle));
  assert.ok(line !== undefined, `no line with ${needle} in:\n${text}`);
  return line;
};

/** The addresses `status --decisions ... --json` lists, sorted. */
async function decisions(root: string, ...extra: string[]): Promise<string[]> {
  const result = await cli(["status", "--decisions", ...extra, "--json", "--root", root]);
  ok(result);
  return (json(result)["decisions"] as Json[])
    .map((entry) => entry["address"] as string)
    .sort();
}

test("D1 status counts agent decisions from tags in .md, .log and .task, and the older lead-in", async (t) => {
  const root = await repo(t, {
    "wiki/proposals/2026-11-19-rules.md": proposal(
      "rules",
      "proposed 2026-11-19",
      [
        "**Alpha md** [decided: agent builder 2026-11-18]. Why: w1. Reverse: r1.",
        "",
        "**User call** [decided: user 2026-11-20]: USERMARKER.",
      ].join("\n"),
    ),
    "wiki/tasks/Road/Road.log": [
      "log Road",
      "",
      "note 2026-11-09T04:02:00Z",
      "    [decided: agent builder 2026-11-09] Beta log.",
      "    Why: w2.",
      "    Reverse: r2.",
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
      "        comment 2026-11-09T05:00:00Z",
      "            [decided: agent builder 2026-11-09] Gamma task.",
      "            Why: w3.",
      "            Reverse: r3.",
      "",
    ].join("\n"),
    "wiki/tasks/Road/epic.task": [
      "epic         Road",
      "title        Road",
      "status       active",
      "note 2026-11-09T03:15:00Z",
      "    Decision (agent, 2026-11-09): Delta lead-in.",
      "    Why: w4.",
      "    Reverse: r4.",
      "",
    ].join("\n"),
  });

  const data = json(await cli(["status", "--json", "--root", root]));
  const found = (data["agentDecisions"] as Json[])
    .map((entry) => [entry["address"], entry["verb"], entry["judge"]])
    .sort();
  assert.deepEqual(found, [
    ["@proposal.rules#alpha-md", "decided", "agent builder"],
    ["wiki/tasks/Road/P1.task@2026-11-09T05:00:00Z", "decided", "agent builder"],
    ["wiki/tasks/Road/Road.log@2026-11-09T04:02:00Z", "decided", "agent builder"],
    ["wiki/tasks/Road/epic.task@2026-11-09T03:15:00Z", "decided", "agent"],
  ]);
});

test("D2 status has openQuestions and acceptedNotMerged", async (t) => {
  const root = await repo(t, {
    "wiki/proposals/2026-11-10-accepted-one.md": proposal(
      "accepted-one",
      "accepted user 2026-11-12",
      "Body.",
    ),
    "wiki/proposals/2026-11-10-partial-one.md": proposal(
      "partial-one",
      "partial 2026-11-12",
      "Body.",
    ),
    "wiki/proposals/2026-11-10-merged-one.md": proposal("merged-one", "merged 2026-11-12", "Body."),
    "wiki/proposals/2026-11-10-proposed-one.md": proposal(
      "proposed-one",
      "proposed 2026-11-12",
      [
        "- **Ring or entry** [open: 2026-11-18; recommend A]: which name?",
        "- **Done question** [answered: user 2026-11-21; A]: which name?",
      ].join("\n"),
    ),
  });

  const data = json(await cli(["status", "--json", "--root", root]));
  assert.ok(Array.isArray(data["openQuestions"]), "status lists openQuestions");
  assert.ok(Array.isArray(data["acceptedNotMerged"]), "status lists acceptedNotMerged");
  assert.deepEqual((data["openQuestions"] as Json[]).map(bare), [
    {
      address: "@proposal.proposed-one#ring-or-entry",
      slug: "ring-or-entry",
      verb: "open",
      date: "2026-11-18",
      detail: "recommend A",
      filePath: "wiki/proposals/2026-11-10-proposed-one.md",
      line: 7,
    },
  ]);
  const accepted = (data["acceptedNotMerged"] as Json[]).sort((a, b) =>
    String(a["name"]).localeCompare(String(b["name"])),
  );
  assert.deepEqual(accepted, [
    {
      kind: "proposal",
      name: "accepted-one",
      filePath: "wiki/proposals/2026-11-10-accepted-one.md",
      status: { value: "accepted", judge: "user", date: "2026-11-12", links: [] },
    },
    {
      kind: "proposal",
      name: "partial-one",
      filePath: "wiki/proposals/2026-11-10-partial-one.md",
      status: { value: "partial", date: "2026-11-12", links: [] },
    },
  ]);
});

const decisionFiles = {
  "wiki/proposals/2026-11-10-rules.md": proposal(
    "rules",
    "proposed 2026-11-10",
    [
      "- **Old user** [decided: user 2026-11-10]: first.",
      "- **New user** [decided: user 2026-11-20]: links @task.Road.T1.",
      "- **New agent** [decided: agent builder 2026-11-20]: third. Why: w. Reverse: r.",
    ].join("\n"),
  ),
};
const at = (slug: string) => `@proposal.rules#${slug}`;

test("D3 status --decisions filters by --by, --since and --about", async (t) => {
  const root = await repo(t, decisionFiles);

  assert.deepEqual(await decisions(root, "--by", "user"), [at("new-user"), at("old-user")]);
  assert.deepEqual(await decisions(root, "--by", "agent"), [at("new-agent")]);
  assert.deepEqual(await decisions(root, "--by", "all", "--since", "2026-11-20"), [
    at("new-agent"),
    at("new-user"),
  ]);
  assert.deepEqual(await decisions(root, "--by", "all", "--since", "2026-11-21"), []);
  assert.deepEqual(await decisions(root, "--by", "all", "--about", "@task.Road.T1"), [
    at("new-user"),
  ]);
});

test("D13 status --decisions lists agent decisions by default and --by all lists user and agent ones", async (t) => {
  const root = await repo(t, decisionFiles);

  assert.deepEqual(await decisions(root), [at("new-agent")]);
  assert.deepEqual(await decisions(root, "--by", "all"), [
    at("new-agent"),
    at("new-user"),
    at("old-user"),
  ]);
});

const showFiles = {
  "wiki/proposals/2026-11-20-rules.md": [
    "---",
    "proposal rules",
    "status merged 2026-11-20 [@plan.Road]",
    "    accepted user 2026-11-20",
    "    proposed 2026-11-19",
    "---",
    "# Rules on machines",
    "",
    "- **Two rule kinds** [decided: user 2026-11-20]: invariants and turns.",
    "- **Names** [open: 2026-11-18; recommend A]: ring or entry?",
    "",
  ].join("\n"),
  "wiki/pages/index.md": "---\npage index\n---\n# Index\n\nSee @proposal.rules.\n",
};
const rulesPath = "wiki/proposals/2026-11-20-rules.md";

test("D4 show of a document prints kind, name, title, status steps and backlinks; --json has history, items, backlinks", async (t) => {
  const root = await repo(t, showFiles);

  const text = ok(await cli(["show", "@proposal.rules", "--root", root]));
  for (const part of [
    "proposal",
    "rules",
    "Rules on machines",
    "merged",
    "accepted",
    "proposed",
    "2026-11-19",
    "2026-11-20",
  ]) {
    assert.ok(text.includes(part), `${part} in:\n${text}`);
  }
  assert.match(text, /linked from:[\s\S]*wiki\/pages\/index\.md/);

  const shown = await record(root, "@proposal.rules");
  assert.deepEqual(shown["backlinks"], [
    {
      filePath: "wiki/pages/index.md",
      line: 6,
      via: "prose",
      target: "@proposal.rules",
      written: "@proposal.rules",
    },
  ]);
  assert.deepEqual(shown["history"], [
    { value: "accepted", judge: "user", date: "2026-11-20", links: [] },
    { value: "proposed", date: "2026-11-19", links: [] },
  ]);
  assert.deepEqual(
    (shown["items"] as Json[]).map((entry) => entry["address"]),
    ["@proposal.rules#two-rule-kinds", "@proposal.rules#names"],
  );
});

test("D5 show --items prints one row per tagged item", async (t) => {
  const root = await repo(t, showFiles);

  const text = ok(await cli(["show", "@proposal.rules", "--items", "--root", root]));
  const decided = lineWith(text, "#two-rule-kinds");
  for (const part of ["decided", "user", "2026-11-20", "invariants and turns"]) {
    assert.ok(decided.includes(part), `${part} in: ${decided}`);
  }
  const open = lineWith(text, "#names");
  for (const part of ["open", "2026-11-18", "ring or entry"]) {
    assert.ok(open.includes(part), `${part} in: ${open}`);
  }
});

test("D6 show of an item prints its tag, text, file:line and backlinks", async (t) => {
  const root = await repo(t, {
    ...showFiles,
    "wiki/pages/index.md":
      "---\npage index\n---\n# Index\n\nSee @proposal.rules#two-rule-kinds.\n",
  });

  const text = ok(await cli(["show", "@proposal.rules#two-rule-kinds", "--root", root]));
  assert.ok(text.includes("[decided: user 2026-11-20]"), text);
  assert.ok(text.includes("invariants and turns"), text);
  assert.ok(text.includes(`${rulesPath}:9`), text);
  assert.match(text, /linked from:[\s\S]*wiki\/pages\/index\.md/);

  const shown = await item(root, "@proposal.rules#two-rule-kinds");
  assert.deepEqual(shown["backlinks"], [
    {
      filePath: "wiki/pages/index.md",
      line: 6,
      via: "prose",
      target: "@proposal.rules#two-rule-kinds",
      written: "@proposal.rules#two-rule-kinds",
    },
  ]);
  assert.equal(shown["address"], "@proposal.rules#two-rule-kinds");
  assert.equal(shown["line"], 9);
});

test("D7 list <kind> lists documents and filters by --status, --since and --text", async (t) => {
  const root = await repo(t, {
    "wiki/proposals/2026-11-16-alpha.md":
      "---\nproposal alpha\nstatus accepted user 2026-11-16\n---\n# Alpha things\n",
    "wiki/proposals/2026-11-10-beta.md":
      "---\nproposal beta\nstatus proposed 2026-11-10\n---\n# Beta rule set\n",
    "wiki/proposals/2026-11-12-gamma-rules.md":
      "---\nproposal gamma-rules\nstatus accepted user 2026-11-12\n---\n# Gamma\n",
  });
  const alpha = {
    kind: "proposal",
    name: "alpha",
    title: "Alpha things",
    filePath: "wiki/proposals/2026-11-16-alpha.md",
    status: { value: "accepted", judge: "user", date: "2026-11-16", links: [] },
  };
  const beta = {
    kind: "proposal",
    name: "beta",
    title: "Beta rule set",
    filePath: "wiki/proposals/2026-11-10-beta.md",
    status: { value: "proposed", date: "2026-11-10", links: [] },
  };
  const gamma = {
    kind: "proposal",
    name: "gamma-rules",
    title: "Gamma",
    filePath: "wiki/proposals/2026-11-12-gamma-rules.md",
    status: { value: "accepted", judge: "user", date: "2026-11-12", links: [] },
  };
  const list = async (...extra: string[]) =>
    (await records(root, "proposal", ...extra)).sort((a, b) =>
      String(a["name"]).localeCompare(String(b["name"])),
    );

  assert.deepEqual(await list(), [alpha, beta, gamma]);
  assert.deepEqual(await list("--status", "accepted"), [alpha, gamma]);
  assert.deepEqual(await list("--since", "2026-11-15"), [alpha]);
  assert.deepEqual(await list("--text", "rule"), [beta, gamma]);
});

test("D8 list defer lists items whose current verb is deferred, with Reopen if", async (t) => {
  const root = await repo(t, {
    "wiki/proposals/2026-11-10-rules.md": proposal(
      "rules",
      "proposed 2026-11-10",
      [
        "- **Bulk starts** [deferred: user 2026-10-30]: later. Reopen if: a real app selects many rows.",
        "- **Woken item** [reopened: user 2026-11-12]: back on the table.",
        "- **Dropped item** [dropped: user 2026-11-12]: gone.",
      ].join("\n"),
    ),
  });

  const found = await listItems(root, "defer");
  assert.deepEqual(
    found.map((entry) => [entry["address"], entry["verb"]]),
    [["@proposal.rules#bulk-starts", "deferred"]],
  );
  assert.ok(String(found[0]?.["text"]).includes("a real app selects many rows"));
});

test("D9 list question --open lists open tags with their detail, not answered ones", async (t) => {
  const root = await repo(t, {
    "wiki/proposals/2026-11-10-rules.md": proposal(
      "rules",
      "proposed 2026-11-10",
      [
        "- **Ring or entry** [open: 2026-11-18; recommend A]: which name?",
        "- **Settled name** [answered: user 2026-11-21; A]: which name?",
      ].join("\n"),
    ),
  });

  const found = await listItems(root, "question", "--open");
  assert.deepEqual(
    found.map((entry) => [entry["address"], entry["detail"]]),
    [["@proposal.rules#ring-or-entry", "recommend A"]],
  );
});

test("D10 list of an undeclared kind is exit 1 with QUERY_NOT_FOUND", async (t) => {
  const root = await repo(t, {});

  const result = await cli(["list", "memo", "--json", "--root", root]);
  assert.equal(result.status, 1, allOutput(result));
  assert.equal(errorCode(result), "QUERY_NOT_FOUND");
});

test("D11 brief lists the .md records that link the Task and the decisions and questions about it", async (t) => {
  const root = await repo(t, {
    "wiki/pages/index.md": "---\npage index\n---\n# Index\n\nSee @task.Road.T1.\n",
    "wiki/proposals/2026-11-10-rules.md": proposal(
      "rules",
      "proposed 2026-11-10",
      [
        "- **Two rule kinds** [decided: user 2026-11-20]: shapes @task.Road.T1.",
        "",
        "- **Ring or entry** [open: 2026-11-18; recommend A]: naming for @task.Road.T1?",
        "",
        "- **Unrelated point** [decided: user 2026-11-20]: nothing to do with it.",
      ].join("\n"),
    ),
  });

  const text = ok(await cli(["brief", "@task.Road.T1", "--root", root]));
  assert.match(text, /@page\.index|wiki\/pages\/index\.md/);
  assert.match(text, /two-rule-kinds|Two rule kinds/);
  assert.match(text, /ring-or-entry|Ring or entry/);
  assert.ok(!/unrelated-point|Unrelated point/.test(text), text);
});

test("D12 show of a missing document is exit 1 with QUERY_NOT_FOUND", async (t) => {
  const root = await repo(t, {});

  const result = await cli(["show", "@proposal.missing", "--json", "--root", root]);
  assert.equal(result.status, 1, allOutput(result));
  assert.equal(errorCode(result), "QUERY_NOT_FOUND");
});

// Trial round (real-wiki run): items 3, 6, 12 and 15 of wiki/proposals/2026-11-20-wiki-records-tests.md.

test("T3 show prints an item's line breaks as line breaks, still escaping terminal controls", async (t) => {
  const root = await repo(t, {
    "wiki/proposals/2026-11-10-rules.md": proposal(
      "rules",
      "proposed 2026-11-10",
      "- **Names** [open: 2026-11-18; recommend A]: first line\n  second line \u001b[31mred.",
    ),
  });

  const text = ok(await cli(["show", "@proposal.rules#names", "--root", root]));
  assert.ok(text.includes("first line\nsecond line "), text);
  assert.ok(!text.includes("\\u000a") && !text.includes("\\n"), text);
  assert.ok(text.includes("\\u001b[31mred."), "terminal controls stay escaped");
});

test("T6 steps of one date print oldest first: the lower line of the frontmatter is the older step", async (t) => {
  const root = await repo(t, {
    "wiki/proposals/2026-11-10-rules.md": proposal(
      "rules",
      "accepted user 2026-11-20",
      "Body.",
      ["    proposed 2026-11-20"],
    ),
  });

  const text = ok(await cli(["show", "@proposal.rules", "--root", root]));
  assert.ok(
    text.indexOf("2026-11-20  proposed") < text.indexOf("2026-11-20  accepted"),
    text,
  );
});

test("T12 a heading item's text is its heading and first paragraph; list question prints each item's detail", async (t) => {
  const root = await repo(t, {
    "wiki/proposals/2026-11-10-rules.md": proposal(
      "rules",
      "proposed 2026-11-10",
      [
        "## Bulk starts [decided: user 2026-11-20]",
        "",
        "First paragraph line one",
        "and line two.",
        "",
        "Second paragraph.",
        "",
        "## Sub list [decided: user 2026-11-20]",
        "",
        "- bullet one",
        "- bullet two",
        "",
        "- **Names** [open: 2026-11-18; recommend A]: ring or entry?",
        "- **Settled** [answered: user 2026-11-21; B]: which?",
      ].join("\n"),
    ),
  });

  assert.equal(
    (await item(root, "@proposal.rules#bulk-starts"))["text"],
    "## Bulk starts\nFirst paragraph line one\nand line two.",
  );
  assert.equal((await item(root, "@proposal.rules#sub-list"))["text"], "## Sub list");
  const listed = ok(await cli(["list", "question", "--root", root]));
  assert.ok(lineWith(listed, "#names").includes("recommend A"), listed);
  assert.ok(lineWith(listed, "#settled").includes("B"), listed);
  assert.ok(lineWith(listed, "#settled").includes("  B  "), listed);
});

test("T15a list <kind> --status outside the kind's list is exit 1 with MARKDOWN_STATUS_VALUE; --text filters question items", async (t) => {
  const root = await repo(t, {
    "wiki/proposals/2026-11-10-rules.md": proposal(
      "rules",
      "proposed 2026-11-10",
      [
        "- **Ring or entry** [open: 2026-11-18; recommend A]: which name?",
        "- **Other point** [open: 2026-11-18]: something else?",
      ].join("\n"),
    ),
  });

  const bad = await cli(["list", "proposal", "--status", "shipped", "--json", "--root", root]);
  assert.equal(bad.status, 1, allOutput(bad));
  assert.equal(errorCode(bad), "MARKDOWN_STATUS_VALUE");
  const good = await cli(["list", "proposal", "--status", "proposed", "--json", "--root", root]);
  assert.equal(good.status, 0, allOutput(good));

  const found = await listItems(root, "question", "--text", "ring");
  assert.deepEqual(
    found.map((entry) => entry["address"]),
    ["@proposal.rules#ring-or-entry"],
  );
  assert.deepEqual(
    (await listItems(root, "question", "--text", "recommend A")).map((entry) => entry["address"]),
    ["@proposal.rules#ring-or-entry"],
    "the detail is searched too",
  );
  const human = ok(await cli(["list", "question", "--text", "other", "--root", root]));
  assert.ok(human.includes("#other-point") && !human.includes("#ring-or-entry"), human);
});

test("T15g brief prints each document's status", async (t) => {
  const root = await repo(t, {
    "wiki/proposals/2026-11-10-rules.md": proposal(
      "rules",
      "accepted user 2026-11-20",
      "Shapes @task.Road.T1.",
      ["    proposed 2026-11-10"],
    ),
  });

  const text = ok(await cli(["brief", "@task.Road.T1", "--root", root]));
  assert.ok(lineWith(text, "@proposal.rules").includes("[accepted 2026-11-20]"), text);
});

test("T15c status --help describes the tags it counts", async () => {
  const result = await cli(["status", "--help"]);

  assert.equal(result.status, 0, allOutput(result));
  assert.ok(result.stdout.includes("[decided: agent"), result.stdout);
});

// Output budget (items 22 to 24 of the proposal): text lists stop at 50 rows, JSON stays complete.

const MANY = 60;

/** `count` lines made from `line(1)` to `line(count)`. */
const lines = (count: number, line: (n: number) => string): string =>
  Array.from({ length: count }, (_, index) => line(index + 1)).join("\n");

const rowCount = (text: string, row: RegExp): number =>
  text.split("\n").filter((line) => row.test(line)).length;

const moreLine = (count: number): RegExp =>
  new RegExp(`^… and ${count} more \\(--limit N or --all\\)$`, "m");

/** One cut-list call: its rows, its "more" line and its exit code, by default, --limit 5, --all and bad flags. */
async function assertBudget(
  root: string,
  args: readonly string[],
  row: RegExp,
  total: number,
  exit: number,
): Promise<void> {
  const run = (...extra: string[]) => cli([...args, ...extra, "--root", root]);

  const standard = await run();
  assert.equal(standard.status, exit, allOutput(standard));
  assert.equal(rowCount(standard.stdout, row), 50, standard.stdout);
  assert.match(standard.stdout, moreLine(total - 50));

  const limited = await run("--limit", "5");
  assert.equal(limited.status, exit, allOutput(limited));
  assert.equal(rowCount(limited.stdout, row), 5, limited.stdout);
  assert.match(limited.stdout, moreLine(total - 5));

  const everything = await run("--all");
  assert.equal(everything.status, exit, allOutput(everything));
  assert.equal(rowCount(everything.stdout, row), total, everything.stdout);
  assert.doesNotMatch(everything.stdout, /more \(--limit N or --all\)/);

  for (const bad of [["--limit", "0"], ["--limit", "3", "--all"]]) {
    const refused = await run(...bad);
    assert.equal(refused.status, 2, allOutput(refused));
  }
}

const danglingFiles = {
  "wiki/proposals/2026-11-19-rules.md": proposal(
    "rules",
    "proposed 2026-11-19",
    lines(MANY, (n) => `Line ${n} links @task.Road.T9${n + 10}.\n`),
  ),
};

const taggedFiles = (verb: string, tail: string) => ({
  "wiki/proposals/2026-11-19-rules.md": proposal(
    "rules",
    "proposed 2026-11-19",
    lines(MANY, (n) => `- **Item ${n}** [${verb}]: text ${n}. ${tail}`),
  ),
});

test("T22 check groups findings by code with a count and prints 5 rows per code; --limit and --all change that", async (t) => {
  const root = await repo(t, danglingFiles);
  const rows = (stdout: string) => rowCount(stdout, /^wiki\/.*UNRESOLVED_PROSE_REFERENCE:/);
  const run = (...extra: string[]) => cli(["check", ...extra, "--root", root]);

  const standard = await run();
  assert.equal(standard.status, 1, allOutput(standard));
  assert.equal(rows(standard.stdout), 5, standard.stdout);
  assert.match(standard.stdout, /^UNRESOLVED_PROSE_REFERENCE \(60\)$/m);
  assert.match(standard.stdout, moreLine(55));
  assert.match(standard.stdout, /^--limit N shows N rows per code; --all shows every row\.$/m);

  const limited = await run("--limit", "8");
  assert.equal(limited.status, 1, allOutput(limited));
  assert.equal(rows(limited.stdout), 8);
  assert.match(limited.stdout, moreLine(52));

  const everything = await run("--all");
  assert.equal(everything.status, 1, allOutput(everything));
  assert.equal(rows(everything.stdout), MANY);
  assert.doesNotMatch(everything.stdout, /more \(--limit N or --all\)|rows per code/);

  for (const bad of [["--limit", "0"], ["--limit", "3", "--all"]]) {
    const refused = await run(...bad);
    assert.equal(refused.status, 2, allOutput(refused));
  }
});

test("T22 check keeps each code's own count and cut when there are several codes; JSON cuts per code too", async (t) => {
  const root = await repo(t, {
    "wiki/proposals/2026-11-19-rules.md": proposal(
      "rules",
      "proposed 2026-11-19",
      lines(7, (n) => `Line ${n} links @task.Road.T9${n + 10}.\n`),
    ),
    "wiki/proposals/2026-11-19-odd.md": proposal("odd", "bogus 2026-11-19", "Fine."),
  });
  const text = await cli(["check", "--limit", "3", "--root", root]);
  assert.equal(text.status, 1, allOutput(text));
  const headers = text.stdout.split("\n").filter((line) => /^[A-Z_]+ \(\d+\)$/.test(line));
  assert.deepEqual(headers.sort(), ["MARKDOWN_STATUS_VALUE (1)", "UNRESOLVED_PROSE_REFERENCE (7)"]);
  assert.equal(rowCount(text.stdout, /UNRESOLVED_PROSE_REFERENCE:/), 3);
  assert.equal(rowCount(text.stdout, /MARKDOWN_STATUS_VALUE:/), 1);
  assert.match(text.stdout, moreLine(4));

  const cut = json(await cli(["check", "--limit", "3", "--json", "--root", root]));
  assert.equal((cut["diagnostics"] as Json[]).length, 4);
  assert.equal(cut["total"], 8);
  const whole = json(await cli(["check", "--json", "--root", root]));
  assert.equal((whole["diagnostics"] as Json[]).length, 8);
  assert.equal("total" in whole, false);
});

test("T22 lint prints 5 rows per code, then the count left; --limit and --all change that", async (t) => {
  const root = await repo(t, taggedFiles("decided user 2026-11-20", ""));
  const rows = (stdout: string) => rowCount(stdout, /^ {2}wiki\/\S+:(?!2$)\d+$/);
  const run = (...extra: string[]) => cli(["lint", ...extra, "--root", root]);

  const standard = await run();
  assert.equal(standard.status, 0, allOutput(standard));
  assert.equal(rows(standard.stdout), 5, standard.stdout);
  assert.match(standard.stdout, /^TAG_NEAR_MISS \(60\)/m);
  assert.match(standard.stdout, new RegExp(`^ {2}… and 55 more \\(--limit N or --all\\)$`, "m"));

  assert.equal(rows((await run("--limit", "8")).stdout), 8);
  const everything = await run("--all");
  assert.equal(rows(everything.stdout), MANY);
  assert.doesNotMatch(everything.stdout, /more \(--limit N or --all\)|rows per code/);
  for (const bad of [["--limit", "0"], ["--limit", "3", "--all"]])
    assert.equal((await run(...bad)).status, 2);
});

test("T22 refs --dangling prints at most 50 links, exit 1; --orphans at most 50 objects", async (t) => {
  const root = await repo(t, {
    ...danglingFiles,
    "wiki/plans/Many.plan": [
      "plan Many",
      "title   Many",
      "goal",
      "    Many outcomes.",
      "",
      "outcomes",
      lines(MANY, (n) => `    O${n}  Outcome ${n}.`),
      "",
    ].join("\n"),
  });
  await assertBudget(root, ["refs", "--dangling"], / prose @task\.Road\.T9/, MANY, 1);
  const orphans = json(await cli(["refs", "--orphans", "--json", "--root", root]))[
    "orphans"
  ] as Json[];
  assert.ok(orphans.length >= MANY);
  await assertBudget(root, ["refs", "--orphans"], /^wiki\/.*:\d+ @/, orphans.length, 0);
});

test("T22 refs of one target prints at most 50 links", async (t) => {
  const root = await repo(t, {
    "wiki/proposals/2026-11-19-rules.md": proposal(
      "rules",
      "proposed 2026-11-19",
      lines(MANY, (n) => `Line ${n} links @task.Road.T1.\n`),
    ),
  });
  await assertBudget(root, ["refs", "@task.Road.T1"], /rules\.md:\d+ prose/, MANY, 0);
});

test("T22 list prints at most 50 rows for Tasks, documents and items; the total stays whole", async (t) => {
  const root = await repo(t, {
    "wiki/tasks/Road/P1.task": [
      "phase P1",
      "title One",
      "tasks",
      lines(
        MANY,
        (n) =>
          `    T${n}\n        title    Build ${n}\n        status   open\n        priority high\n`,
      ),
      "",
    ].join("\n"),
    ...Object.fromEntries(
      Array.from({ length: MANY }, (_, index) => [
        `wiki/proposals/2026-11-10-doc-${index + 1}.md`,
        proposal(`doc-${index + 1}`, "proposed 2026-11-10", "Body."),
      ]),
    ),
    ...taggedFiles("deferred: user 2026-10-30", "Reopen if: later."),
  });
  await assertBudget(root, ["list", "task"], /^@task\.Road\.T\d+ /, MANY, 0);
  const tasks = await cli(["list", "task", "--root", root]);
  assert.match(tasks.stdout, new RegExp(`^Total: ${MANY} tasks\\.$`, "m"));
  await assertBudget(root, ["list", "proposal"], /^@proposal\./, MANY + 1, 0);
  await assertBudget(root, ["list", "defer"], /^@proposal\.rules#item-\d+ /, MANY, 0);
});

test("T22 status --decisions and show --items print at most 50 rows", async (t) => {
  const root = await repo(
    t,
    taggedFiles("decided: agent builder 2026-11-20", "Why: w. Reverse: r."),
  );
  await assertBudget(
    root,
    ["status", "--decisions"],
    /^@proposal\.rules#item-\d+ /,
    MANY,
    0,
  );
  await assertBudget(
    root,
    ["show", "@proposal.rules", "--items"],
    /^@proposal\.rules#item-\d+ /,
    MANY,
    0,
  );
});

test("T23 --json keeps every row unless --limit is given, then carries total beside the cut list", async (t) => {
  const root = await repo(t, danglingFiles);
  const decided = await repo(
    t,
    taggedFiles("decided: agent builder 2026-11-20", "Why: w. Reverse: r."),
  );
  const cases: [string[], string, string, number][] = [
    [["check"], root, "diagnostics", MANY],
    [["refs", "--dangling"], root, "links", MANY],
    [["status", "--decisions"], decided, "decisions", MANY],
    [["list", "defer"], decided, "items", 0],
  ];
  for (const [args, where, key, total] of cases) {
    const whole = json(await cli([...args, "--json", "--root", where]));
    assert.equal((whole[key] as Json[]).length, total, `${args.join(" ")} whole`);
    assert.equal("total" in whole, false, `${args.join(" ")} has no total`);

    const cut = json(await cli([...args, "--limit", "5", "--json", "--root", where]));
    assert.equal((cut[key] as Json[]).length, Math.min(5, total), `${args.join(" ")} cut`);
    assert.equal(cut["total"], total, `${args.join(" ")} total`);
  }
});

test("T24 status --decisions prints one line per decision: address, judge, date and the text cut to 100 characters", async (t) => {
  const long = "word ".repeat(40).trim();
  const root = await repo(t, {
    "wiki/proposals/2026-11-19-rules.md": proposal(
      "rules",
      "proposed 2026-11-19",
      [
        `- **Long one** [decided: agent builder 2026-11-20]: ${long}`,
        "  second line of the text. Why: w. Reverse: r.",
        "- **Short one** [decided: agent builder 2026-11-21]: short text. Why: w. Reverse: r.",
      ].join("\n"),
    ),
  });

  const text = ok(await cli(["status", "--decisions", "--root", root]));
  const rows = text.split("\n").filter((line) => line.startsWith("@proposal.rules#"));
  assert.equal(rows.length, 2, text);
  const longRow = rows.find((row) => row.includes("#long-one"))!;
  assert.ok(longRow.includes("agent builder"), longRow);
  assert.ok(longRow.includes("2026-11-20"), longRow);
  assert.ok(longRow.includes("word word"), longRow);
  assert.ok(!longRow.includes("second line"), longRow);
  const cut = longRow.split("2026-11-20")[1]!.trim();
  assert.ok(cut.length <= 100, `${cut.length}: ${cut}`);
  const shortRow = rows.find((row) => row.includes("#short-one"))!;
  assert.ok(shortRow.includes("short text."), shortRow);
  assert.ok(!text.includes("\n  "), "no indented continuation lines");
});
