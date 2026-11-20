import assert from "node:assert/strict";
import test from "node:test";

import { check, cli, json, proposal, repo } from "./wiki-records-fixture.js";

// Section C of wiki/proposals/2026-11-20-wiki-records-tests.md: links, refs, dangling, orphans.

type Link = {
  filePath: string;
  line: number;
  via: string;
  target: string;
  written: string;
};

async function refs(root: string, target: string): Promise<Link[]> {
  const result = await cli(["refs", target, "--json", "--root", root]);
  assert.ok(result.status === 0 || result.status === 1, result.stdout + result.stderr);
  return (json(result)["links"] ?? []) as Link[];
}

async function dangling(root: string) {
  const result = await cli(["refs", "--dangling", "--json", "--root", root]);
  return {
    status: result.status,
    links: (json(result)["links"] ?? []) as Link[],
  };
}

async function orphans(root: string): Promise<{ id: string; filePath: string }[]> {
  const result = await cli(["refs", "--orphans", "--json", "--root", root]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return (json(result)["orphans"] ?? []) as { id: string; filePath: string }[];
}

const skill = [
  "---",
  "name: policy-testing",
  "description: Fixture.",
  "metadata:",
  "  kind: policy",
  "---",
  "",
  "# Testing",
  "",
  "## Audit a suite",
  "",
].join("\n");

test("C1 a link written in a .md under wiki/ is a backlink with file, line and via prose", async (t) => {
  const root = await repo(t, {
    "wiki/notes/a.md": "# Note\n\nSee @task.Road.T1 for this.\n",
  });

  const links = await refs(root, "@task.Road.T1");
  assert.deepEqual(
    links.map(({ filePath, line, via }) => ({ filePath, line, via })),
    [{ filePath: "wiki/notes/a.md", line: 3, via: "prose" }],
  );
});

test("C2 a dangling link in a .md fails check and is listed by refs --dangling", async (t) => {
  const root = await repo(t, {
    "wiki/notes/a.md": "# Note\n\nSee @task.Road.T9 for this.\n",
  });

  const result = await check(root);
  assert.equal(result.status, 1);
  assert.ok(result.codes.includes("UNRESOLVED_PROSE_REFERENCE"));
  const found = await dangling(root);
  assert.equal(found.status, 1);
  assert.deepEqual(
    found.links.map(({ filePath, line, target }) => ({ filePath, line, target })),
    [{ filePath: "wiki/notes/a.md", line: 3, target: "@task.Road.T9" }],
  );
});

test("C3 code: and skill: links in a .md resolve and dangle as in .task prose", async (t) => {
  const files = {
    "wiki/config.json": '{"skills": ["skills-a"]}\n',
    "skills-a/policy-testing/SKILL.md": skill,
    "src/turn.ts": "export function admit() {}\n",
  };
  const good = await repo(t, {
    ...files,
    "wiki/notes/a.md":
      "# Note\n\nSee code:src/turn.ts#admit and skill:policy-testing#audit-a-suite.\n",
  });
  assert.deepEqual((await check(good)).codes, []);
  assert.deepEqual(
    (await refs(good, "code:src/turn.ts")).map(({ filePath, via }) => ({
      filePath,
      via,
    })),
    [{ filePath: "wiki/notes/a.md", via: "prose" }],
  );

  const bad = await repo(t, {
    ...files,
    "wiki/notes/a.md":
      "# Note\n\nSee code:src/nope.ts and skill:policy-missing.\n",
  });
  const result = await check(bad);
  assert.ok(result.codes.includes("UNRESOLVED_CODE_LINK"), result.codes.join());
  assert.ok(result.codes.includes("UNRESOLVED_SKILL_LINK"), result.codes.join());
  assert.deepEqual(
    (await dangling(bad)).links.map(({ target }) => target).sort(),
    ["code:src/nope.ts", "skill:policy-missing"],
  );
});

test("C4 links in code spans and fences of a .md are ignored; a real link is indexed", async (t) => {
  const root = await repo(t, {
    "wiki/notes/a.md": [
      "# Note",
      "",
      "Span `@task.Road.T9` is code, but @task.Road.T1 is a link.",
      "",
      "```text",
      "@task.Road.T9 and code:src/nope.ts",
      "```",
      "",
    ].join("\n"),
  });

  assert.deepEqual((await check(root)).codes, []);
  assert.deepEqual(
    (await refs(root, "@task.Road.T1")).map(({ filePath, line }) => ({
      filePath,
      line,
    })),
    [{ filePath: "wiki/notes/a.md", line: 3 }],
  );
});

test("C5 refs takes @kind.name and @kind.name#slug", async (t) => {
  const root = await repo(t, {
    "wiki/proposals/2026-11-19-rules.md": proposal(
      "rules",
      "proposed 2026-11-19",
      "- **Two rule kinds** [decided: user 2026-11-20]: text.",
    ),
    "wiki/notes/a.md": [
      "# Note",
      "",
      "See @proposal.rules here.",
      "",
      "And @proposal.rules#two-rule-kinds there.",
      "",
    ].join("\n"),
  });

  const document = await refs(root, "@proposal.rules");
  assert.deepEqual(
    document.map(({ filePath, line, written }) => ({ filePath, line, written })),
    [
      { filePath: "wiki/notes/a.md", line: 3, written: "@proposal.rules" },
      { filePath: "wiki/notes/a.md", line: 5, written: "@proposal.rules#two-rule-kinds" },
    ],
    "a document's refs include the links to its items",
  );
  const item = await refs(root, "@proposal.rules#two-rule-kinds");
  assert.deepEqual(
    item.map(({ filePath, line }) => ({ filePath, line })),
    [{ filePath: "wiki/notes/a.md", line: 5 }],
  );
});

test("C6 orphans lists a named document nothing links to, never items or unnamed files", async (t) => {
  const root = await repo(t, {
    "wiki/proposals/2026-11-19-lonely.md": proposal(
      "lonely",
      "proposed 2026-11-19",
      "- **A point** [decided: user 2026-11-20]: text.",
    ),
    "wiki/proposals/2026-11-19-linked.md": proposal(
      "linked",
      "proposed 2026-11-19",
      "- **Other point** [decided: user 2026-11-20]: text.",
    ),
    "wiki/notes/unnamed.md": "# Unnamed\n\nSee @proposal.linked.\n",
  });

  const found = await orphans(root);
  const ids = found.map(({ id }) => id);
  assert.ok(ids.includes("@proposal.lonely"), ids.join());
  assert.ok(!ids.includes("@proposal.linked"), ids.join());
  assert.ok(!ids.some((id) => id.includes("#")), ids.join());
  assert.ok(
    !found.some(({ filePath }) => filePath === "wiki/notes/unnamed.md"),
    JSON.stringify(found),
  );
});

test("C7 a code: path link to a Markdown file still resolves", async (t) => {
  const root = await repo(t, {
    "wiki/conventions/fixtures.md": "# Fixtures\n",
    "wiki/notes/a.md": "# Note\n\nSee code:wiki/conventions/fixtures.md.\n",
  });

  assert.deepEqual((await check(root)).codes, []);
  assert.deepEqual(
    (await refs(root, "code:wiki/conventions/fixtures.md")).map(
      ({ filePath }) => filePath,
    ),
    ["wiki/notes/a.md"],
  );
});

test("C8 a .md linking a Plan item removes it from orphans", async (t) => {
  const before = await repo(t, {});
  assert.ok(
    (await orphans(before)).some(({ id }) => id === "@plan.Road.O1"),
    "the item starts as an orphan",
  );

  const root = await repo(t, {
    "wiki/notes/a.md": "# Note\n\nSee @plan.Road.O1.\n",
  });
  assert.ok(!(await orphans(root)).some(({ id }) => id === "@plan.Road.O1"));
});

test("T19 a link inside an HTML comment, on one line or several, does not dangle", async (t) => {
  const root = await repo(t, {
    "wiki/proposals/2026-11-19-rules.md": proposal(
      "rules",
      "proposed 2026-11-19",
      [
        "<!-- see @proposal.nope -->",
        "<!--",
        "see @proposal.gone",
        "-->",
        "Text.",
      ].join("\n"),
    ),
  });

  assert.deepEqual((await check(root)).codes, []);
  assert.deepEqual((await dangling(root)).links, []);
});

test("T25 a --> with no open comment is prose: a link before the arrow stays; one inside a comment stays hidden", async (t) => {
  const root = await repo(t, {
    "wiki/proposals/2026-11-19-rules.md": proposal(
      "rules",
      "proposed 2026-11-19",
      [
        "Step @proposal.kept-one --> next step.",
        "",
        "<!-- opened @proposal.hidden-one --> then @proposal.kept-two",
        "",
        "<!--",
        "inside @proposal.hidden-two --> then @proposal.kept-three",
        "",
        "<!-- a --> b --> c @proposal.kept-four",
      ].join("\n"),
    ),
  });

  const { links } = await dangling(root);
  assert.deepEqual(
    links.map(({ target }) => target),
    ["@proposal.kept-one", "@proposal.kept-two", "@proposal.kept-three", "@proposal.kept-four"],
  );
});
