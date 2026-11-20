import assert from "node:assert/strict";
import test from "node:test";

import {
  check,
  cli,
  errorCode,
  json,
  proposal,
  read,
  record,
  repo,
} from "./wiki-records-fixture.js";

// Section A of wiki/proposals/2026-11-20-wiki-records-tests.md: frontmatter and kinds.

const rulesFile = "wiki/proposals/2026-11-19-rules.md";

/** check fails (exit 1) with the code. */
async function fails(root: string, code: string) {
  const result = await check(root);
  assert.equal(result.status, 1, JSON.stringify(result.diagnostics));
  assert.ok(result.codes.includes(code), `${code} in ${result.codes.join()}`);
  return result;
}

test("A1 a proposal file checks clean and show reports the whole record", async (t) => {
  const root = await repo(t, {
    [rulesFile]: "---\nproposal rules\nstatus proposed 2026-11-19\n---\n# Rules on machines\n",
  });

  assert.deepEqual((await check(root)).codes, []);
  assert.deepEqual(await record(root, "@proposal.rules"), {
    kind: "proposal",
    name: "rules",
    title: "Rules on machines",
    filePath: rulesFile,
    status: { value: "proposed", date: "2026-11-19", links: [] },
    history: [],
    items: [],
    backlinks: [],
    commits: [],
  });
});

test("A2 status history lists earlier steps newest first, with judge and links", async (t) => {
  const root = await repo(t, {
    [rulesFile]: proposal("rules", "merged 2026-11-20 [@plan.Road]", "Body.", [
      "    accepted user 2026-11-20",
      "    proposed 2026-11-19",
    ]),
  });

  const shown = await record(root, "@proposal.rules");
  assert.deepEqual(shown["status"], {
    value: "merged",
    date: "2026-11-20",
    links: ["@plan.Road"],
  });
  assert.deepEqual(shown["history"], [
    { value: "accepted", judge: "user", date: "2026-11-20", links: [] },
    { value: "proposed", date: "2026-11-19", links: [] },
  ]);
});

test("A3 an undeclared kind fails check with MARKDOWN_KIND_UNDECLARED", async (t) => {
  const root = await repo(t, {
    "wiki/notes/memo.md": "---\nmemo rules\n---\n# Memo\n",
  });

  await fails(root, "MARKDOWN_KIND_UNDECLARED");
});

test("A4 config kinds replace the defaults; a new kind is one line", async (t) => {
  const without = await repo(t, {
    "wiki/config.json": '{"kinds": {"review": {"status": ["open", "resolved"]}}}\n',
    [rulesFile]: proposal("rules", "proposed 2026-11-19", "Body."),
  });
  await fails(without, "MARKDOWN_KIND_UNDECLARED");

  const declared = await repo(t, {
    "wiki/config.json": '{"kinds": {"decision-log": {}}}\n',
    "wiki/log/entries.md": "---\ndecision-log entries\n---\n# Entries\n",
  });
  const result = await check(declared);
  assert.deepEqual([result.status, result.codes], [0, []]);
});

test("A5 a kind named like a built-in record is a WORKFLOW_CONFIG error", async (t) => {
  for (const builtin of ["plan", "epic", "phase", "task", "spec", "log"]) {
    const root = await repo(t, {
      "wiki/config.json": `{"kinds": {"${builtin}": {}}}\n`,
    });
    const result = await fails(root, "WORKFLOW_CONFIG");
    assert.ok(
      result.diagnostics.some(
        ({ code, message }) => code === "WORKFLOW_CONFIG" && (message ?? "").includes(builtin),
      ),
      `${builtin}: ${JSON.stringify(result.diagnostics)}`,
    );
  }
});

test("A6 a status outside the kind's list is MARKDOWN_STATUS_VALUE, in the current line and in history", async (t) => {
  await fails(
    await repo(t, { [rulesFile]: proposal("rules", "shipped 2026-11-20", "Body.") }),
    "MARKDOWN_STATUS_VALUE",
  );
  await fails(
    await repo(t, {
      [rulesFile]: proposal("rules", "merged 2026-11-20", "Body.", ["    shipped 2026-11-19"]),
    }),
    "MARKDOWN_STATUS_VALUE",
  );
});

test("A7 a kind with a status list and no status line is MARKDOWN_STATUS_MISSING", async (t) => {
  await fails(
    await repo(t, { [rulesFile]: proposal("rules", undefined, "Body.") }),
    "MARKDOWN_STATUS_MISSING",
  );
});

test("A8 a living kind with a status line is MARKDOWN_STATUS_UNEXPECTED", async (t) => {
  await fails(
    await repo(t, {
      "wiki/conventions/fixtures.md":
        "---\nconvention fixtures\nstatus proposed 2026-11-20\n---\n# Fixtures\n",
    }),
    "MARKDOWN_STATUS_UNEXPECTED",
  );
});

test("A9 history out of date order is MARKDOWN_STATUS_ORDER", async (t) => {
  await fails(
    await repo(t, {
      [rulesFile]: proposal("rules", "proposed 2026-11-19", "Body.", ["    accepted user 2026-11-20"]),
    }),
    "MARKDOWN_STATUS_ORDER",
  );
});

test("A10 an invalid date in status is MARKDOWN_STATUS_VALUE", async (t) => {
  await fails(
    await repo(t, { [rulesFile]: proposal("rules", "proposed 2026-13-40", "Body.") }),
    "MARKDOWN_STATUS_VALUE",
  );
});

test("A11 a duplicate name within a kind is MARKDOWN_NAME_DUPLICATE with file and line; across kinds it is fine", async (t) => {
  const first = "wiki/proposals/2026-11-19-rules.md";
  const second = "wiki/proposals/2026-11-20-rules-again.md";
  const root = await repo(t, {
    [first]: proposal("rules", "proposed 2026-11-19", "One."),
    [second]: proposal("rules", "proposed 2026-11-20", "Two."),
  });
  const result = await fails(root, "MARKDOWN_NAME_DUPLICATE");
  const duplicates = result.diagnostics.filter(({ code }) => code === "MARKDOWN_NAME_DUPLICATE");
  for (const diagnostic of duplicates) {
    assert.ok([first, second].includes(diagnostic.filePath ?? ""), JSON.stringify(diagnostic));
    assert.equal(diagnostic.line, 2, "the kind-and-name line");
  }
  const text = JSON.stringify(duplicates);
  assert.ok(text.includes(first) && text.includes(second), text);

  const across = await repo(t, {
    [rulesFile]: proposal("rules", "proposed 2026-11-19", "One."),
    "wiki/reviews/2026-11-20-rules.md": "---\nreview rules\nstatus open 2026-11-20\n---\n# Review\n",
  });
  assert.deepEqual((await check(across)).codes, []);
});

test("A12 an invalid name is MARKDOWN_NAME_INVALID", async (t) => {
  await fails(
    await repo(t, { [rulesFile]: proposal("9rules", "proposed 2026-11-19", "Body.") }),
    "MARKDOWN_NAME_INVALID",
  );
});

test("A13 an unknown frontmatter line or a missing closing --- is MARKDOWN_FRONTMATTER", async (t) => {
  await fails(
    await repo(t, {
      [rulesFile]: proposal("rules", "proposed 2026-11-19", "Body.", ["owner arpit"]),
    }),
    "MARKDOWN_FRONTMATTER",
  );
  await fails(
    await repo(t, {
      [rulesFile]: "---\nproposal rules\nstatus proposed 2026-11-19\n# Title\n",
    }),
    "MARKDOWN_FRONTMATTER",
  );
});

test("A14 supersedes resolves to an existing document and dangles otherwise", async (t) => {
  const resolved = await repo(t, {
    "wiki/proposals/2026-11-18-old.md": proposal("old", "superseded 2026-11-19", "Old."),
    [rulesFile]: proposal("rules", "proposed 2026-11-19", "New.", ["supersedes @proposal.old"]),
  });
  assert.deepEqual((await check(resolved)).codes, []);
  assert.equal((await record(resolved, "@proposal.rules"))["supersedes"], "@proposal.old");

  await fails(
    await repo(t, {
      [rulesFile]: proposal("rules", "proposed 2026-11-19", "New.", ["supersedes @proposal.old"]),
    }),
    "UNRESOLVED_PROSE_REFERENCE",
  );
});

test("A15 a .md with no frontmatter is valid and its links are still checked", async (t) => {
  const plain = await repo(t, {
    "wiki/notes/scratch.md": "# Scratch\n\nSee @plan.Road.O1.\n",
  });
  assert.deepEqual((await check(plain)).codes, []);

  await fails(
    await repo(t, { "wiki/notes/scratch.md": "# Scratch\n\nSee @task.Road.T9.\n" }),
    "UNRESOLVED_PROSE_REFERENCE",
  );
});

test("A16 the file name never matters: the declared kind and name are the identity", async (t) => {
  const links = { "wiki/notes/links.md": "# Links\n\nSee @proposal.rules.\n" };
  for (const filePath of ["wiki/x/2026-11-20-anything.md", "wiki/elsewhere/deeper/renamed.md"]) {
    const root = await repo(t, {
      [filePath]: "---\nproposal rules\nstatus proposed 2026-11-19\n---\n# Rules\n",
      ...links,
    });
    assert.deepEqual((await check(root)).codes, []);
    const shown = await record(root, "@proposal.rules");
    assert.equal(shown["name"], "rules");
    assert.equal(shown["filePath"], filePath);
    assert.deepEqual(shown["backlinks"], [
      {
        filePath: "wiki/notes/links.md",
        line: 3,
        via: "prose",
        target: "@proposal.rules",
        written: "@proposal.rules",
      },
    ]);
  }
});

test("A17 Markdown outside wiki/ is never read", async (t) => {
  const root = await repo(t, {
    "docs/memo.md": "---\nmemo rules\n---\n# Memo\n\nSee @task.Road.T9.\n",
    "README.md": "See @task.Road.T9 and `@plan.Nope`.\n",
  });

  assert.deepEqual((await check(root)).codes, []);
});

test("A18 a config whose areas or kinds have the wrong shape is WORKFLOW_CONFIG", async (t) => {
  for (const config of [
    '{"areas": "V3"}',
    '{"areas": [1, 2]}',
    '{"kinds": []}',
    '{"kinds": {"proposal": "draft"}}',
  ]) {
    await fails(await repo(t, { "wiki/config.json": `${config}\n` }), "WORKFLOW_CONFIG");
  }
});

test("A19 a first line --- with prose and a closing --- is MARKDOWN_FRONTMATTER", async (t) => {
  await fails(
    await repo(t, { "wiki/notes/odd.md": "---\nJust some prose here.\n---\n# Title\n" }),
    "MARKDOWN_FRONTMATTER",
  );
});

test("A20 a dangling link under wiki/ fails check; the same outside wiki/ is ignored by every view", async (t) => {
  const inside = await repo(t, { "wiki/x.md": "# X\n\nSee @task.Road.T9.\n" });
  await fails(inside, "UNRESOLVED_PROSE_REFERENCE");

  const outside = await repo(t, {
    "docs/memo.md": "# Memo\n\nSee @task.Road.T9.\n",
    "README.md": "See @task.Road.T9.\n",
  });
  const checked = await check(outside);
  assert.deepEqual([checked.status, checked.codes], [0, []]);
  const dangling = await cli(["refs", "--dangling", "--json", "--root", outside]);
  assert.deepEqual([dangling.status, json(dangling)["links"]], [0, []]);
  const status = json(await cli(["status", "--json", "--root", outside]));
  assert.deepEqual([status["valid"], status["dangling"]], [true, 0]);
  const exported = json(await cli(["export", "--root", outside])) as unknown as {
    files: { path: string }[];
  };
  assert.deepEqual(
    exported.files.map(({ path }) => path).filter((path) => path.endsWith(".md")),
    [],
  );
});

test("A21 a proposal and a convention with the same name coexist", async (t) => {
  const root = await repo(t, {
    "wiki/proposals/2026-11-18-boundaries.md": proposal("boundaries", "proposed 2026-11-18", "P."),
    "wiki/conventions/boundaries.md": "---\nconvention boundaries\n---\n# Boundaries\n",
  });

  assert.deepEqual((await check(root)).codes, []);
  assert.equal((await record(root, "@proposal.boundaries"))["kind"], "proposal");
  assert.equal((await record(root, "@convention.boundaries"))["kind"], "convention");
});

test("A22 a record with no H1 has no title, and nothing crashes", async (t) => {
  const root = await repo(t, {
    [rulesFile]: "---\nproposal rules\nstatus proposed 2026-11-19\n---\nJust text.\n",
  });

  const shown = await record(root, "@proposal.rules");
  assert.equal("title" in shown, false);
  const again = await cli(["show", "@proposal.rules", "--json", "--root", root]);
  assert.equal(errorCode(again), undefined);
});

test("T17 a leading byte-order mark does not hide the frontmatter and survives an edit", async (t) => {
  const before = `﻿${proposal("rules", "proposed 2026-11-19", "Body.")}`;
  const root = await repo(t, { [rulesFile]: before });

  assert.deepEqual((await check(root)).codes, []);
  assert.equal((await record(root, "@proposal.rules"))["kind"], "proposal");
  const edited = await cli(["edit", "@proposal.rules", "--status", "accepted", "--by", "user", "--root", root]);
  assert.equal(edited.status, 0, edited.stdout + edited.stderr);
  assert.ok((await read(root, rulesFile)).startsWith("﻿---\n"));
  assert.deepEqual((await check(root)).codes, []);
});

test("T18 check judges supersedes: itself and another kind are errors", async (t) => {
  const root = await repo(t, {
    [rulesFile]: proposal("rules", "proposed 2026-11-19", "Body.", ["supersedes @proposal.rules"]),
    "wiki/proposals/2026-11-19-other.md": proposal("other", "proposed 2026-11-19", "Body.", [
      "supersedes @convention.fixtures",
    ]),
    "wiki/conventions/fixtures.md": "---\nconvention fixtures\n---\n# Fixtures\n",
  });

  const result = await fails(root, "MARKDOWN_SUPERSEDES_SELF");
  assert.ok(result.codes.includes("MARKDOWN_SUPERSEDES_KIND"), result.codes.join());
});
