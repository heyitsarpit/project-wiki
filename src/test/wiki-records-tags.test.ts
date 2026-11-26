import assert from "node:assert/strict";
import test from "node:test";

import {
  bare,
  check,
  cli,
  item,
  json,
  lint,
  listItems,
  proposal,
  record,
  repo,
  type Json,
} from "./wiki-records-fixture.js";

// Section B of wiki/proposals/2026-11-20-wiki-records-tests.md: inline tags.

const file = "wiki/proposals/2026-11-19-rules.md";
const status = "proposed 2026-11-19";

/** A proposal whose body starts on line 7. */
const withBody = (body: string) => proposal("rules", status, body);

async function items(root: string, ref = "@proposal.rules"): Promise<Json[]> {
  return (await record(root, ref))["items"] as Json[];
}

async function fails(root: string, code: string) {
  const result = await check(root);
  assert.equal(result.status, 1, JSON.stringify(result.diagnostics));
  assert.ok(result.codes.includes(code), `${code} in ${result.codes.join()}`);
  return result;
}

test("B1 a tag after a bold lead term is an item with address, slug, verb, judge, date and line", async (t) => {
  const root = await repo(t, {
    [file]: withBody("- **Two rule kinds** [decided: user 2026-11-20]: text"),
  });

  assert.deepEqual((await check(root)).codes, []);
  assert.deepEqual((await items(root)).map(bare), [
    {
      address: "@proposal.rules#two-rule-kinds",
      slug: "two-rule-kinds",
      verb: "decided",
      judge: "user",
      date: "2026-11-20",
      filePath: file,
      line: 7,
    },
  ]);
});

test("B2 every verb parses", async (t) => {
  const verbs = [
    ["proposed", "[proposed: 2026-11-19]", undefined],
    ["decided", "[decided: user 2026-11-20]", "user"],
    ["accepted", "[accepted: user 2026-11-20]", "user"],
    ["rejected", "[rejected: user 2026-11-20]", "user"],
    ["deferred", "[deferred: user 2026-11-20]", "user"],
    ["reopened", "[reopened: user 2026-11-20]", "user"],
    ["answered", "[answered: user 2026-11-20; A]", "user"],
    ["dropped", "[dropped: user 2026-11-20]", "user"],
    ["open", "[open: 2026-11-20]", undefined],
  ] as const;
  const body = verbs
    .map(
      ([verb, tag]) =>
        `- **Item ${verb}** ${tag}: text.${verb === "deferred" ? " Reopen if: later." : ""}`,
    )
    .join("\n");
  const root = await repo(t, { [file]: withBody(body) });

  assert.deepEqual((await check(root)).codes, []);
  const found = await items(root);
  assert.deepEqual(
    found.map((entry) => [entry["slug"], entry["verb"], entry["judge"]]),
    verbs.map(([verb, , judge]) => [`item-${verb}`, verb, judge]),
  );
  for (const [index, [verb, , judge]] of verbs.entries()) {
    assert.equal("judge" in (found[index] as Json), judge !== undefined, verb);
  }
});

test("B3 judge forms: user, agent builder, agent lead, omitted for open and proposed; a missing judge elsewhere is TAG_JUDGE", async (t) => {
  const why = "Why: reason. Reverse: undo.";
  const root = await repo(t, {
    [file]: withBody(
      [
        "- **By user** [decided: user 2026-11-20]: text.",
        `- **By builder** [decided: agent builder 2026-11-20]: text. ${why}`,
        `- **By lead** [decided: agent lead 2026-11-20]: text. ${why}`,
        "- **Unjudged open** [open: 2026-11-20]: text.",
        "- **Unjudged proposal** [proposed: 2026-11-20]: text.",
      ].join("\n"),
    ),
  });

  assert.deepEqual((await check(root)).codes, []);
  const found = await items(root);
  assert.deepEqual(
    found.map((entry) => entry["judge"]),
    ["user", "agent builder", "agent lead", undefined, undefined],
  );
  assert.equal("judge" in (found[3] as Json), false);
  assert.equal("judge" in (found[4] as Json), false);

  await fails(
    await repo(t, { [file]: withBody("- **No judge** [decided: 2026-11-20]: text.") }),
    "TAG_JUDGE",
  );
});

test("B4 detail after ; is kept, and links in detail resolve", async (t) => {
  const root = await repo(t, {
    [file]: withBody(
      [
        "- **Names one** [open: 2026-11-18; recommend A]: ring or entry?",
        "- **Names two** [answered: user 2026-11-21; A]: ring or entry?",
        "- **Names three** [open: 2026-11-18; see @plan.Road.O1]: which?",
      ].join("\n"),
    ),
  });

  assert.deepEqual((await check(root)).codes, []);
  assert.deepEqual(
    (await items(root)).map((entry) => entry["detail"]),
    ["recommend A", "A", "see @plan.Road.O1"],
  );

  await fails(
    await repo(t, {
      [file]: withBody("- **Names** [open: 2026-11-18; see @plan.Road.O9]: which?"),
    }),
    "UNRESOLVED_PROSE_REFERENCE",
  );
});

test("B5 an agent decision needs Why: and Reverse:; a user decision needs neither", async (t) => {
  await fails(
    await repo(t, {
      [file]: withBody("**A helper** [decided: agent lead 2026-11-18]. Nothing else here."),
    }),
    "TAG_LABEL_MISSING",
  );
  await fails(
    await repo(t, {
      [file]: withBody(
        "**A helper** [decided: agent lead 2026-11-18]. Why: it is skipped under deadline.",
      ),
    }),
    "TAG_LABEL_MISSING",
  );

  const full = await repo(t, {
    [file]: withBody(
      "**A helper** [decided: agent lead 2026-11-18]. Why: it is skipped under deadline.\nReverse: delete the helper.",
    ),
  });
  assert.deepEqual((await check(full)).codes, []);
  const user = await repo(t, {
    [file]: withBody("**A helper** [decided: user 2026-11-18]. Plain."),
  });
  assert.deepEqual((await check(user)).codes, []);
});

test("B6 deferred without Reopen if: is TAG_LABEL_MISSING", async (t) => {
  await fails(
    await repo(t, {
      [file]: withBody("- **Bulk starts** [deferred: user 2026-10-30]: later."),
    }),
    "TAG_LABEL_MISSING",
  );
  const full = await repo(t, {
    [file]: withBody(
      "- **Bulk starts** [deferred: user 2026-10-30]: later. Reopen if: a real app selects many rows.",
    ),
  });
  assert.deepEqual((await check(full)).codes, []);
});

test("B7 a tag on a plain bullet or paragraph, with no bold term and no heading, is TAG_NO_ITEM", async (t) => {
  await fails(
    await repo(t, { [file]: withBody("- a plain bullet [decided: user 2026-11-20]: text.") }),
    "TAG_NO_ITEM",
  );
  await fails(
    await repo(t, {
      [file]: withBody("Just a paragraph [decided: user 2026-11-20] with a tag."),
    }),
    "TAG_NO_ITEM",
  );
});

test("B8 a tag on a heading is one item; untagged bullets under it inherit it", async (t) => {
  const root = await repo(t, {
    [file]: withBody(
      [
        "## Bulk starts [decided: user 2026-11-20]",
        "",
        "- **Sub point** plain detail.",
        "- another plain bullet.",
      ].join("\n"),
    ),
  });

  assert.deepEqual((await check(root)).codes, []);
  assert.deepEqual(
    (await items(root)).map((entry) => entry["address"]),
    ["@proposal.rules#bulk-starts"],
  );
  const decisions = json(
    await cli(["status", "--decisions", "--by", "all", "--json", "--root", root]),
  )["decisions"] as Json[];
  assert.deepEqual(
    decisions.map((entry) => entry["address"]),
    ["@proposal.rules#bulk-starts"],
  );
});

test("B9 two items with the same slug in one file are ITEM_SLUG_DUPLICATE", async (t) => {
  await fails(
    await repo(t, {
      [file]: withBody(
        [
          "- **Names** [open: 2026-11-18]: first.",
          "- **Names** [open: 2026-11-19]: second.",
        ].join("\n"),
      ),
    }),
    "ITEM_SLUG_DUPLICATE",
  );
});

test("B10 brackets that are not tags are neither parsed nor reported", async (t) => {
  const root = await repo(t, {
    [file]: withBody(
      [
        "- **Linked** [decided: user 2026-11-20](https://example.com): a Markdown link.",
        "- **Linked two** [decided: x](y): another.",
        "- **Unknown verb** [shipped: user 2026-11-20]: not a verb.",
        "- **No date** [decided: user soon]: not a date.",
        "- **In a span** `[decided: user 2026-11-20]` is code.",
        "",
        "```text",
        "- **In a fence** [decided: user 2026-11-20]",
        "```",
      ].join("\n"),
    ),
  });

  assert.deepEqual((await check(root)).codes, []);
  assert.deepEqual(await items(root), []);
});

test("B11 a bad date inside an otherwise valid tag is TAG_DATE", async (t) => {
  await fails(
    await repo(t, { [file]: withBody("- **Two kinds** [decided: user 2026-02-30]: text.") }),
    "TAG_DATE",
  );
});

test("B12 a tag in a .log note or a .task comment makes the note or comment the item", async (t) => {
  const decision = (text: string) => [
    `[decided: agent builder 2026-11-09] ${text}`,
    "Why: retrying a POST can charge twice.",
    "Reverse: retry every request again.",
  ];
  const indent = (prefix: string, lines: readonly string[]) =>
    lines.map((line) => `${prefix}${line}`);
  const root = await repo(t, {
    "wiki/tasks/Road/Road.log": [
      "log Road",
      "",
      "note 2026-11-09T04:02:00Z",
      ...indent("    ", decision("Retry GET only.")),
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
      ...indent("            ", decision("Cache reads.")),
      "",
    ].join("\n"),
  });

  assert.deepEqual((await check(root)).codes, []);
  const decisions = json(await cli(["status", "--json", "--root", root]))[
    "agentDecisions"
  ] as Json[];
  assert.deepEqual(
    decisions.map((entry) => [entry["address"], entry["verb"], entry["judge"]]).sort(),
    [
      ["wiki/tasks/Road/P1.task@2026-11-09T05:00:00Z", "decided", "agent builder"],
      ["wiki/tasks/Road/Road.log@2026-11-09T04:02:00Z", "decided", "agent builder"],
    ],
  );
});

test("B13 slug anchors resolve across records and within a file with @#slug, and dangle when missing", async (t) => {
  const item13 = "- **Two rule kinds** [decided: user 2026-11-20]: text.";
  const root = await repo(t, {
    [file]: withBody([item13, "", "Same file: @#two-rule-kinds."].join("\n")),
    "wiki/notes/other.md": "# Other\n\nSee @proposal.rules#two-rule-kinds.\n",
  });
  assert.deepEqual((await check(root)).codes, []);

  await fails(
    await repo(t, {
      [file]: withBody(item13),
      "wiki/notes/other.md": "# Other\n\nSee @proposal.rules#missing.\n",
    }),
    "UNRESOLVED_PROSE_REFERENCE",
  );
});

test("B14 an agent judge may carry no role or several words, and still needs Why: and Reverse:", async (t) => {
  await fails(
    await repo(t, { [file]: withBody("**A helper** [decided: agent 2026-11-09]. No labels.") }),
    "TAG_LABEL_MISSING",
  );
  const root = await repo(t, {
    [file]: withBody(
      [
        "- **Plain agent** [decided: agent 2026-11-09]: text. Why: w. Reverse: r.",
        "- **Long role** [decided: agent the orchestrator 2026-11-09]: text. Why: w. Reverse: r.",
      ].join("\n"),
    ),
  });
  assert.deepEqual((await check(root)).codes, []);
  assert.deepEqual(
    (await items(root)).map((entry) => entry["judge"]),
    ["agent", "agent the orchestrator"],
  );
});

test("B15 labels on a continuation line or in a nested sub-bullet count; labels in the next item do not", async (t) => {
  const root = await repo(t, {
    [file]: withBody(
      [
        "- **Continued** [decided: agent 2026-11-09]: text",
        "  Why: w. Reverse: r.",
        "- **Nested** [decided: agent 2026-11-09]: text",
        "  - Why: w",
        "  - Reverse: r",
        "- **Bare** [decided: agent 2026-11-09]: text.",
        "- **Next** [open: 2026-11-09]: Why: w. Reverse: r.",
      ].join("\n"),
    ),
  });

  const result = await fails(root, "TAG_LABEL_MISSING");
  assert.deepEqual(
    result.diagnostics
      .filter(({ code }) => code === "TAG_LABEL_MISSING")
      .map(({ line }) => line),
    [12],
  );
});

test("B16 a numbered item with a trailing colon in its bold term, and a tag late on the line, parse", async (t) => {
  const root = await repo(t, {
    [file]: withBody(
      [
        "1. **Names:** `ring` or `entry`? [open: 2026-11-18; recommend A]",
        "- **Late tag**: text here [decided: user 2026-11-20] and more.",
      ].join("\n"),
    ),
  });

  assert.deepEqual((await check(root)).codes, []);
  assert.deepEqual(
    (await items(root)).map((entry) => entry["slug"]),
    ["names", "late-tag"],
  );
});

test("B17 tags in indented fences, ~~~ fences, longer fences and heading code spans are not parsed", async (t) => {
  const root = await repo(t, {
    [file]: withBody(
      [
        "- A list item with a fence:",
        "",
        "  ```text",
        "  - **Indented** [decided: user 2026-11-20]",
        "  ```",
        "",
        "~~~text",
        "- **Tilde** [decided: user 2026-11-20]",
        "~~~",
        "",
        "````md",
        "```",
        "- **Four** [decided: user 2026-11-20]",
        "```",
        "````",
        "",
        "## Heading with `[decided: user 2026-11-20]` in a span",
      ].join("\n"),
    ),
  });

  assert.deepEqual((await check(root)).codes, []);
  assert.deepEqual(await items(root), []);
});

test("B18 heading inheritance stops at the next heading of the same or a higher level", async (t) => {
  const root = await repo(t, {
    [file]: withBody(
      [
        "## One [decided: user 2026-11-20]",
        "",
        "### Sub",
        "",
        "- **covered** plain.",
        "",
        "## Two",
        "",
        "- **uncovered** plain.",
        "- **own** [decided: user 2026-11-20]: tagged.",
      ].join("\n"),
    ),
  });

  assert.deepEqual((await check(root)).codes, []);
  assert.deepEqual(
    (await items(root)).map((entry) => entry["address"]),
    ["@proposal.rules#one", "@proposal.rules#own"],
  );
});

test("B19 two tags in one .log note are TAG_MULTIPLE_IN_NOTE", async (t) => {
  await fails(
    await repo(t, {
      "wiki/tasks/Road/Road.log": [
        "log Road",
        "",
        "note 2026-11-09T04:02:00Z",
        "    [decided: user 2026-11-09] One thing, and then",
        "    [decided: user 2026-11-09] another thing.",
        "",
      ].join("\n"),
    }),
    "TAG_MULTIPLE_IN_NOTE",
  );
});

test("B20 slugs of bold terms and headings equal the skill: heading anchors", async (t) => {
  const slugs = [
    "concurrency-allow",
    "streams-fallback-to-trimmed-v2",
    "91-props-the-settled-model",
    "21-decisions",
  ];
  const root = await repo(t, {
    "wiki/config.json": '{"skills": ["skills-a"]}\n',
    "skills-a/slugs/SKILL.md": [
      "---",
      "name: slugs",
      "description: Fixture.",
      "metadata:",
      "  kind: policy",
      "---",
      "",
      "# Slugs",
      "",
      '## `concurrency: "allow"`',
      "",
      "## Streams' fallback to trimmed v2",
      "",
      "### 9.1 Props: the settled model",
      "",
      "### 2.1 Decisions",
      "",
    ].join("\n"),
    [file]: withBody(
      [
        '- **`concurrency: "allow"`** [decided: user 2026-11-20]: a.',
        "- **Streams' fallback to trimmed v2** [decided: user 2026-11-20]: b.",
        "",
        "### 9.1 Props: the settled model [decided: user 2026-11-20]",
        "",
        "### 2.1 Decisions [decided: user 2026-11-20]",
        "",
        slugs.map((slug) => `skill:slugs#${slug}`).join(" "),
      ].join("\n"),
    ),
  });

  assert.deepEqual((await check(root)).codes, []);
  assert.deepEqual(
    (await items(root)).map((entry) => entry["slug"]),
    slugs,
  );
});

test("B21 @#slug resolves in the same file and dangles when missing; #fff, #123 and # Heading are prose", async (t) => {
  const root = await repo(t, {
    [file]: withBody(
      [
        "- **Two rule kinds** [decided: user 2026-11-20]: text.",
        "",
        "Colour #fff, issue #123 and a heading below. See @#two-rule-kinds.",
        "",
        "# Heading",
      ].join("\n"),
    ),
  });
  assert.deepEqual((await check(root)).codes, []);
  const shown = await item(root, "@proposal.rules#two-rule-kinds");
  assert.deepEqual(shown["backlinks"], [
    {
      filePath: file,
      line: 9,
      via: "prose",
      target: "@proposal.rules#two-rule-kinds",
      written: "@#two-rule-kinds",
    },
  ]);

  await fails(
    await repo(t, {
      [file]: withBody(
        ["- **Two rule kinds** [decided: user 2026-11-20]: text.", "", "See @#missing."].join("\n"),
      ),
    }),
    "UNRESOLVED_PROSE_REFERENCE",
  );
});

test("B22 brackets like [k: string], [open high] and [proposed, 2026-11-19] are neither tags nor near misses", async (t) => {
  const root = await repo(t, {
    [file]: withBody("Type [k: string] and [open high] and [proposed, 2026-11-19] in prose."),
  });

  assert.deepEqual((await check(root)).codes, []);
  assert.deepEqual(await items(root), []);
  assert.deepEqual(
    (await lint(root)).findings.filter(({ code }) => code === "TAG_NEAR_MISS"),
    [],
  );
});

// Trial round (real-wiki run): items 5 and 14 of wiki/proposals/2026-11-20-wiki-records-tests.md.

test("T5 slugs keep Unicode letters and digits, the same way as skill: heading anchors", async (t) => {
  const root = await repo(t, {
    "wiki/config.json": '{"skills": ["skills-a"]}\n',
    "skills-a/slugs/SKILL.md": [
      "---",
      "name: slugs",
      "description: Fixture.",
      "metadata:",
      "  kind: policy",
      "---",
      "",
      "# Slugs",
      "",
      "## Ünï cödé 2",
      "",
    ].join("\n"),
    [file]: withBody(
      [
        "- **Ünï cödé** [decided: user 2026-11-20]: a.",
        "",
        "See @proposal.rules#ünï-cödé and skill:slugs#ünï-cödé-2.",
      ].join("\n"),
    ),
  });

  assert.deepEqual((await check(root)).codes, []);
  assert.deepEqual(
    (await items(root)).map((entry) => entry["slug"]),
    ["ünï-cödé"],
  );
  assert.equal((await item(root, "@proposal.rules#ünï-cödé"))["slug"], "ünï-cödé");
});

test("T14 a tag in a table row is TAG_NO_ITEM; a second tag on one item's line is TAG_MULTIPLE_ON_ITEM", async (t) => {
  const table = await fails(
    await repo(t, {
      [file]: withBody(
        ["| term | meaning |", "| --- | --- |", "| **Names** [decided: user 2026-11-20] | text |"].join("\n"),
      ),
    }),
    "TAG_NO_ITEM",
  );
  assert.deepEqual(
    table.diagnostics.filter(({ code }) => code === "TAG_NO_ITEM").map(({ line }) => line),
    [9],
  );

  const twice = await fails(
    await repo(t, {
      [file]: withBody("- **Names** [open: 2026-11-18] [decided: user 2026-11-20]: text."),
    }),
    "TAG_MULTIPLE_ON_ITEM",
  );
  assert.deepEqual(
    twice.diagnostics.filter(({ code }) => code === "TAG_MULTIPLE_ON_ITEM").map(({ line }) => line),
    [7],
  );
});

// Stress round, items 16 and 19 of the same file.

test("T16 a line of 100,000 unclosed [open: brackets is read in linear time by check and lint", async (t) => {
  const root = await repo(t, {
    [file]: withBody(`- **Names**: ${"[open: ".repeat(100_000)}`),
  });

  for (const run of [() => check(root), () => lint(root)]) {
    const started = Date.now();
    await run();
    const seconds = (Date.now() - started) / 1000;
    assert.ok(seconds < 5, `took ${seconds} s`);
  }
});

test("T19 a tag inside an HTML comment, on one line or several, is not read", async (t) => {
  const root = await repo(t, {
    [file]: withBody(
      [
        "<!-- [decided: user 2026-11-20] -->",
        "<!--",
        "[decided: user 2026-11-20]",
        "[decided: user 2026-13-45]",
        "-->",
        "- **Real** [decided: user 2026-11-20]: after the comments.",
      ].join("\n"),
    ),
  });

  assert.deepEqual((await check(root)).codes, []);
  assert.deepEqual((await items(root)).map(({ slug }) => slug), ["real"]);
});

test("wrapped Reopen if: label and value parse cleanly without TAG_LABEL_MISSING and preserve full text", async (t) => {
  const root = await repo(t, {
    [file]: withBody(
      [
        "- **Split label** [deferred: user 2026-11-26]: later. Reopen",
        "  if: first line of the reopen condition",
        "  and second line of the reopen condition.",
        "- **Wrapped value** [deferred: user 2026-11-26]: later.",
        "  Reopen if: first part of the condition",
        "  followed by the wrapped part.",
      ].join("\n"),
    ),
    "wiki/tasks/Road/Road.log": [
      "log Road",
      "",
      "note 2026-11-26T09:00:00Z",
      "    [deferred: user 2026-11-26] Deferred in log. Reopen",
      "    if: first line of the log condition",
      "    and second line of the log condition.",
      "",
    ].join("\n"),
    "wiki/specs/Defer.spec": [
      "spec Defer",
      "status    proposed",
      "basis     wrapped labels",
      "location  wiki/specs/Defer.spec",
      "",
      "requirements",
      "    R1  Deferral in Spec",
      "        source  prose tags",
      "        must    - **Spec deferral** [deferred: user 2026-11-26]: later. Reopen",
      "                if: first line in spec",
      "                and second line in spec.",
      "",
      "open",
      "    Q1  verify wrapped reopen label",
      "",
      "owner DeferParser",
      "    lifetime  one parse pass",
      "    state     current items",
      "",
      "    invariants",
      "        I1  wrapped labels parse cleanly [@R1]",
      "",
      "coverage",
      "    @R1   enforced_by [@I1]   open_by [@Q1]",
      "",
      "attacks",
      "    A1  broken label",
      "        blocked_by  label parser",
      "",
    ].join("\n"),
  });

  const checked = await check(root);
  assert.deepEqual(checked.codes, [], JSON.stringify(checked.diagnostics));
  const linted = await lint(root);
  assert.deepEqual(
    linted.findings.filter(({ code }) => code === "TAG_NEAR_MISS" || code === "TAG_NO_ITEM"),
    [],
  );

  const deferred = await listItems(root, "defer");
  const byAddress = new Map(deferred.map((entry) => [entry["address"], entry["text"]]));
  assert.equal(
    byAddress.get("@proposal.rules#split-label"),
    "later. Reopen\nif: first line of the reopen condition\nand second line of the reopen condition.",
  );
  assert.equal(
    byAddress.get("@proposal.rules#wrapped-value"),
    "later.\nReopen if: first part of the condition\nfollowed by the wrapped part.",
  );
  assert.ok(
    String(byAddress.get("wiki/tasks/Road/Road.log@2026-11-26T09:00:00Z")).includes(
      "and second line of the log condition.",
    ),
  );
  assert.ok(
    String(byAddress.get("@spec.Defer#spec-deferral")).includes("and second line in spec."),
  );
});
