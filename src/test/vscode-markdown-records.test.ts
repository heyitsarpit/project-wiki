import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { SpecdEditorSession } from "../specd-editor.js";
import { isEditorPath, markdownRecordSelector } from "../vscode/editor-scope.js";
import { WorkflowWorkspace } from "../workflow-workspace.js";
import { check, cli, json, repo } from "./wiki-records-fixture.js";

// "VS Code extension: cases" of wiki/proposals/2026-11-20-wiki-records-tests.md, V1 to V5 and V7.
// The adapter itself imports `vscode`, so these run at the daemon-side session the adapter calls.

const rules = [
  "---",
  "proposal rules",
  "status accepted user 2026-11-20",
  "---",
  "# Two rules",
  "",
  "## Two rule kinds [decided: user 2026-11-19] Keep two kinds of rule.",
  "",
  "More words, not part of the item.",
  "",
  "A local link to @#two-rule-kinds and a missing @#nope.",
  "",
].join("\n");

const files: Record<string, string> = {
  "wiki/proposals/rules.md": rules,
  "wiki/plans/Road.plan": [
    "plan Road",
    "title   Road",
    "goal",
    "    Follow @proposal.rules and @proposal.rules#two-rule-kinds.",
    "    Not @nokind.rules, not @proposal.missing, not @proposal.rules#gone.",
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
    "            Per @proposal.rules#two-rule-kinds.",
    "",
  ].join("\n"),
  "wiki/tasks/Road/notes.log": [
    "log notes",
    "",
    "note 2026-11-20T10:00:00Z",
    "    Read @proposal.rules.",
    "",
  ].join("\n"),
  "wiki/specs/Notes.md": "# Spec notes\n\nSee @proposal.rules#two-rule-kinds.\n",
  "docs/readme.md": "# Readme\n\nSee @proposal.missing.\n",
};

async function open(t: test.TestContext, extra: Record<string, string> = {}) {
  const root = await repo(t, { ...files, ...extra });
  const workspace = await WorkflowWorkspace.open(root);
  t.after(() => workspace.close());
  return { root, session: new SpecdEditorSession(workspace) };
}

/** The position of the first `text` on the line of `path` that contains it. */
function at(source: string, text: string, from = 0, offset = 1) {
  const lines = source.split("\n");
  const line = lines.findIndex((row, index) => index >= from && row.includes(text));
  assert.notEqual(line, -1, `no ${text}`);
  return { line, character: lines[line]!.indexOf(text) + offset };
}

test("V1 markdown under the records folder is served and markdown elsewhere is not", async (t) => {
  assert.equal(isEditorPath("wiki/proposals/rules.md"), true);
  assert.equal(isEditorPath("wiki/a.md"), true);
  assert.equal(isEditorPath("docs/readme.md"), false);
  assert.equal(isEditorPath("README.md"), false);
  assert.equal(isEditorPath("wiki/../docs/a.md"), false);
  assert.equal(isEditorPath("wiki/plans/Road.plan"), true);

  assert.deepEqual(markdownRecordSelector, {
    language: "markdown",
    pattern: "**/wiki/**/*.md",
  });
  const manifest = JSON.parse(
    await readFile(
      fileURLToPath(new URL("../../vscode/package.json", import.meta.url)),
      "utf8",
    ),
  ) as {
    activationEvents: string[];
    contributes: { languages: { extensions?: string[] }[] };
  };
  assert.ok(manifest.activationEvents.includes("onLanguage:markdown"));
  assert.ok(
    manifest.contributes.languages.every(
      ({ extensions }) => !(extensions ?? []).includes(".md"),
    ),
    "Markdown stays VS Code's own language",
  );

  const { session } = await open(t);
  const served = await session.analyze("wiki/specs/Notes.md");
  assert.deepEqual(served.diagnostics, []);
  await assert.rejects(session.analyze("docs/readme.md"), /Invalid editor artifact path/);
});

test("V2 a markdown record shows the findings wk check reports, refreshed on change", async (t) => {
  const bad = [
    "---",
    "proposal broken",
    "status banana user 2026-11-20",
    "---",
    "# Broken",
    "",
    "## Item [decided: 2026-13-45]",
    "",
    "A dangling @proposal.nope link.",
    "",
  ].join("\n");
  const { root, session } = await open(t, { "wiki/proposals/broken.md": bad });

  const expected = (await check(root)).diagnostics
    .filter(({ filePath }) => filePath === "wiki/proposals/broken.md")
    .map(({ code, line, message }) => ({ code, line, message }))
    .sort((a, b) => a.line! - b.line! || a.code.localeCompare(b.code));
  assert.deepEqual(
    expected.map(({ code }) => code).sort(),
    ["MARKDOWN_STATUS_VALUE", "TAG_DATE", "UNRESOLVED_PROSE_REFERENCE"],
  );

  const analysis = await session.analyze("wiki/proposals/broken.md");
  assert.deepEqual(
    analysis.diagnostics
      .map(({ code, line, message }) => ({ code, line, message }))
      .sort((a, b) => a.line! - b.line! || a.code.localeCompare(b.code)),
    expected,
  );
  const link = analysis.diagnostics.find(
    ({ code }) => code === "UNRESOLVED_PROSE_REFERENCE",
  )!;
  assert.deepEqual(
    [link.range.start.line, link.range.start.character, link.range.end.character],
    [8, 11, 25],
    "the link diagnostic sits on the link",
  );

  // An unsaved edit goes through the same overlay path as the other artifacts.
  const fixed = bad
    .replace("banana", "accepted")
    .replace("[decided: 2026-13-45]", "[decided: user 2026-11-19]")
    .replace("@proposal.nope", "@proposal.rules");
  session.open({ path: "wiki/proposals/broken.md", version: 1, text: bad });
  assert.equal((await session.analyze("wiki/proposals/broken.md", 1)).diagnostics.length, 3);
  session.change({ path: "wiki/proposals/broken.md", version: 2, text: fixed });
  const after = await session.analyze("wiki/proposals/broken.md", 2);
  assert.deepEqual(after.diagnostics, []);
  assert.equal(after.documentVersion, 2);
});

test("V3 a document link goes to the frontmatter kind line or the item line", async (t) => {
  const { session } = await open(t);
  const plan = files["wiki/plans/Road.plan"]!;
  const task = files["wiki/tasks/Road/P1.task"]!;
  const log = files["wiki/tasks/Road/notes.log"]!;
  const spec = files["wiki/specs/Notes.md"]!;

  const record = [
    ["wiki/plans/Road.plan", plan, "@proposal.rules and", "@proposal.rules"],
    ["wiki/tasks/Road/notes.log", log, "@proposal.rules.", "@proposal.rules"],
  ] as const;
  for (const [path, source, find, written] of record) {
    const position = at(source, find);
    const result = await session.definition({ path, position });
    assert.ok(result, `${path} ${written}`);
    assert.equal(result.target.path, "wiki/proposals/rules.md");
    assert.equal(result.target.line, 2, "the kind line of the frontmatter");
    assert.equal(result.target.originLine, position.line + 1);
    assert.equal(result.target.originStartCharacter, position.character - 1);
    assert.equal(result.target.originEndCharacter, position.character - 1 + written.length);
  }

  const item = [
    ["wiki/plans/Road.plan", plan, "@proposal.rules#two-rule-kinds"],
    ["wiki/tasks/Road/P1.task", task, "@proposal.rules#two-rule-kinds"],
    ["wiki/specs/Notes.md", spec, "@proposal.rules#two-rule-kinds"],
    ["wiki/proposals/rules.md", rules, "@#two-rule-kinds"],
  ] as const;
  for (const [path, source, written] of item) {
    // Any column of the link counts, the first and the last included.
    for (const offset of [0, 3, written.length]) {
      const position = at(source, written, 0, offset);
      const result = await session.definition({ path, position });
      assert.ok(result, `${path} ${written} at ${offset}`);
      assert.equal(result.target.path, "wiki/proposals/rules.md");
      assert.equal(result.target.line, 7, "the line of the item's tag");
    }
  }

  for (const [path, source, written] of [
    ["wiki/plans/Road.plan", plan, "@nokind.rules"],
    ["wiki/plans/Road.plan", plan, "@proposal.missing"],
    ["wiki/plans/Road.plan", plan, "@proposal.rules#gone"],
    ["wiki/proposals/rules.md", rules, "@#nope"],
  ] as const)
    assert.equal(
      await session.definition({ path, position: at(source, written) }),
      undefined,
      `${written} has no definition`,
    );
});

test("V4 hover on a record link shows kind, name, title and status; on an item link its tag and text", async (t) => {
  const { session } = await open(t);
  const plan = files["wiki/plans/Road.plan"]!;

  const record = await session.hover({
    path: "wiki/plans/Road.plan",
    position: at(plan, "@proposal.rules and"),
  });
  assert.ok(record);
  assert.equal(record.markdown, true);
  for (const part of ["proposal", "rules", "Two rules", "accepted", "user", "2026-11-20"])
    assert.ok(record.contents.includes(part), `${part} in ${record.contents}`);

  const item = await session.hover({
    path: "wiki/plans/Road.plan",
    position: at(plan, "@proposal.rules#two-rule-kinds"),
  });
  assert.ok(item);
  assert.ok(item.contents.includes("[decided: user 2026-11-19]"), item.contents);
  assert.ok(item.contents.includes("Keep two kinds of rule."), item.contents);

  const local = await session.hover({
    path: "wiki/proposals/rules.md",
    position: at(rules, "@#two-rule-kinds"),
  });
  assert.ok(local?.contents.includes("[decided: user 2026-11-19]"));

  for (const [path, source, written] of [
    ["wiki/plans/Road.plan", plan, "@nokind.rules"],
    ["wiki/plans/Road.plan", plan, "@proposal.missing"],
    ["wiki/proposals/rules.md", rules, "@#nope"],
  ] as const)
    assert.equal(
      await session.hover({ path, position: at(source, written) }),
      undefined,
      `${written} has no hover`,
    );
});

test("V5 find references on a record or an item lists what wk refs lists", async (t) => {
  const { root, session } = await open(t);
  const plan = files["wiki/plans/Road.plan"]!;

  async function expected(target: string) {
    const result = await cli(["refs", target, "--json", "--root", root]);
    const links = json(result)["links"] as {
      filePath: string;
      line: number;
      via: string;
      target: string;
      written: string;
    }[];
    assert.ok(links.length > 0);
    return links;
  }

  const fromLink = await session.references({
    path: "wiki/plans/Road.plan",
    position: at(plan, "@proposal.rules and"),
  });
  assert.deepEqual(fromLink?.links, await expected("@proposal.rules"));

  const fromItemLink = await session.references({
    path: "wiki/tasks/Road/P1.task",
    position: at(files["wiki/tasks/Road/P1.task"]!, "@proposal.rules#two-rule-kinds"),
  });
  assert.deepEqual(fromItemLink?.links, await expected("@proposal.rules#two-rule-kinds"));

  // On the declarations themselves: the kind line, and the line of the item's tag.
  const fromRecord = await session.references({
    path: "wiki/proposals/rules.md",
    position: { line: 1, character: 3 },
  });
  assert.deepEqual(fromRecord?.links, await expected("@proposal.rules"));
  const fromItem = await session.references({
    path: "wiki/proposals/rules.md",
    position: at(rules, "Two rule kinds"),
  });
  assert.deepEqual(fromItem?.links, await expected("@proposal.rules#two-rule-kinds"));

  assert.equal(
    await session.references({
      path: "wiki/plans/Road.plan",
      position: at(plan, "@proposal.missing"),
    }),
    undefined,
  );
});

test("V7 the extension is version 0.4.1 and its README describes Markdown records", async () => {
  const read = (path: string) =>
    readFile(fileURLToPath(new URL(`../../vscode/${path}`, import.meta.url)), "utf8");
  const manifest = JSON.parse(await read("package.json")) as { version: string };
  assert.equal(manifest.version, "0.4.1");
  const readme = await read("README.md");
  assert.ok(readme.includes("version 0.4.1"));
  assert.ok(!readme.includes("0.3.1"));
  assert.match(readme, /^## Markdown records$/m);
  for (const word of ["wiki/**/*.md", "@kind.name#slug", "@#slug", "references", "tags"])
    assert.ok(readme.includes(word), `README mentions ${word}`);
});
