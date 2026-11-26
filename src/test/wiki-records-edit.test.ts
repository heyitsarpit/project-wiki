import assert from "node:assert/strict";
import test from "node:test";

import {
  TODAY,
  allOutput,
  check,
  cli,
  proposal,
  read,
  repo,
} from "./wiki-records-fixture.js";

// Section E of wiki/proposals/2026-11-20-wiki-records-tests.md: writing.

const path = "wiki/proposals/2026-11-19-rules.md";

const edit = (root: string, ...args: string[]) =>
  cli(["edit", ...args, "--root", root]);

async function refused(
  root: string,
  code: string,
  before: string,
  ...args: string[]
) {
  const result = await edit(root, ...args);
  assert.equal(result.status, 1, allOutput(result));
  assert.ok(allOutput(result).includes(code), allOutput(result));
  assert.equal(await read(root, path), before, "a refused edit leaves the file unchanged");
}

test("E1 --status writes the new step and moves the old one into history; the rest is byte-identical", async (t) => {
  const before = proposal("rules", "proposed 2026-11-19", "Body text.");
  const root = await repo(t, { [path]: before });

  const result = await edit(root, "@proposal.rules", "--status", "accepted", "--by", "user");
  assert.equal(result.status, 0, allOutput(result));
  assert.equal(
    await read(root, path),
    before.replace(
      "status proposed 2026-11-19\n",
      `status accepted user ${TODAY}\n    proposed 2026-11-19\n`,
    ),
  );
});

test("E2 --into writes the links on the status line", async (t) => {
  const before = proposal("rules", "proposed 2026-11-19", "Body text.");
  const root = await repo(t, { [path]: before });

  const result = await edit(
    root,
    "@proposal.rules",
    "--status",
    "merged",
    "--into",
    "@plan.Road",
  );
  assert.equal(result.status, 0, allOutput(result));
  assert.equal(
    await read(root, path),
    before.replace(
      "status proposed 2026-11-19\n",
      `status merged ${TODAY} [@plan.Road]\n    proposed 2026-11-19\n`,
    ),
  );
});

test("E3 a status outside the kind's list is refused with MARKDOWN_STATUS_VALUE", async (t) => {
  const before = proposal("rules", "proposed 2026-11-19", "Body text.");
  const root = await repo(t, { [path]: before });

  await refused(root, "MARKDOWN_STATUS_VALUE", before, "@proposal.rules", "--status", "shipped");
});

const itemFile = (...bullets: string[]) =>
  proposal("rules", "proposed 2026-11-19", bullets.join("\n"));

test("E4 --tag inserts a tag after the bold lead term, or replaces the existing tag in place", async (t) => {
  const root = await repo(t, {
    [path]: itemFile(
      "- **Two rule kinds**: text one.",
      "- **Names** [proposed: 2026-11-19]: text two.",
    ),
  });

  const first = await edit(
    root,
    "@proposal.rules#two-rule-kinds",
    "--tag",
    "decided",
    "--by",
    "user",
  );
  assert.equal(first.status, 0, allOutput(first));
  const second = await edit(
    root,
    "@proposal.rules#names",
    "--tag",
    "decided",
    "--by",
    "user",
  );
  assert.equal(second.status, 0, allOutput(second));
  assert.equal(
    await read(root, path),
    itemFile(
      `- **Two rule kinds** [decided: user ${TODAY}]: text one.`,
      `- **Names** [decided: user ${TODAY}]: text two.`,
    ),
  );
});

test("E5 --tag deferred needs --reopen-if and writes the Reopen if: label", async (t) => {
  const before = itemFile("- **Bulk starts**: later.");
  const root = await repo(t, { [path]: before });

  await refused(
    root,
    "TAG_LABEL_MISSING",
    before,
    "@proposal.rules#bulk-starts",
    "--tag",
    "deferred",
    "--by",
    "user",
  );

  const done = await edit(
    root,
    "@proposal.rules#bulk-starts",
    "--tag",
    "deferred",
    "--by",
    "user",
    "--reopen-if",
    "a real app needs it",
  );
  assert.equal(done.status, 0, allOutput(done));
  const after = await read(root, path);
  assert.ok(after.includes(`**Bulk starts** [deferred: user ${TODAY}]`), after);
  assert.ok(after.includes("Reopen if: a real app needs it"), after);
  assert.deepEqual((await check(root)).codes, []);
});

test("E6 an agent decision needs both --why and --reverse and writes both labels", async (t) => {
  const before = itemFile("- **A helper**: text.");
  const root = await repo(t, { [path]: before });
  const base = [
    "@proposal.rules#a-helper",
    "--tag",
    "decided",
    "--by",
    "agent builder",
  ];

  await refused(root, "TAG_LABEL_MISSING", before, ...base, "--why", "skipped under deadline");
  await refused(root, "TAG_LABEL_MISSING", before, ...base, "--reverse", "delete the helper");

  const done = await edit(
    root,
    ...base,
    "--why",
    "skipped under deadline",
    "--reverse",
    "delete the helper",
  );
  assert.equal(done.status, 0, allOutput(done));
  const after = await read(root, path);
  assert.ok(after.includes(`[decided: agent builder ${TODAY}]`), after);
  assert.ok(after.includes("Why: skipped under deadline"), after);
  assert.ok(after.includes("Reverse: delete the helper"), after);
  assert.deepEqual((await check(root)).codes, []);
});

test("E7 --tag open --recommend writes the recommendation as the tag detail", async (t) => {
  const root = await repo(t, { [path]: itemFile("- **Names**: ring or entry?") });

  const result = await edit(root, "@proposal.rules#names", "--tag", "open", "--recommend", "A");
  assert.equal(result.status, 0, allOutput(result));
  assert.equal(
    await read(root, path),
    itemFile(`- **Names** [open: ${TODAY}; recommend A]: ring or entry?`),
  );
});

test("E13 --tag answered --by user --answer writes the answer as the tag detail", async (t) => {
  const root = await repo(t, {
    [path]: itemFile("- **Names** [open: 2026-11-18; recommend A]: ring or entry?"),
  });

  const result = await edit(
    root,
    "@proposal.rules#names",
    "--tag",
    "answered",
    "--by",
    "user",
    "--answer",
    "A",
  );
  assert.equal(result.status, 0, allOutput(result));
  assert.equal(
    await read(root, path),
    itemFile(`- **Names** [answered: user ${TODAY}; A]: ring or entry?`),
  );
});

test("E8 link --type supersedes writes the frontmatter line, unlink removes it; a non-Markdown target is refused", async (t) => {
  const oldFile = proposal("old", "superseded 2026-11-19", "Old.");
  const newFile = proposal("new", "proposed 2026-11-20", "New.");
  const root = await repo(t, {
    "wiki/proposals/2026-11-18-old.md": oldFile,
    "wiki/proposals/2026-11-20-new.md": newFile,
  });
  const file = "wiki/proposals/2026-11-20-new.md";

  const linked = await cli([
    "link",
    "@proposal.new",
    "@proposal.old",
    "--type",
    "supersedes",
    "--root",
    root,
  ]);
  assert.equal(linked.status, 0, allOutput(linked));
  assert.equal(
    await read(root, file),
    newFile.replace(
      "status proposed 2026-11-20\n",
      "status proposed 2026-11-20\nsupersedes @proposal.old\n",
    ),
  );

  const unlinked = await cli([
    "unlink",
    "@proposal.new",
    "@proposal.old",
    "--type",
    "supersedes",
    "--root",
    root,
  ]);
  assert.equal(unlinked.status, 0, allOutput(unlinked));
  assert.equal(await read(root, file), newFile);

  const refusedLink = await cli([
    "link",
    "@proposal.new",
    "@plan.Road",
    "--type",
    "supersedes",
    "--root",
    root,
  ]);
  assert.equal(refusedLink.status, 1, allOutput(refusedLink));
  assert.ok(allOutput(refusedLink).includes("EDIT_TARGET_NOT_FOUND"), allOutput(refusedLink));
  assert.equal(await read(root, file), newFile);
});

test("E9 --status on a kind with no status list is refused with MARKDOWN_STATUS_UNEXPECTED", async (t) => {
  const conventionPath = "wiki/conventions/fixtures.md";
  const before = "---\nconvention fixtures\n---\n# Fixtures\n";
  const root = await repo(t, { [conventionPath]: before });

  const result = await edit(root, "@convention.fixtures", "--status", "accepted");
  assert.equal(result.status, 1, allOutput(result));
  assert.ok(allOutput(result).includes("MARKDOWN_STATUS_UNEXPECTED"), allOutput(result));
  assert.equal(await read(root, conventionPath), before);
});

test("E10 --status on a record with history keeps the older lines byte-identical, including judge and links", async (t) => {
  const before = proposal("rules", "accepted user 2026-11-20 [@plan.Road]", "Body.", [
    "    proposed 2026-11-19",
  ]);
  const root = await repo(t, { [path]: before });

  const result = await edit(
    root,
    "@proposal.rules",
    "--status",
    "merged",
    "--into",
    "@task.Road.T1",
  );
  assert.equal(result.status, 0, allOutput(result));
  assert.equal(
    await read(root, path),
    before.replace(
      "status accepted user 2026-11-20 [@plan.Road]\n",
      `status merged ${TODAY} [@task.Road.T1]\n    accepted user 2026-11-20 [@plan.Road]\n`,
    ),
  );
});

test("E11 --tag works on a heading item, and replacing a tag drops its detail", async (t) => {
  const root = await repo(t, {
    [path]: itemFile(
      "## Bulk starts",
      "",
      "Plain text.",
      "",
      "- **Names** [open: 2026-11-18; recommend A]: ring or entry?",
    ),
  });

  const heading = await edit(
    root,
    "@proposal.rules#bulk-starts",
    "--tag",
    "deferred",
    "--by",
    "user",
    "--reopen-if",
    "a real app needs it",
  );
  assert.equal(heading.status, 0, allOutput(heading));
  const replaced = await edit(
    root,
    "@proposal.rules#names",
    "--tag",
    "decided",
    "--by",
    "user",
  );
  assert.equal(replaced.status, 0, allOutput(replaced));
  const after = await read(root, path);
  assert.ok(after.includes(`## Bulk starts [deferred: user ${TODAY}]`), after);
  assert.ok(after.includes("Reopen if: a real app needs it"), after);
  assert.ok(
    after.includes(`- **Names** [decided: user ${TODAY}]: ring or entry?`),
    after,
  );
  assert.deepEqual((await check(root)).codes, []);
});

test("E12 link --type supersedes goes after the last history line, or after the kind line when there is no status", async (t) => {
  const withHistory = proposal("new", "accepted user 2026-11-20", "New.", [
    "    proposed 2026-11-19",
  ]);
  const living = "---\nconvention fixtures\n---\n# Fixtures\n";
  const root = await repo(t, {
    "wiki/proposals/2026-11-18-old.md": proposal("old", "superseded 2026-11-19", "Old."),
    "wiki/proposals/2026-11-20-new.md": withHistory,
    "wiki/conventions/old-fixtures.md": "---\nconvention old-fixtures\n---\n# Old\n",
    "wiki/conventions/fixtures.md": living,
  });

  const first = await cli(["link", "@proposal.new", "@proposal.old", "--type", "supersedes", "--root", root]);
  assert.equal(first.status, 0, allOutput(first));
  assert.equal(
    await read(root, "wiki/proposals/2026-11-20-new.md"),
    withHistory.replace(
      "    proposed 2026-11-19\n",
      "    proposed 2026-11-19\nsupersedes @proposal.old\n",
    ),
  );
  const second = await cli([
    "link",
    "@convention.fixtures",
    "@convention.old-fixtures",
    "--type",
    "supersedes",
    "--root",
    root,
  ]);
  assert.equal(second.status, 0, allOutput(second));
  assert.equal(
    await read(root, "wiki/conventions/fixtures.md"),
    living.replace(
      "convention fixtures\n",
      "convention fixtures\nsupersedes @convention.old-fixtures\n",
    ),
  );
});

// Trial round (real-wiki run): items 1, 2, 4, 13 and 15 of wiki/proposals/2026-11-20-wiki-records-tests.md.

test("T1 a label goes on its own line at the end of the item's paragraph, replaces an existing one, and leaves when the tag moves on", async (t) => {
  const deferred = [
    "@proposal.rules#bulk-starts",
    "--tag",
    "deferred",
    "--by",
    "user",
    "--reopen-if",
    "a real app needs it",
  ];

  const wrapped = await repo(t, {
    [path]: itemFile("- **Bulk starts**: first words", "  and more words."),
  });
  assert.equal((await edit(wrapped, ...deferred)).status, 0);
  assert.equal(
    await read(wrapped, path),
    itemFile(
      `- **Bulk starts** [deferred: user ${TODAY}]: first words`,
      "  and more words.",
      "  Reopen if: a real app needs it.",
    ),
    "list item with a wrapped line",
  );

  const heading = await repo(t, {
    [path]: itemFile("## Bulk starts", "", "Plain text", "wraps here.", "", "Next paragraph."),
  });
  assert.equal((await edit(heading, ...deferred)).status, 0);
  assert.equal(
    await read(heading, path),
    itemFile(
      `## Bulk starts [deferred: user ${TODAY}]`,
      "",
      "Plain text",
      "wraps here.",
      "Reopen if: a real app needs it.",
      "",
      "Next paragraph.",
    ),
    "heading item",
  );

  const replaced = await repo(t, {
    [path]: itemFile(
      "- **Bulk starts** [deferred: user 2026-11-18]: first words",
      "  and more words. Reopen if: old reason.",
    ),
  });
  assert.equal((await edit(replaced, ...deferred)).status, 0);
  assert.equal(
    await read(replaced, path),
    itemFile(
      `- **Bulk starts** [deferred: user ${TODAY}]: first words`,
      "  and more words. Reopen if: a real app needs it.",
    ),
    "an existing label is replaced, not repeated",
  );

  const left = await repo(t, {
    [path]: itemFile(
      "- **Bulk starts** [deferred: user 2026-11-18]: later.",
      "  Reopen if: a real app needs it.",
      "- **A helper** [decided: agent builder 2026-11-18]: text.",
      "  Why: skipped.",
      "  Reverse: delete it.",
    ),
  });
  assert.equal(
    (await edit(left, "@proposal.rules#bulk-starts", "--tag", "decided", "--by", "user")).status,
    0,
  );
  assert.equal(
    (await edit(left, "@proposal.rules#a-helper", "--tag", "accepted", "--by", "user")).status,
    0,
  );
  assert.equal(
    await read(left, path),
    itemFile(
      `- **Bulk starts** [decided: user ${TODAY}]: later.`,
      `- **A helper** [accepted: user ${TODAY}]: text.`,
    ),
    "Reopen if: leaves with deferred; Why: and Reverse: with an agent decision",
  );
});

test("T2 a user's decision is changed only by the user: EDIT_USER_DECISION, file unchanged", async (t) => {
  const before = itemFile("- **Two rule kinds** [decided: user 2026-11-18]: text.");
  const root = await repo(t, { [path]: before });
  const target = "@proposal.rules#two-rule-kinds";

  await refused(root, "EDIT_USER_DECISION", before, target, "--tag", "open", "--by", "agent builder");
  await refused(root, "EDIT_USER_DECISION", before, target, "--tag", "open");
  const done = await edit(root, target, "--tag", "deferred", "--by", "user", "--reopen-if", "later");
  assert.equal(done.status, 0, allOutput(done));
});

test("T4 supersedes refuses itself, another kind, a missing record and a second target, naming what to do", async (t) => {
  const file = "wiki/proposals/2026-11-20-new.md";
  const before = proposal("new", "proposed 2026-11-20", "New.");
  const root = await repo(t, {
    "wiki/proposals/2026-11-18-old.md": proposal("old", "superseded 2026-11-19", "Old."),
    "wiki/proposals/2026-11-19-other.md": proposal("other", "superseded 2026-11-19", "Other."),
    "wiki/conventions/fixtures.md": "---\nconvention fixtures\n---\n# Fixtures\n",
    [file]: before,
  });
  const link = (target: string) =>
    cli(["link", "@proposal.new", target, "--type", "supersedes", "--root", root]);
  const refusedWith = async (target: string, code: string) => {
    const result = await link(target);
    assert.equal(result.status, 1, allOutput(result));
    assert.ok(allOutput(result).includes(code), allOutput(result));
    assert.equal(await read(root, file), before, "a refused link leaves the file unchanged");
    return allOutput(result);
  };

  await refusedWith("@proposal.new", "EDIT_SELF_LINK");
  await refusedWith("@convention.fixtures", "EDIT_KIND_MISMATCH");
  await refusedWith("@proposal.missing", "EDIT_TARGET_NOT_FOUND");
  assert.equal((await link("@proposal.old")).status, 0);
  const second = await link("@proposal.other");
  assert.equal(second.status, 1, allOutput(second));
  assert.ok(allOutput(second).includes("unlink @proposal.old first"), allOutput(second));
});

test("T13 --tag answered without --answer is TAG_LABEL_MISSING and writes nothing", async (t) => {
  const before = itemFile("- **Names** [open: 2026-11-18; recommend A]: ring or entry?");
  const root = await repo(t, { [path]: before });

  await refused(root, "TAG_LABEL_MISSING", before, "@proposal.rules#names", "--tag", "answered", "--by", "user");
});

test("T15e --by robot is TAG_JUDGE, not a usage dump", async (t) => {
  const before = itemFile("- **Names**: ring or entry?");
  const root = await repo(t, { [path]: before });

  await refused(root, "TAG_JUDGE", before, "@proposal.rules#names", "--tag", "decided", "--by", "robot");
  const result = await edit(root, "@proposal.rules", "--status", "accepted", "--by", "robot");
  assert.equal(result.status, 1, allOutput(result));
  assert.ok(allOutput(result).includes("TAG_JUDGE"), allOutput(result));
  assert.ok(!/usage:/i.test(allOutput(result)), allOutput(result));
});

test("T20 --answer or --recommend holding [, ] or a line break is TAG_DETAIL_INVALID and writes nothing", async (t) => {
  const before = itemFile("- **Names** [open: 2026-11-18; recommend A]: ring or entry?");
  const root = await repo(t, { [path]: before });

  for (const bad of ["a]b", "[a", "a\nb"]) {
    await refused(root, "TAG_DETAIL_INVALID", before, "@proposal.rules#names", "--tag", "answered", "--by", "user", "--answer", bad);
    await refused(root, "TAG_DETAIL_INVALID", before, "@proposal.rules#names", "--tag", "open", "--recommend", bad);
  }
});

test("editing a deferred item replaces or removes a wrapped Reopen if: label cleanly", async (t) => {
  const before = itemFile(
    [
      "- **Bulk starts** [deferred: user 2026-11-20]: later. Why: saved time. Reopen",
      "  if: old wrapped condition",
      "  across lines.",
    ].join("\n"),
  );
  const root = await repo(t, { [path]: before });

  const updated = await edit(
    root,
    "@proposal.rules#bulk-starts",
    "--tag",
    "deferred",
    "--by",
    "user",
    "--reopen-if",
    "a real app needs it",
  );
  assert.equal(updated.status, 0, allOutput(updated));
  assert.equal(
    await read(root, path),
    itemFile(`- **Bulk starts** [deferred: user ${TODAY}]: later. Why: saved time. Reopen if: a real app needs it.`),
  );

  const cleared = await edit(root, "@proposal.rules#bulk-starts", "--tag", "decided", "--by", "user");
  assert.equal(cleared.status, 0, allOutput(cleared));
  assert.equal(
    await read(root, path),
    itemFile("- **Bulk starts** [decided: user 2026-11-22]: later. Why: saved time."),
  );
});
